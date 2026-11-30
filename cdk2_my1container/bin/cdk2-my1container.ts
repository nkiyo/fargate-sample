#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { My1ContainerStack } from '../lib/my1container-stack';

const app = new cdk.App();

new My1ContainerStack(app, 'My1ContainerStack', {
  // CDK_DEFAULT_ACCOUNT / CDK_DEFAULT_REGION は `aws configure` または
  // 環境変数 AWS_DEFAULT_REGION, AWS_DEFAULT_ACCOUNT から自動取得
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
  description: 'Fargate + 自作コンテナ (uv + FastAPI): Public Subnet 最小コスト構成',
});
