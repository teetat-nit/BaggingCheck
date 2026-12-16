import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpUrlIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import { OfficeHours, type OfficeHoursSettings } from './office-hours.js';
import { hardenPrivateBucket } from './private-bucket.js';

/** Same as EXPORT_EXPIRY_DAYS in @bagcheck/contracts (report zips, ADR-014). */
const EXPORT_EXPIRY_DAYS = 1;

/** Per-stage values from cdk.json context (`bagcheck:poc`). */
export interface PocSettings {
  happyPathStack: string;
  listenerRulePriority: number;
  dbSubnetCidrs: [string, string];
  /** RDS for PostgreSQL engine version, e.g. "16.16". */
  postgresVersion: string;
  apiCpu: number;
  apiMemoryMiB: number;
  photoExpiryDays: number;
  logRetentionDays: number;
  /** The database and API run only in these hours (Thailand time). */
  officeHours: OfficeHoursSettings;
}

/**
 * The Happy Path resources BagCheck runs on. Only referenced: the Happy Path stacks are never
 * modified. The only things added next to them are BagCheck's own listener rule, two
 * database subnets, and one egress rule on the load balancer's security group.
 */
export interface HappyPathRefs {
  vpc: ec2.IVpc;
  cluster: ecs.ICluster;
  listener: elbv2.IApplicationListener;
  albDnsName: string;
  albSecurityGroup: ec2.ISecurityGroup;
}

export interface BagcheckPocStackProps extends cdk.StackProps {
  settings: PocSettings;
  /** Builds the Happy Path references inside this stack (lookups need a stack scope). */
  happyPath: (scope: Construct) => HappyPathRefs;
  /** API + setup image (Dockerfile target "aws"). */
  apiImage: ecs.ContainerImage;
  /** Secrets Manager name of the ES256 sign-in key, created by tools/poc-deploy.mjs. */
  signingKeySecretName: string;
}

const API_PORT = 3000;
/** API Gateway adds this header; the load balancer forwards only matching requests to BagCheck. */
export const ORIGIN_HEADER = 'X-BagCheck-Origin';

/**
 * BagCheck POC (docs/backlog/poc-aws-deploy-backlog.md, ADR-013): the API (which also serves the
 * web app) as a Fargate service on the Happy Path cluster, network and load balancer, behind an
 * API Gateway HTTP API for HTTPS (the phone camera needs it; CloudFront is not available to this
 * account yet). RDS for PostgreSQL on db.t4g.micro (Aurora needs a paid-plan account), S3 photos. Everything is removable.
 */
export class BagcheckPocStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BagcheckPocStackProps) {
    super(scope, id, props);
    const s = props.settings;
    const hp = props.happyPath(this);
    const destroy = cdk.RemovalPolicy.DESTROY; // POC: synthetic data only

    const key = new kms.Key(this, 'Key', {
      alias: 'alias/bagcheck-poc',
      description: 'BagCheck POC data key (photos, database, secrets)',
      enableKeyRotation: true,
      pendingWindow: cdk.Duration.days(7),
      removalPolicy: destroy,
    });

    // ---- Secrets (generated; never in the template or the repo) -------------------------
    const noPunctuation = { excludePunctuation: true, passwordLength: 32 };
    const secret = (sid: string, name: string) =>
      new secretsmanager.Secret(this, sid, {
        secretName: `bagcheck-poc/${name}`,
        encryptionKey: key,
        generateSecretString: noPunctuation,
        removalPolicy: destroy,
      });
    const migratorPw = secret('MigratorPassword', 'db-migrator');
    const apiPw = secret('ApiPassword', 'db-api');
    const readonlyPw = secret('ReadonlyPassword', 'db-readonly');
    const seedPw = secret('SeedPassword', 'seed-login');
    // Routing key between API Gateway and the load balancer (not an authentication control).
    const originKey = secret('OriginKey', 'origin-key');
    const originKeyValue = originKey.secretValue.unsafeUnwrap();
    const signingKey = secretsmanager.Secret.fromSecretNameV2(
      this,
      'SigningKey',
      props.signingKeySecretName,
    );

