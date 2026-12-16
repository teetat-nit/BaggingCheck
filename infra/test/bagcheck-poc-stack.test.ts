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
  postgresVersion: '16.16',
  apiCpu: 512,
  apiMemoryMiB: 1024,
  photoExpiryDays: 30,
  logRetentionDays: 30,
  officeHours: { startHour: 8, stopHour: 17, startDays: 'MON-FRI' },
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
  it('runs one small RDS PostgreSQL instance, encrypted, private, in its own subnets', () => {
    t.resourceCountIs('AWS::RDS::DBCluster', 0);
    t.resourceCountIs('AWS::RDS::DBInstance', 1);
    t.hasResourceProperties('AWS::RDS::DBInstance', {
      Engine: 'postgres',
      EngineVersion: '16.16',
      DBInstanceClass: 'db.t4g.micro',
      AllocatedStorage: '20',
      StorageEncrypted: true,
      PubliclyAccessible: false,
      MultiAZ: false,
      DeletionProtection: false,
      CACertificateIdentifier: 'rds-ca-rsa2048-g1',
    });
    // The setup task names that CA's root so Prisma migrate can verify the server (verify, not skip).
    t.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: Match.arrayWith([
        Match.objectLike({
          Name: 'setup',
          Environment: Match.arrayWith([
            Match.objectLike({
              Name: 'DB_SSL_CA_SUBJECT',
              Value: Match.stringLikeRegexp('Root CA RSA2048 G1$'),
            }),
          ]),
        }),
      ]),
    });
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

  it('disables ACLs and refuses TLS older than 1.2 (SEC-04)', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
    });
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { NumericLessThan: { 's3:TlsVersion': 1.2 } },
          }),
        ]),
      },
    });
  });

  it('refuses writes without SSE-KMS or with another key (SEC-04)', () => {
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'DenyWritesWithoutSseKms',
            Effect: 'Deny',
            Action: 's3:PutObject',
            Condition: { StringNotEquals: { 's3:x-amz-server-side-encryption': 'aws:kms' } },
          }),
          Match.objectLike({
            Sid: 'DenyWritesWithOtherKey',
            Effect: 'Deny',
            Action: 's3:PutObject',
            Condition: {
              StringNotEquals: {
                's3:x-amz-server-side-encryption-aws-kms-key-id': Match.anyValue(),
              },
            },
          }),
        ]),
      },
    });
  });

  it('lets only the API role read or write photo bytes, whatever IAM grants elsewhere', () => {
    const policy = Object.values(t.findResources('AWS::S3::BucketPolicy'))[0] as {
      Properties: { PolicyDocument: { Statement: Record<string, unknown>[] } };
    };
    const deny = policy.Properties.PolicyDocument.Statement.find(
      (st) => st.Sid === 'DenyObjectDataExceptApp',
    );
    expect(deny).toMatchObject({ Effect: 'Deny', Principal: { AWS: '*' } });
    expect(deny?.Action).toEqual(expect.arrayContaining(['s3:GetObject', 's3:PutObject']));
    const roles = (deny?.Condition as { ArnNotEquals: { 'aws:PrincipalArn': unknown } })
      .ArnNotEquals['aws:PrincipalArn'];
    expect(JSON.stringify(roles)).toContain('ApiTaskTaskRole');
  });

  it('allows only the signed upload headers from the app origin in CORS (SEC-05)', () => {
    const bucket = Object.values(t.findResources('AWS::S3::Bucket'))[0] as {
      Properties: { CorsConfiguration: { CorsRules: { AllowedHeaders: string[] }[] } };
    };
    const headers = bucket.Properties.CorsConfiguration.CorsRules[0]?.AllowedHeaders ?? [];
    expect(headers).not.toContain('*');
    expect(headers).toEqual(expect.arrayContaining(['content-type', 'x-amz-checksum-sha256']));
  });

  it('routes only requests carrying the API Gateway header to BagCheck on the shared load balancer', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Priority: 10,
      Conditions: [
        Match.objectLike({
          Field: 'http-header',
          HttpHeaderConfig: Match.objectLike({ HttpHeaderName: ORIGIN_HEADER }),
        }),
      ],
    });
  });

  it('enters over HTTPS through API Gateway, which adds the routing header and rate-limits', () => {
    t.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
      IntegrationType: 'HTTP_PROXY',
      IntegrationUri: 'http://alb.example.com/{proxy}',
      RequestParameters: { [`overwrite:header.${ORIGIN_HEADER}`]: Match.anyValue() },
    });
    t.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: Match.objectLike({
        ThrottlingRateLimit: 50,
        ThrottlingBurstLimit: 100,
      }),
    });
    t.resourceCountIs('AWS::CloudFront::Distribution', 0);
  });

  it('has the API container serve the web app (with its security headers)', () => {
    const defs = JSON.stringify(t.findResources('AWS::ECS::TaskDefinition'));
    expect(defs).toContain('"Name":"WEB_DIST_DIR","Value":"/app/apps/web/dist"');
  });

  it('generates a DB admin password AWS accepts and that is safe inside a URL', () => {
    const excluded = Object.values(t.findResources('AWS::SecretsManager::Secret'))
      .map((r) => r.Properties as { GenerateSecretString?: { ExcludeCharacters?: string } })
      .map((p) => p.GenerateSecretString?.ExcludeCharacters)
      .find((x) => x !== undefined);
    expect(excluded).toBeDefined();
    // URL-special characters are excluded...
    for (const c of ['@', ':', '/', '?', '#', '%', '\\', ' ']) expect(excluded).toContain(c);
    // ...but '-' and '_' stay allowed: excluding every punctuation character fails at deploy.
    expect(excluded).not.toContain('-');
    expect(excluded).not.toContain('_');
  });

  it('passes DB passwords and the signing key as secrets, never as plain environment', () => {
    const defs = t.findResources('AWS::ECS::TaskDefinition');
    const json = JSON.stringify(defs);
    for (const name of ['DB_API_PASSWORD', 'AUTH_LOCAL_SIGNING_KEY', 'DB_ADMIN_PASSWORD']) {
      expect(json).toContain(`"Name":"${name}","ValueFrom"`);
      expect(json).not.toContain(`"Name":"${name}","Value"`);
    }
  });

  it('gives the API task S3 access to photos/* and exports/* only, never s3:*', () => {
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'));
    expect(policies).not.toContain('"s3:*"');
    expect(policies).toContain('/photos/*');
    expect(policies).toContain('/exports/*');
  });

  it('starts the database and API on weekdays at 08:00 and stops them every day at 17:00 (Thailand)', () => {
    const schedules = Object.values(t.findResources('AWS::Scheduler::Schedule')).map((r) => {
      const p = r.Properties as {
        ScheduleExpression: string;
        ScheduleExpressionTimezone: string;
        State: string;
        Target: { Arn: unknown; Input: unknown };
      };
      expect(p.ScheduleExpressionTimezone).toBe('Asia/Bangkok');
      expect(p.State).toBe('ENABLED');
      const action = /aws-sdk:(\w+:\w+)/.exec(JSON.stringify(p.Target.Arn))?.[1] ?? '';
      const count = /DesiredCount\D+(\d)/.exec(JSON.stringify(p.Target.Input))?.[1] ?? '';
      return `${p.ScheduleExpression} ${action} ${count}`.trim();
    });
    expect(schedules.sort()).toEqual([
      'cron(0 17 ? * * *) ecs:updateService 0',
      'cron(0 8 ? * MON-FRI *) rds:startDBInstance',
      'cron(10 8 ? * MON-FRI *) ecs:updateService 1',
      'cron(5 17 ? * * *) rds:stopDBInstance',
    ]);
  });

  it('lets the schedules touch only the BagCheck service and database', () => {
    const statements = Object.values(t.findResources('AWS::IAM::Policy'))
      .flatMap(
        (r) =>
          (
            r.Properties as {
              PolicyDocument: { Statement: { Action: string | string[]; Resource: unknown }[] };
            }
          ).PolicyDocument.Statement,
      )
      .filter((s) => /ecs:UpdateService|rds:/.test(JSON.stringify(s.Action)));
    expect(statements.length).toBeGreaterThan(0);
    for (const s of statements) {
      expect(s.Resource).not.toBe('*');
      expect(JSON.stringify(s.Resource)).toMatch(/Api|Db/);
    }
  });

  it('expires report zips under exports/ after a day (ADR-014)', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({ Prefix: 'exports/', ExpirationInDays: 1, Status: 'Enabled' }),
        ]),
      },
    });
  });
});
