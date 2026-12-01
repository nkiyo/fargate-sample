#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { My2ContainersStack } from "../lib/stack";

const app = new cdk.App();
new My2ContainersStack(app, "My2ContainersStack", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
});
