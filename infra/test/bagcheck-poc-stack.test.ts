import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { beforeAll, describe, expect, it } from 'vitest';
import { BagcheckPocStack, ORIGIN_HEADER, type PocSettings } from '../lib/bagcheck-poc-stack.js';

const settings: PocSettings = {
  happyPathStack: 'happy-path-test',
  listenerRulePriority: 10,
  dbSubnetCidrs: ['10.0.20.0/24', '10.0.21.0/24'],
  auroraEngineVersion: '16.15',
  auroraMaxAcu: 2,
  auroraAutoPauseMinutes: 5,
  apiCpu: 512,
  apiMemoryMiB: 1024,
  photoExpiryDays: 30,
  logRetentionDays: 30,
};

let t: Template;

beforeAll(() => {
  const app = new cdk.App();
  const stack = new BagcheckPocStack(app, 'Test', {
    env: { account: '111111111111', region: 'ap-southeast-2' },
    settings,
    signingKeySecretName: 'bagcheck-poc/auth-signing-key',
    // Stand-ins for the Happy Path resources (in the real app these are imports).
    happyPath: (scope) => {
      const vpc = ec2.Vpc.fromVpcAttributes(scope, 'Vpc', {
        vpcId: 'vpc-1',
        availabilityZones: ['ap-southeast-2a', 'ap-southeast-2b'],
        publicSubnetIds: ['subnet-pub1', 'subnet-pub2'],
        privateSubnetIds: ['subnet-priv1', 'subnet-priv2'],
      });
      const albSecurityGroup = ec2.SecurityGroup.fromSecurityGroupId(scope, 'AlbSg', 'sg-alb', {
        allowAllOutbound: false,
      });
      return {
        vpc,
        albSecurityGroup,
        albDnsName: 'alb.example.com',
        cluster: ecs.Cluster.fromClusterAttributes(scope, 'Cluster', {
          clusterName: 'hp',
          vpc,
          securityGroups: [],
        }),
        listener: elbv2.ApplicationListener.fromApplicationListenerAttributes(scope, 'L', {
          listenerArn:
            'arn:aws:elasticloadbalancing:ap-southeast-2:111111111111:listener/app/hp/1/2',
          securityGroup: albSecurityGroup,
        }),
      };
    },
    apiImage: ecs.ContainerImage.fromRegistry('bagcheck-api:test'),
  });
  t = Template.fromStack(stack);
});

describe('BagCheck POC stack', () => {
  it('runs Aurora Serverless v2 that pauses when idle, encrypted, in its own subnets', () => {
    t.hasResourceProperties('AWS::RDS::DBCluster', {
      Engine: 'aurora-postgresql',
      StorageEncrypted: true,
      ServerlessV2ScalingConfiguration: {
        MinCapacity: 0,
        MaxCapacity: 2,
        SecondsUntilAutoPause: 300,
      },
    });
    t.hasResourceProperties('AWS::RDS::DBInstance', { PubliclyAccessible: false });
    // Two new subnets whose route tables get no internet route (SEC-07).
    t.resourceCountIs('AWS::EC2::Subnet', 2);
    t.resourceCountIs('AWS::EC2::Route', 0);
    t.resourceCountIs('AWS::EC2::NatGateway', 0);
  });

  it('keeps photos private, TLS-only and KMS-encrypted (SEC-04)', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          Match.objectLike({
            ServerSideEncryptionByDefault: Match.objectLike({ SSEAlgorithm: 'aws:kms' }),
          }),
        ],
      },
      VersioningConfiguration: { Status: 'Enabled' },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });

  it('routes only CloudFront-tagged /api/* requests to BagCheck on the shared load balancer', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Priority: 10,
      Conditions: Match.arrayWith([
        Match.objectLike({
          Field: 'http-header',
          HttpHeaderConfig: Match.objectLike({ HttpHeaderName: ORIGIN_HEADER }),
        }),
        Match.objectLike({ Field: 'path-pattern' }),
      ]),
    });
  });

  it('serves HTTPS with the SEC-09 headers and a camera-only permissions policy', () => {
    t.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp("frame-ancestors 'none'"),
          }),
          StrictTransportSecurity: Match.objectLike({ AccessControlMaxAgeSec: 31536000 }),
        }),
        CustomHeadersConfig: {
          Items: [
            Match.objectLike({
              Header: 'Permissions-Policy',
              Value: Match.stringLikeRegexp('camera=\\(self\\)'),
            }),
          ],
        },
      }),
    });
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
      }),
    });
  });

  it('passes DB passwords and the signing key as secrets, never as plain environment', () => {
    const defs = t.findResources('AWS::ECS::TaskDefinition');
    const json = JSON.stringify(defs);
    for (const name of ['DB_API_PASSWORD', 'AUTH_LOCAL_SIGNING_KEY', 'DB_ADMIN_PASSWORD']) {
      expect(json).toContain(`"Name":"${name}","ValueFrom"`);
      expect(json).not.toContain(`"Name":"${name}","Value"`);
    }
  });

  it('gives the API task S3 access to photos/* only, never s3:*', () => {
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'));
    expect(policies).not.toContain('"s3:*"');
    expect(policies).toContain('/photos/*');
  });
});
