#!/usr/bin/env bash
# cdk stack の動作確認スクリプト
# container1(Fargate, public subnet)のパブリックIPを自動取得してcurlで確認する
set -euo pipefail

STACK_NAME="My2ContainersStack"
CLUSTER_NAME="My2ContainersStack-ClusterEB0386A7-EI4sklTt2rB0"
SERVICE_NAME="container1"

# container1 サービスの起動中タスクを1件取得
TASK_ARN=$(aws ecs list-tasks --cluster "$CLUSTER_NAME" --service-name "$SERVICE_NAME" --query 'taskArns[0]' --output text)
if [ -z "$TASK_ARN" ] || [ "$TASK_ARN" = "None" ]; then
  echo "ERROR: container1 のタスクが見つかりません" >&2
  exit 1
fi
TASK_ID=$(echo "$TASK_ARN" | awk -F/ '{print $NF}')
echo "task: $TASK_ID"

# タスクのENI IDを取得
ENI_ID=$(aws ecs describe-tasks --cluster "$CLUSTER_NAME" --tasks "$TASK_ID" \
  --output json \
  | jq -r ".tasks[0].attachments[]
           | select(.type == \"ElasticNetworkInterface\")
           | .details[]
           | select(.name == \"networkInterfaceId\")
           | .value" | head -1)
if [ -z "$ENI_ID" ] || [ "$ENI_ID" = "None" ]; then
  echo "ERROR: タスクのENIが見つかりません(まだ起動中の可能性)" >&2
  exit 1
fi

# ENIからパブリックIPを取得
PUBLIC_IP=$(aws ec2 describe-network-interfaces --network-interface-ids "$ENI_ID" \
  --query 'NetworkInterfaces[0].Association.PublicIp' --output text)
if [ -z "$PUBLIC_IP" ] || [ "$PUBLIC_IP" = "None" ]; then
  echo "ERROR: パブリックIPが割り当てられていません" >&2
  exit 1
fi
URL="http://$PUBLIC_IP:8000"
echo "container1: $URL"
echo ""

# 1) container1 自身へのアクセス
echo "--- GET / (container1 直接) ---"
curl -s -m 10 -w '\nHTTP %{http_code}\n' "$URL/"

# 2) container1 -> container2 (CloudMap "container2.local") への転送
echo "--- GET /forward (container1 経由で container2 へ転送) ---"
curl -s -m 10 -w '\nHTTP %{http_code}\n' "$URL/forward"