    // ---- Network: BagCheck's own security groups and isolated DB subnets ----------------
    const appSg = new ec2.SecurityGroup(this, 'AppSg', {
      vpc: hp.vpc,
      description: 'BagCheck POC API and setup tasks',
      allowAllOutbound: true, // S3, Secrets Manager, ECR and Logs through the Happy Path NAT
    });
    const dbSg = new ec2.SecurityGroup(this, 'DbSg', {
      vpc: hp.vpc,
      description: 'BagCheck POC PostgreSQL',
      allowAllOutbound: false,
    });
    dbSg.addIngressRule(appSg, ec2.Port.tcp(5432), 'BagCheck tasks to PostgreSQL');
    appSg.addIngressRule(hp.albSecurityGroup, ec2.Port.tcp(API_PORT), 'Load balancer to API');
    hp.albSecurityGroup.addEgressRule(
      appSg,
      ec2.Port.tcp(API_PORT),
      'Load balancer to BagCheck API',
    );

    const azs = hp.vpc.availabilityZones;
    const dbSubnets = s.dbSubnetCidrs.map((cidrBlock, i) => {
      const availabilityZone = azs[i];
      if (!availabilityZone) throw new Error('The Happy Path VPC needs two Availability Zones');
      // A new route table with the local route only: no internet path (SEC-07).
      return new ec2.Subnet(this, `DbSubnet${i + 1}`, {
        vpcId: hp.vpc.vpcId,
        availabilityZone,
        cidrBlock,
        mapPublicIpOnLaunch: false,
      });
    });

