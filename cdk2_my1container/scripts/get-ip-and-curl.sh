#!/usr/bin/env bash
# Fargate タスクのパブリック IP を取得して curl でアクセスするスクリプト
set -euo pipefail

CLUSTER="my1container-cluster"

echo "=== Step 1: タスク ARN を取得 ==="
TASK_ARN=$(aws ecs list-tasks \
  --cluster "$CLUSTER" \
  --query "taskArns[0]" \
  --output text)

if [ "$TASK_ARN" = "None" ] || [ -z "$TASK_ARN" ]; then
  echo "ERROR: 実行中のタスクが見つかりません。desiredCount が 1 以上か確認してください。" >&2
  exit 1
fi
echo "Task ARN: $TASK_ARN"

echo ""
echo "=== Step 2: ENI ID を取得 ==="
ENI_ID=$(aws ecs describe-tasks \
  --cluster "$CLUSTER" \
  --tasks "$TASK_ARN" \
  --query "tasks[0].attachments[0].details[?name=='networkInterfaceId'].value" \
  --output text)

if [ -z "$ENI_ID" ]; then
  echo "ERROR: ENI ID が取得できませんでした。タスクが RUNNING 状態か確認してください。" >&2
  exit 1
fi
echo "ENI ID: $ENI_ID"

echo ""
echo "=== Step 3: パブリック IP を取得 ==="
PUBLIC_IP=$(aws ec2 describe-network-interfaces \
  --network-interface-ids "$ENI_ID" \
  --query "NetworkInterfaces[0].Association.PublicIp" \
  --output text)

if [ "$PUBLIC_IP" = "None" ] || [ -z "$PUBLIC_IP" ]; then
  echo "ERROR: パブリック IP が取得できませんでした。" >&2
  exit 1
fi
echo "Public IP: $PUBLIC_IP"

echo ""
echo "=== Step 4: curl でアクセス ==="
echo "URL: http://$PUBLIC_IP:8080/"
curl -sv "http://$PUBLIC_IP:8080/"
