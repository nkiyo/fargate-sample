# fargate-sample

CDK で作る Fargate サンプル（最小コスト構成）

## 構成

```
VPC (Public Subnet x2 AZ)
  └── ECS Cluster
        └── Fargate Service (タスク数: 1)
              └── nginx:alpine コンテナ (0.25vCPU / 512MB)
                    └── ポート 80 公開（パブリック IP 直接アクセス）
```

**コスト削減ポイント**
- NATゲートウェイなし（Public Subnet に直接配置）
- ALBなし（パブリック IP で直接アクセス）
- 最小スペック: 0.25 vCPU / 512 MB
- ログ保持: 1週間のみ

## デプロイ手順

```bash
# 初回のみ: CDK Bootstrap
npx cdk bootstrap

# デプロイ
npx cdk deploy

# 差分確認
npx cdk diff
```

## アクセス方法

デプロイ後、タスクのパブリック IP を確認して curl でアクセス:

```bash
# タスク ARN を取得
aws ecs list-tasks --cluster fargate-sample-cluster

# パブリック IP を確認
aws ecs describe-tasks \
  --cluster fargate-sample-cluster \
  --tasks <タスクARN> \
  --query 'tasks[0].attachments[0].details[?name==`networkInterfaceId`].value' \
  --output text | xargs -I{} \
  aws ec2 describe-network-interfaces \
  --network-interface-ids {} \
  --query 'NetworkInterfaces[0].Association.PublicIp' \
  --output text

# HTTP アクセス確認
curl http://<パブリックIP>/
```

## 後片付け

```bash
npx cdk destroy
```
