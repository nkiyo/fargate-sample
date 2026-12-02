import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as servicediscovery from "aws-cdk-lib/aws-servicediscovery";

export class My2ContainersStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // 2つのAZを持つVPC(NATゲートウェイは1台で十分なので1台のみ作成)
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 1,
    });

    const [az1, az2] = vpc.availabilityZones;

    // AZごとにサブネットを選択
    // コンテナ1用: public subnet(1つ目のAZ)
    const publicSubnets = vpc.selectSubnets({
      subnetType: ec2.SubnetType.PUBLIC,
      availabilityZones: [az1],
    });
    // コンテナ2用: private subnet(2つ目のAZ)
    const privateSubnets = vpc.selectSubnets({
      subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      availabilityZones: [az2],
    });

    // コンテナ2用のセキュリティグループ(private subnet / AZ-b)
    const sgContainer2 = new ec2.SecurityGroup(this, "SgContainer2", {
      vpc,
      // コンテナ2用の説明(AWSはGroupDescriptionに非ASCIIを許可しないため英語表記)
      description: "container2: allow port 8000 from container1 only",
      allowAllOutbound: true,
    });
    const sgContainer1 = new ec2.SecurityGroup(this, "SgContainer1", {
      vpc,
      description: "container1: allow inbound 8000 and outbound to container2",
      allowAllOutbound: true,
    });
    // 外部(リクエスト元)からコンテナ1の8000番へのアクセスを許可
    sgContainer1.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(8000),
      "HTTP access from the internet"
    );
    // コンテナ1からコンテナ2の8000番へのアクセスを許可
    sgContainer2.addIngressRule(
      ec2.SecurityGroup.fromSecurityGroupId(this, "SgContainer1Ref", sgContainer1.securityGroupId),
      ec2.Port.tcp(8000),
      "access from container1"
    );

    // ECSクラスター(デフォルトのCloudMap名前空間として private DNS "local" を作成)
    const cluster = new ecs.Cluster(this, "Cluster", {
      vpc,
      defaultCloudMapNamespace: {
        name: "local",
        type: servicediscovery.NamespaceType.DNS_PRIVATE,
      },
    });

    // CloudMap: コンテナ1は "container2.local" という名前でコンテナ2を解決できる

    // ----- コンテナ2(受信して応答するだけ)-----
    const container2Service = new ecs.FargateService(this, "Container2Service", {
      cluster,
      serviceName: "container2",
      taskDefinition: new ecs.FargateTaskDefinition(this, "Container2Task", {
        cpu: 256,
        memoryLimitMiB: 512,
      }),
      desiredCount: 1,
      vpcSubnets: privateSubnets,
      // private subnet にはパブリックIPを付けない
      assignPublicIp: false,
      securityGroups: [sgContainer2],
      cloudMapOptions: {
        name: "container2", // => container2.local
        dnsRecordType: servicediscovery.DnsRecordType.A,
        dnsTtl: cdk.Duration.seconds(10),
      },
    });
    container2Service.taskDefinition.addContainer("app", {
      image: ecs.ContainerImage.fromAsset("container2"),
      containerName: "app",
      portMappings: [{ containerPort: 8000 }],
    });

    // ----- コンテナ1(リクエストを転送する)-----
    const container1Service = new ecs.FargateService(this, "Container1Service", {
      cluster,
      serviceName: "container1",
      taskDefinition: new ecs.FargateTaskDefinition(this, "Container1Task", {
        cpu: 256,
        memoryLimitMiB: 512,
      }),
      desiredCount: 1,
      vpcSubnets: publicSubnets,
      // public subnet で動かすためパブリックIPを割り当てる(イメージPull用にも必要)
      assignPublicIp: true,
      securityGroups: [sgContainer1],
    });
    container1Service.taskDefinition.addContainer("app", {
      image: ecs.ContainerImage.fromAsset("container1"),
      containerName: "app",
      portMappings: [{ containerPort: 8000 }],
      environment: {
        // CloudMap で解決できるコンテナ2のURL
        CONTAINER2_URL: "http://container2.local:8000",
      },
    });
  }
}
