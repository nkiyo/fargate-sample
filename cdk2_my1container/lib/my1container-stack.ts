import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as logs from 'aws-cdk-lib/aws-logs';

export class My1ContainerStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // -------------------------------------------------------
    // ECR リポジトリ
    // -------------------------------------------------------
    const repository = new ecr.Repository(this, 'AppRepository', {
      repositoryName: 'my1container-app',
      // スタック削除時にリポジトリごと削除（学習・検証用途）
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      emptyOnDelete: true,
    });

    // -------------------------------------------------------
    // Docker イメージアセット（cdk deploy 時に自動ビルド＆ECR push）
    // -------------------------------------------------------
    const imageAsset = new ecr_assets.DockerImageAsset(this, 'AppImage', {
      // Dockerfile が置いてある app/ ディレクトリを指定
      directory: path.join(__dirname, '..', 'app'),
    });

    // -------------------------------------------------------
    // VPC: Public Subnet のみ（NAT ゲートウェイなし → コスト削減）
    // -------------------------------------------------------
    const vpc = new ec2.Vpc(this, 'AppVpc', {
      maxAzs: 2,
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
    // セキュリティグループ: 8080 番ポートのみ許可
    // -------------------------------------------------------
    const sg = new ec2.SecurityGroup(this, 'AppSg', {
      vpc,
      description: 'Fargate task security group',
      allowAllOutbound: true,
    });
    sg.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(8080),
      'Allow HTTP access on 8080'
    );

    // -------------------------------------------------------
    // ECS クラスター
    // -------------------------------------------------------
    const cluster = new ecs.Cluster(this, 'AppCluster', {
      vpc,
      clusterName: 'my1container-cluster',
    });

    // -------------------------------------------------------
    // CloudWatch Logs グループ
    // -------------------------------------------------------
    const logGroup = new logs.LogGroup(this, 'AppLogGroup', {
      logGroupName: '/ecs/my1container',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      retention: logs.RetentionDays.ONE_WEEK,
    });

    // -------------------------------------------------------
    // タスク定義: 最小スペック (0.25 vCPU / 512 MB)
    // -------------------------------------------------------
    const taskDef = new ecs.FargateTaskDefinition(this, 'AppTaskDef', {
      memoryLimitMiB: 512,
      cpu: 256,
    });

    taskDef.addContainer('AppContainer', {
      // DockerImageAsset からビルド済みイメージを使用
      image: ecs.ContainerImage.fromDockerImageAsset(imageAsset),
      portMappings: [{ containerPort: 8080 }],
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'app',
      }),
      healthCheck: {
        command: ['CMD-SHELL', 'curl -f http://localhost:8080/health || exit 1'],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        retries: 3,
      },
    });

    // -------------------------------------------------------
    // Fargate サービス
    // - Public Subnet に配置してパブリック IP を付与
    // - ALB なしで直接アクセス（コスト削減）
    // - desiredCount: 1（動作確認用。不要時は 0 に戻す）
    // -------------------------------------------------------
    const service = new ecs.FargateService(this, 'AppService', {
      cluster,
      taskDefinition: taskDef,
      desiredCount: 0,
      securityGroups: [sg],
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      assignPublicIp: true,
      serviceName: 'my1container-service',
      // ダウンタイムを明示的に許容（タスク 1 台構成）
      minHealthyPercent: 0,
    });

    // -------------------------------------------------------
    // 出力
    // -------------------------------------------------------
    new cdk.CfnOutput(this, 'RepositoryUri', {
      value: repository.repositoryUri,
      description: 'ECR repository URI',
    });

    new cdk.CfnOutput(this, 'ClusterName', {
      value: cluster.clusterName,
      description: 'ECS cluster name',
    });

    new cdk.CfnOutput(this, 'ServiceName', {
      value: service.serviceName,
      description: 'Fargate service name',
    });

    new cdk.CfnOutput(this, 'HowToGetIp', {
      value: 'Run scripts/get-ip-and-curl.sh to get the public IP and curl the Fargate task',
      description: 'How to get public IP of the Fargate task',
    });
  }
}
