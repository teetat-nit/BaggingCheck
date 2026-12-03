import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { BagcheckPocStack, type PocSettings } from '../lib/bagcheck-poc-stack.js';

/**
 * CDK app. POC only for now (docs/backlog/poc-aws-deploy-backlog.md): one stack on the Happy
 * Path network. Account and Region come from the CLI credentials (CDK_DEFAULT_*), and the Happy
 * Path IDs from `-c hp:*` values that tools/poc-deploy.mjs reads from its CloudFormation stack.
 * Nothing account-specific is committed.
 */
const app = new cdk.App();
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

const settings = app.node.tryGetContext('bagcheck:poc') as PocSettings;
const ctx = (key: string): string => {
  const v: unknown = app.node.tryGetContext(key);
  if (typeof v !== 'string' || v === '') {
    throw new Error(`Missing context "${key}". Deploy with: pnpm poc:deploy`);
  }
  return v;
};

const stack = new BagcheckPocStack(app, 'Bagcheck-Poc', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
  description: 'BagCheck POC on the Happy Path network, cluster and load balancer (ADR-013)',
  settings,
  signingKeySecretName: 'bagcheck-poc/auth-signing-key',
  happyPath: (scope) => {
    const vpc = ec2.Vpc.fromLookup(scope, 'HpVpc', { vpcId: ctx('hp:vpcId') });
    const albSecurityGroup = ec2.SecurityGroup.fromSecurityGroupId(
      scope,
      'HpAlbSg',
      ctx('hp:albSecurityGroupId'),
      { allowAllOutbound: false, mutable: true },
    );
    return {
      vpc,
      albSecurityGroup,
      albDnsName: ctx('hp:albDnsName'),
      cluster: ecs.Cluster.fromClusterAttributes(scope, 'HpCluster', {
        clusterName: ctx('hp:clusterName'),
        vpc,
        securityGroups: [],
      }),
      listener: elbv2.ApplicationListener.fromApplicationListenerAttributes(scope, 'HpListener', {
        listenerArn: ctx('hp:listenerArn'),
        securityGroup: albSecurityGroup,
      }),
    };
  },
  apiImage: ecs.ContainerImage.fromAsset(repoRoot, {
    file: 'Dockerfile',
    target: 'aws',
    platform: Platform.LINUX_AMD64,
  }),
  webSource: s3deploy.Source.asset(`${repoRoot}apps/web/dist`),
});

for (const [k, v] of Object.entries({ app: 'bagcheck', env: 'poc', project: 'happy-path' })) {
  cdk.Tags.of(stack).add(k, v);
}
