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
    // Q : どいういうAZを何個返すのか？
    // A : maxAzs: 2 で2つのAZを指定しているので、PRIVATE_ISOLATEDサブネットを2個（AZ-a と AZ-c の各1つ）返す。
    //     AZ指定なしで selectSubnets すると、VPC内の該当タイプのサブネット全件が対象になる。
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
    // Q : Ingress側はどういう設定になるのか？
    // A : この定義自体はIngressを一切許可しない。allowAllOutbound: true はEgressの全許可のみ。
    //     Ingressは後続の sgContainer2.addIngressRule(...) で「sgContainer1 からの TCP:8000」を追加しており、
    //     結果として「コンテナ1からの8000番着信 + アウトバウンド全許可」という設定になる。
    //     （注）Auroraへの5432はOutbound側なのでこのSG設定で足りている。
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
        // Q : sgContainer1 がついてるENIからの通信のみ受け付けるという意味？
        // A : その通り。セキュリティグループをIngressのSourceに指定すると、
        //     「そのSGがアタッチされたENIからの通信」だけを許可する（SG IDベースの参照）。
        //     IPレンジ指定と違い、コンテナ1のENIのIPが変わっても追従する。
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
        version: rds.AuroraPostgresEngineVersion.VER_16_13,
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
      // Q : この複数のサブネットを、どのように使われるのか。AZ障害があったら別のAZに移動するとか？
      // A : Auroraの書き込みインスタンス(writer)は、このサブネット群のうち1つのAZに配置される。
      //     複数サブネットを渡すのは「クラスターが利用できるAZの候補」を指定するためで、
      //     AZ障害時は writer のフェイルオーバー先としてもう一方のAZが使える（readers: [] なので
      //     フェイルオーバー先インスタンスは起動に時間がかかる。本当のHAにするにはリーダーレプリカが必要）。
      //     また subnet group として両方のサブネットが登録されるため、後からリーダーを追加すれば別AZに置ける。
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
    // Q : 何故、このlambdaが初期化時に実行されるのか？
    // A : 現状のコードでは、このLambdaは「定義」されているだけで実行されない。
    //     CloudFormationのデプロイ時に自動実行させるには、CDK の custom.Provider を使って
    //     「Custom Resource」としてスタックに組み込む必要がある。
    //       例: const provider = new custom.Provider(this, "DbInitProvider", { onEventHandler: dbInitLambda });
    //           new cdk.CustomResource(this, "DbInitResource", { serviceToken: provider.serviceToken });
    //     これを追加すると、スタック作成・更新時に CloudFormation がこのLambdaをコールし、
    //     テーブル作成などの初期化処理が自動的に実行される。現時点ではこのコードは未実装。
    // Q2 : container2 が 初回はレコードを追加しようとする（？）が、テーブルが無いので必ず失敗する？
    //      container1にリクエストを送る前に、手動でLambdaを実行した方がいい？
    // A2 : 失敗しない。container2/app.py の /data エンドポイントは
    //      「テーブルが存在しなければ CREATE TABLE + INSERT してから SELECT する」
    //      実装になっているので、初回リクエスト時に自分でテーブルを作成・データ投入する。
    //      dbInitLambda は現状 Custom Resource に紐付いていないので実行されないが、
    //      なくても動く。ただし Lambda を Custom Resource 化した場合はデプロイ時に
    //      テーブルが作成済みになるので二重作成チェック（EXISTS）が意味を持つ。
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
        // Q : 誰がusernameやpasswordを決めるのだろう？
        // A : CDKの DatabaseCluster が、マスターユーザーの認証情報を自動生成して
        //     Secrets Manager に保存している（stack.tsのこのコードでは credentials を
        //     明示指定していないため、CDKのデフォルト挙動）。
        //     username は "postgres"（CDKデフォルト）、password はランダム生成文字列。
        //     secretValueFromJson("username") / ("password") は、そのSecrets Managerに
        //     保存済みの値をデプロイ時ではなくLambda起動時に読み取っている。
        DB_PASSWORD: dbSecret.secretValueFromJson("password").toString(),
      },
    });

    // Lambda に Secrets Manager 読み取り権限を付与
    dbSecret.grantRead(dbInitLambda);

    // ============ ECSクラスター ============
    // Q2 : ECSクラスターとECSサービスの役割分担は？
    // A2 : クラスター … コンテナを動かすための「実行基盤」のグループ定義。
    //      VPC・CloudMap名前空間などのインフラ設定を持ち、
    //      Fargate の場合は実態としてはリソースプールへの論理的な紐付け。
    //      サービス … そのクラスター上で「何のコンテナを何個動かし続けるか」を管理する単位。
    //      desiredCount の維持（落ちたら再起動）、ローリングデプロイ、
    //      CloudMap へのIPの登録・削除、SG・サブネットの割り当てを担う。
    //      タスク定義（TaskDefinition）はコンテナのイメージ・CPU・メモリなどの「仕様書」で、
    //      サービスがその仕様書を元にタスク（実際のコンテナ）を起動する。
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
        // Q : この下2行の設定項目の意味は？
        // A : dnsRecordType: A … Cloud Map に登録するDNSレコードのタイプ。
        //     "A" はコンテナ2のタスクENIのIPv4アドレスをそのまま登録する指定
        //     （SRV にすると "service-name._proto" 形式で名前解決する、A だとSRVレコードは作らない）。
        //     dnsTtl: 10秒 … そのAレコードのTTL。コンテナ2が再デプロイなどでIPが変わっても
        //     10秒で古いIPのキャッシュが切れるので、container1 側の名前解決がすぐ新IPに追従する。
        //     Fargate のタスクは再起動のたびにIPが変わるため、短めに設定するのが定石。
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
      // Q : この設定で、どんなログ出力されるのか
      // A : コンテナ1の標準出力(stdout)/標準エラー出力(stderr)が CloudWatch Logs の
      //     /aws/ecs/container1-container1/<タスクID> に送られる
      //     （streamPrefix "container1" がログストリーム名の先頭に付き、コンテナ名・タスクIDと組み合わされる）。
      //     例えば container1 のアプリが print() や logging で出した内容がそのまま記録され、
      //     ECS コンソールの「Logs」タブや CloudWatch Logs コンソールから確認できる。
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