    // ---- RDS for PostgreSQL, smallest instance (Free Tier eligible) ----------------------
    const majorVersion = s.postgresVersion.split('.')[0] ?? s.postgresVersion;
    const db = new rds.DatabaseInstance(this, 'Db', {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.of(s.postgresVersion, majorVersion),
      }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      // Pinned so the setup task knows which root CA to give Prisma (see DB_SSL_CA_SUBJECT).
      caCertificate: rds.CaCertificate.RDS_CA_RSA2048_G1,
      credentials: rds.Credentials.fromGeneratedSecret('bagcheck_admin', {
        secretName: 'bagcheck-poc/db-admin',
        encryptionKey: key,
        // Keep '-' and '_' (URL-safe); AWS needs at least one punctuation character.
        excludeCharacters: '!"#$%&\'()*+,./:;<=>?@[\\]^`{|}~ ',
      }),
      vpc: hp.vpc,
      vpcSubnets: { subnets: dbSubnets },
      securityGroups: [dbSg],
      publiclyAccessible: false,
      multiAz: false,
      allocatedStorage: 20,
      storageType: rds.StorageType.GP2,
      storageEncrypted: true,
      storageEncryptionKey: key,
      backupRetention: cdk.Duration.days(1),
      // UTC; 12:00-12:30 in Thailand. A stopped database gets no backups, so this must be inside
      // office hours. The maintenance window is left alone: CloudFormation may replace the
      // database (and lose its data) to change it.
      preferredBackupWindow: '05:00-05:30',
      deleteAutomatedBackups: true,
      deletionProtection: false,
      removalPolicy: destroy,
    });
    const adminSecret = db.secret;
    if (!adminSecret) throw new Error('Database admin secret missing');

    // ---- Photo bucket (SEC-04) -----------------------------------------------------------
    // A fixed, predictable name (account + Region, resolved at deploy).
    const photoBucketName = `bagcheck-poc-photos-${this.account}-${this.region}`;
    const photos = new s3.Bucket(this, 'Photos', {
      bucketName: photoBucketName,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: key,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      // ACLs off: only the bucket policy and IAM decide access (no object can be made public).
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      versioned: true,
      lifecycleRules: [
        {
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
          expiration: cdk.Duration.days(s.photoExpiryDays),
          noncurrentVersionExpiration: cdk.Duration.days(1),
        },
        // Report zips (ADR-014) are short-lived copies of photos already kept under photos/.
        {
          id: 'ExpireExports',
          prefix: 'exports/',
          expiration: cdk.Duration.days(EXPORT_EXPIRY_DAYS),
        },
      ],
      removalPolicy: destroy,
      autoDeleteObjects: true,
    });

    // ---- HTTPS entry: API Gateway HTTP API -> Happy Path load balancer --------------------
    // POC exception (ADR-013): the load balancer has no TLS listener (no domain/certificate), so
    // API Gateway reaches it over HTTP. Phones always use HTTPS to API Gateway.
    const toAlb = (path: string) =>
      new HttpUrlIntegration(`Alb${path ? 'Proxy' : 'Root'}`, `http://${hp.albDnsName}/${path}`, {
        parameterMapping: new apigwv2.ParameterMapping().overwriteHeader(
          ORIGIN_HEADER,
          apigwv2.MappingValue.custom(originKeyValue),
        ),
      });
    const httpApi = new apigwv2.HttpApi(this, 'Entry', {
      apiName: 'bagcheck-poc',
      description: 'BagCheck POC HTTPS entry (ADR-013)',
      createDefaultStage: false,
    });
    httpApi.addRoutes({ path: '/', methods: [apigwv2.HttpMethod.ANY], integration: toAlb('') });
    httpApi.addRoutes({
      path: '/{proxy+}',
      methods: [apigwv2.HttpMethod.ANY],
      integration: toAlb('{proxy}'),
    });
    // Rate limit at the edge in place of the WAF rule (SEC-08 exception, ADR-013).
    httpApi.addStage('Stage', {
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: 50, burstLimit: 100 },
    });
    const appOrigin = `https://${httpApi.apiId}.execute-api.${this.region}.amazonaws.com`;

    // Browser uploads go straight to S3 on presigned URLs (SEC-05), from the app origin only.
    photos.addCorsRule({
      allowedOrigins: [appOrigin],
      allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
      // Only the headers a presigned upload signs (SEC-05), not any header.
      allowedHeaders: [
        'content-type',
        'x-amz-checksum-sha256',
        'x-amz-sdk-checksum-algorithm',
        'x-amz-server-side-encryption',
        'x-amz-server-side-encryption-aws-kms-key-id',
      ],
      exposedHeaders: ['ETag'],
      maxAge: 3000,
    });

    // ---- API on Fargate (Happy Path cluster) ---------------------------------------------
    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: s.logRetentionDays as logs.RetentionDays,
      removalPolicy: destroy,
    });
    const platform = {
      cpuArchitecture: ecs.CpuArchitecture.X86_64,
      operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
    };
    const dbHost = db.dbInstanceEndpointAddress;

    const apiTask = new ecs.FargateTaskDefinition(this, 'ApiTask', {
      cpu: s.apiCpu,
      memoryLimitMiB: s.apiMemoryMiB,
      runtimePlatform: platform,
    });
    apiTask.addContainer('api', {
      image: props.apiImage,
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'api', logGroup }),
      portMappings: [{ containerPort: API_PORT }],
      environment: {
        PORT: String(API_PORT),
        LOG_LEVEL: 'info',
        CORS_ALLOWED_ORIGINS: appOrigin,
        DB_HOST: dbHost,
        DB_POOL_MAX: '5',
        DB_CONNECT_TIMEOUT_MS: '30000',
        // /health must not touch the DB, so the cluster can pause (section 9).
        HEALTH_DB_CHECK: 'false',
        AUTH_PROVIDERS: 'local',
        AUTH_COOKIE_SECURE: 'true',
        S3_PHOTO_BUCKET: photos.bucketName,
        S3_SSE_KMS_KEY_ID: key.keyArn,
        AWS_REGION: this.region,
        // The container also serves the web app and its security headers (no CDN, ADR-013).
        WEB_DIST_DIR: '/app/apps/web/dist',
      },
      secrets: {
        DB_API_PASSWORD: ecs.Secret.fromSecretsManager(apiPw),
        AUTH_LOCAL_SIGNING_KEY: ecs.Secret.fromSecretsManager(signingKey),
      },
    });
    // Least privilege (SEC-11): objects under photos/ and exports/ (report zips, ADR-014)
    // only, plus the key for SSE-KMS.
    for (const prefix of ['photos/*', 'exports/*']) {
      photos.grantPut(apiTask.taskRole, prefix);
      photos.grantRead(apiTask.taskRole, prefix);
    }
    // Bucket-policy guard rails: SSE-KMS with this key on every write, and only the API's role
    // may read or write photo bytes (phones act through its presigned URLs).
    hardenPrivateBucket(photos, { key, dataRoles: [apiTask.taskRole] });

    const service = new ecs.FargateService(this, 'Api', {
      serviceName: 'bagcheck-poc-api',
      cluster: hp.cluster,
      taskDefinition: apiTask,
      desiredCount: 1,
      securityGroups: [appSg],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
      circuitBreaker: { rollback: true },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: cdk.Duration.seconds(60),
    });

    const targetGroup = new elbv2.ApplicationTargetGroup(this, 'ApiTargets', {
      vpc: hp.vpc,
      port: API_PORT,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      healthCheck: {
        path: '/api/v1/health',
        healthyHttpCodes: '200',
        interval: cdk.Duration.seconds(15),
      },
      deregistrationDelay: cdk.Duration.seconds(10),
    });
    service.attachToApplicationTargetGroup(targetGroup);
    new elbv2.ApplicationListenerRule(this, 'ApiRule', {
      listener: hp.listener,
      priority: s.listenerRulePriority,
      // Only requests from the BagCheck API Gateway carry this header; Happy Path's own
      // traffic never matches, so its routing is unchanged.
      conditions: [elbv2.ListenerCondition.httpHeader(ORIGIN_HEADER, [originKeyValue])],
      action: elbv2.ListenerAction.forward([targetGroup]),
    });

    // ---- Off outside office hours ---------------------------------------------------------
    new OfficeHours(this, 'OfficeHours', {
      settings: s.officeHours,
      cluster: hp.cluster,
      service,
      db,
    });

    // ---- One-off setup task: DB bootstrap, migrations, synthetic seed --------------------
    const setupTask = new ecs.FargateTaskDefinition(this, 'SetupTask', {
      cpu: 512,
      memoryLimitMiB: 1024,
      runtimePlatform: platform,
    });
    setupTask.addContainer('setup', {
      image: props.apiImage,
      command: ['sh', '/app/infra/docker/setup.sh'],
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'setup', logGroup }),
      environment: {
        DB_HOST: dbHost,
        // Prisma's migration engine reads only the first certificate of a CA file, so the
        // entrypoint gives it just this root from the RDS bundle (verification stays strict).
        DB_SSL_CA_SUBJECT: `Amazon RDS ${this.region} Root CA RSA2048 G1`,
      },
      secrets: {
        DB_ADMIN_USER: ecs.Secret.fromSecretsManager(adminSecret, 'username'),
        DB_ADMIN_PASSWORD: ecs.Secret.fromSecretsManager(adminSecret, 'password'),
        DB_MIGRATOR_PASSWORD: ecs.Secret.fromSecretsManager(migratorPw),
        DB_API_PASSWORD: ecs.Secret.fromSecretsManager(apiPw),
        DB_READONLY_PASSWORD: ecs.Secret.fromSecretsManager(readonlyPw),
        SEED_LOCAL_PASSWORD: ecs.Secret.fromSecretsManager(seedPw),
      },
    });

    // ---- Outputs used by tools/poc-deploy.mjs --------------------------------------------
    const out = (oid: string, value: string) => new cdk.CfnOutput(this, oid, { value });
    out('Url', appOrigin);
    out('ClusterName', hp.cluster.clusterName);
    out('ServiceName', service.serviceName);
    out('SetupTaskDefinitionArn', setupTask.taskDefinitionArn);
    out('AppSecurityGroupId', appSg.securityGroupId);
    out(
      'PrivateSubnetIds',
      hp.vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }).subnetIds.join(','),
    );
    out('SeedPasswordSecretArn', seedPw.secretArn);
    out('LogGroupName', logGroup.logGroupName);
  }
}
