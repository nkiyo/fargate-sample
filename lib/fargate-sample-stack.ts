import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as logs from 'aws-cdk-lib/aws-logs';

export class FargateSampleStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // -------------------------------------------------------
    // VPC: Public Subnetのみ（NATゲートウェイなし → コスト削減）
    // -------------------------------------------------------
    const vpc = new ec2.Vpc(this, 'FargateVpc', {
      maxAzs: 2,
      // NATゲートウェイを作らない（Public Subnetのみ使用するため不要）
      natGateways: 0,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: 'Public',
          subnetType: ec2.SubnetType.PUBLIC,
        },
      ],
    });

    // -------------------------------------------------------
    // セキュリティグループ: HTTP (80番ポート) のみ許可
    // -------------------------------------------------------
    const sg = new ec2.SecurityGroup(this, 'FargateSg', {
      vpc,
      description: 'Fargate task security group',
      allowAllOutbound: true,
    });
    sg.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(80),
      'Allow HTTP access'
    );

    // -------------------------------------------------------
    // ECS クラスター
    // -------------------------------------------------------
    const cluster = new ecs.Cluster(this, 'FargateCluster', {
      vpc,
      clusterName: 'fargate-sample-cluster',
    });

    // -------------------------------------------------------
    // CloudWatch Logs グループ（コンテナログ出力先）
    // -------------------------------------------------------
    const logGroup = new logs.LogGroup(this, 'FargateLogGroup', {
      logGroupName: '/ecs/fargate-sample',
      // スタック削除時にログも削除
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      // ログ保持期間: 1週間（節約）
      retention: logs.RetentionDays.ONE_WEEK,
    });

    // -------------------------------------------------------
    // タスク定義: 最小スペック (0.25 vCPU / 512 MB)
    // -------------------------------------------------------
    const taskDef = new ecs.FargateTaskDefinition(this, 'FargateTaskDef', {
      memoryLimitMiB: 512,
      cpu: 256, // 0.25 vCPU
    });

    // nginx (Alpine ベース) コンテナを追加
    taskDef.addContainer('NginxContainer', {
      // 軽量な公式 nginx イメージ
      image: ecs.ContainerImage.fromRegistry('public.ecr.aws/nginx/nginx:alpine'),
      portMappings: [{ containerPort: 80 }],
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'nginx',
      }),
      // ヘルスチェック（コンテナが正常に動いているか確認）
      healthCheck: {
        command: ['CMD-SHELL', 'wget -qO- http://localhost/ || exit 1'],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        retries: 3,
      },
    });

    // -------------------------------------------------------
    // Fargate サービス
    // - Public Subnet に配置してパブリック IP を付与
    // - ALB なしで直接アクセス（コスト削減）
    // - 起動タスク数: 1
    // -------------------------------------------------------
    const service = new ecs.FargateService(this, 'FargateService', {
      cluster,
      taskDefinition: taskDef,
      desiredCount: 0,
      securityGroups: [sg],
      // Public Subnet に配置
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      // パブリック IP を割り当て（ECR からイメージを pull するために必要）
      assignPublicIp: true,
      serviceName: 'fargate-sample-service',
    });

    // -------------------------------------------------------
    // 出力: タスクのパブリック IP は ECS コンソールで確認
    // -------------------------------------------------------
    new cdk.CfnOutput(this, 'ClusterName', {
      value: cluster.clusterName,
      description: 'ECS cluster name',
    });

    new cdk.CfnOutput(this, 'ServiceName', {
      value: service.serviceName,
      description: 'Fargate service name',
    });

    new cdk.CfnOutput(this, 'HowToGetIp', {
      value: 'Run scripts/get-ip.sh to get the public IP and curl the Fargate task',
      description: 'How to get public IP of the Fargate task',
    });
  }
}
