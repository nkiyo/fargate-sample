import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as servicediscovery from "aws-cdk-lib/aws-servicediscovery";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as iam from "aws-cdk-lib/aws-iam";
import * as custom from "aws-cdk-lib/custom-resources";

export class My2ContainersAndPostgresStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // VPC設定：2つのAZを持つVPC(NAT Gateway なし - 最安設定)
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 0,
    });

    const [az1, az2] = vpc.availabilityZones;

    // AZごとにサブネットを選択
    // コンテナ1用: public subnet(1つ目のAZ)
    const publicSubnets = vpc.selectSubnets({
      subnetType: ec2.SubnetType.PUBLIC,
      availabilityZones: [az1],
    });
    // Aurora と コンテナ2用: isolated subnet(両AZから選択 - 高可用性のため)
    const isolatedSubnets = vpc.selectSubnets({
      subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
    });
    // コンテナ2用: isolated subnet（単一AZ）
    const container2Subnets = vpc.selectSubnets({
      subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      availabilityZones: [az2],
    });

    // ============ セキュリティグループの設定 ============

    // Aurora用セキュリティグループ(private subnet)
    const sgAurora = new ec2.SecurityGroup(this, "SgAurora", {
      vpc,
      description: "Aurora Serverless: allow PostgreSQL from container2",
      allowAllOutbound: false,
    });

    // コンテナ2用セキュリティグループ(private subnet / AZ-b)
    const sgContainer2 = new ec2.SecurityGroup(this, "SgContainer2", {
      vpc,
      description: "container2: allow port 8000 from container1 and PostgreSQL to Aurora",
      allowAllOutbound: true,
    });

    // コンテナ1用セキュリティグループ
    const sgContainer1 = new ec2.SecurityGroup(this, "SgContainer1", {
      vpc,
      description: "container1: allow inbound 8000 and outbound to container2",
      allowAllOutbound: true,
    });

    // 外部からコンテナ1の8000番へのアクセスを許可
    sgContainer1.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(8000),
      "HTTP access from the internet"
    );

    // コンテナ1からコンテナ2の8000番へのアクセスを許可
    sgContainer2.addIngressRule(
      ec2.SecurityGroup.fromSecurityGroupId(
        this,
        "SgContainer1Ref",
        sgContainer1.securityGroupId
      ),
      ec2.Port.tcp(8000),
      "access from container1"
    );

    // コンテナ2からAuroraの5432番(PostgreSQL)へのアクセスを許可
    sgAurora.addIngressRule(
      ec2.SecurityGroup.fromSecurityGroupId(
        this,
        "SgContainer2Ref",
        sgContainer2.securityGroupId
      ),
      ec2.Port.tcp(5432),
      "PostgreSQL access from container2"
    );

    // ============ Aurora Serverless v2 (PostgreSQL)の作成 ============

    const dbCluster = new rds.DatabaseCluster(this, "AuroraCluster", {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_16_6,
      }),
      // 最安設定：Serverless v2
      writer: rds.ClusterInstance.serverlessV2("writer", {
        // scaleWithWriter: true を設定すると、writerと同じスケーリング設定を使う
      }),
      // リーダーレプリカなし（最安設定）
      readers: [],
      // 最小・最大ACU(Aurora Capacity Unit)の設定：最安構成
      serverlessV2MinCapacity: 0,
      serverlessV2MaxCapacity: 1,
      
      vpc,
      vpcSubnets: isolatedSubnets,
      securityGroups: [sgAurora],
      
      // データベース設定
      defaultDatabaseName: "appdb",
      removalPolicy: cdk.RemovalPolicy.DESTROY, // 開発環境用：削除時にDBも削除
    });

    // 認証情報の作成
    const dbSecret = dbCluster.secret;
    if (!dbSecret) {
      throw new Error("DB secret not found");
    }

    // ============ DB 初期化用Lambda関数 ============

    const dbInitLambda = new lambda.Function(this, "DbInitFunction", {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: "index.handler",
      code: lambda.Code.fromInline(`
import psycopg2
import json
import cfnresponse
import os

def handler(event, context):
    try:
        # 環境変数から接続情報を取得
        db_host = os.environ['DB_HOST']
        db_port = os.environ['DB_PORT']
        db_name = os.environ['DB_NAME']
        db_user = os.environ['DB_USER']
        db_password = os.environ['DB_PASSWORD']
        
        # PostgreSQL接続
        connection = psycopg2.connect(
            host=db_host,
            port=int(db_port),
            database=db_name,
            user=db_user,
            password=db_password
        )
        cursor = connection.cursor()
        
        # テーブルが存在するかチェック
        cursor.execute("""
            SELECT EXISTS (
                SELECT FROM information_schema.tables 
                WHERE table_schema = 'public' AND table_name = 'sample_data'
            );
        """)
        table_exists = cursor.fetchone()[0]
        
        if not table_exists:
            # テーブル作成
            cursor.execute("""
                CREATE TABLE sample_data (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR(100),
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
            """)
            # サンプルデータ挿入
            cursor.execute("""
                INSERT INTO sample_data (name) VALUES ('データ1'), ('データ2'), ('データ3');
            """)
            connection.commit()
            response_data = {'Message': 'Table and data created successfully'}
        else:
            response_data = {'Message': 'Table already exists'}
        
        cursor.close()
        connection.close()
        
        cfnresponse.send(event, context, cfnresponse.SUCCESS, response_data)
    except Exception as e:
        print(str(e))
        cfnresponse.send(event, context, cfnresponse.FAILED, {'Message': str(e)})
`),
      timeout: cdk.Duration.minutes(5),
      environment: {
        DB_HOST: dbCluster.clusterEndpoint.hostname,
        DB_PORT: "5432",
        DB_NAME: "appdb",
        DB_USER: dbSecret.secretValueFromJson("username").toString(),
        DB_PASSWORD: dbSecret.secretValueFromJson("password").toString(),
      },
    });

    // Lambda に Secrets Manager 読み取り権限を付与
    dbSecret.grantRead(dbInitLambda);

    // ============ ECSクラスター ============

    const cluster = new ecs.Cluster(this, "Cluster", {
      vpc,
      defaultCloudMapNamespace: {
        name: "local",
        type: servicediscovery.NamespaceType.DNS_PRIVATE,
      },
    });

    // ============ コンテナ2(DBアクセス対応) ============

    const container2TaskDef = new ecs.FargateTaskDefinition(this, "Container2Task", {
      cpu: 256,
      memoryLimitMiB: 512,
    });

    // DBの認証情報を環境変数として渡す
    const dbUsername = dbSecret.secretValueFromJson("username").toString();
    const dbPassword = dbSecret.secretValueFromJson("password");
    const dbHost = dbCluster.clusterEndpoint.hostname;
    const dbPort = dbCluster.clusterEndpoint.port.toString();

    container2TaskDef.addContainer("app", {
      image: ecs.ContainerImage.fromAsset("container2"),
      containerName: "app",
      portMappings: [{ containerPort: 8000 }],
      environment: {
        DB_HOST: dbHost,
        DB_PORT: dbPort,
        DB_NAME: "appdb",
        DB_USER: dbUsername,
      },
      secrets: {
        // パスワードはSecretsManagerから取得
        DB_PASSWORD: ecs.Secret.fromSecretsManager(
          dbSecret,
          "password"
        ),
      },
      logging: ecs.LogDriver.awsLogs({
        streamPrefix: "container2",
      }),
    });

    const container2Service = new ecs.FargateService(this, "Container2Service", {
      cluster,
      serviceName: "container2",
      taskDefinition: container2TaskDef,
      desiredCount: 1,
      vpcSubnets: container2Subnets,
      assignPublicIp: false,
      securityGroups: [sgContainer2],
      cloudMapOptions: {
        name: "container2",
        dnsRecordType: servicediscovery.DnsRecordType.A,
        dnsTtl: cdk.Duration.seconds(10),
      },
    });

    // ============ コンテナ1(リクエスト転送) ============

    const container1TaskDef = new ecs.FargateTaskDefinition(this, "Container1Task", {
      cpu: 256,
      memoryLimitMiB: 512,
    });

    container1TaskDef.addContainer("app", {
      image: ecs.ContainerImage.fromAsset("container1"),
      containerName: "app",
      portMappings: [{ containerPort: 8000 }],
      environment: {
        // CloudMapで解決できるコンテナ2のURL
        CONTAINER2_URL: "http://container2.local:8000",
      },
      logging: ecs.LogDriver.awsLogs({
        streamPrefix: "container1",
      }),
    });

    const container1Service = new ecs.FargateService(this, "Container1Service", {
      cluster,
      serviceName: "container1",
      taskDefinition: container1TaskDef,
      desiredCount: 1,
      vpcSubnets: publicSubnets,
      assignPublicIp: true,
      securityGroups: [sgContainer1],
    });

    // ============ 出力 ============

    new cdk.CfnOutput(this, "Container1Endpoint", {
      value: "コンテナ1のパブリックIPはECS Consoleから確認してください",
      description: "コンテナ1のエンドポイント（ECS TaskのパブリックIPを確認）",
    });

    new cdk.CfnOutput(this, "AuroraDatabaseEndpoint", {
      value: dbCluster.clusterEndpoint.hostname,
      description: "Auroraエンドポイントホスト",
    });

    new cdk.CfnOutput(this, "DBSecretName", {
      value: dbSecret.secretName,
      description: "DB認証情報のSecrets Manager名",
    });
  }
}
