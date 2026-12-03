import * as cdk from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';

/** Per-stage values from cdk.json context (`bagcheck:poc`). */
export interface PocSettings {
  happyPathStack: string;
  listenerRulePriority: number;
  dbSubnetCidrs: [string, string];
  auroraEngineVersion: string;
  auroraMaxAcu: number;
  auroraAutoPauseMinutes: number;
  apiCpu: number;
  apiMemoryMiB: number;
  photoExpiryDays: number;
  logRetentionDays: number;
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
  /** Built web app (apps/web/dist). Omitted in tests. */
  webSource?: s3deploy.ISource;
  /** Secrets Manager name of the ES256 sign-in key, created by tools/poc-deploy.mjs. */
  signingKeySecretName: string;
}

const API_PORT = 3000;
/** CloudFront adds this header; the load balancer forwards only matching requests to BagCheck. */
export const ORIGIN_HEADER = 'X-BagCheck-Origin';

/**
 * BagCheck POC (docs/backlog/poc-aws-deploy-backlog.md, ADR-013): the API as a Fargate service
 * on the Happy Path cluster, network and load balancer; Aurora Serverless v2; S3 photos; the
 * web app on CloudFront (HTTPS, which the phone camera needs). Everything is removable.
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
    // Routing key between CloudFront and the load balancer (not an authentication control).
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
      description: 'BagCheck POC Aurora',
      allowAllOutbound: false,
    });
    dbSg.addIngressRule(appSg, ec2.Port.tcp(5432), 'BagCheck tasks to Aurora');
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

    // ---- Aurora PostgreSQL Serverless v2 (pauses when idle) -----------------------------
    const majorVersion = s.auroraEngineVersion.split('.')[0] ?? s.auroraEngineVersion;
    const db = new rds.DatabaseCluster(this, 'Db', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.of(s.auroraEngineVersion, majorVersion),
      }),
      credentials: rds.Credentials.fromGeneratedSecret('bagcheck_admin', {
        secretName: 'bagcheck-poc/db-admin',
        encryptionKey: key,
        excludeCharacters: '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~ ',
      }),
      writer: rds.ClusterInstance.serverlessV2('Writer', { publiclyAccessible: false }),
      serverlessV2MinCapacity: 0,
      serverlessV2MaxCapacity: s.auroraMaxAcu,
      serverlessV2AutoPauseDuration: cdk.Duration.minutes(s.auroraAutoPauseMinutes),
      vpc: hp.vpc,
      vpcSubnets: { subnets: dbSubnets },
      securityGroups: [dbSg],
      storageEncryptionKey: key,
      backup: { retention: cdk.Duration.days(1) },
      deletionProtection: false,
      removalPolicy: destroy,
    });
    const adminSecret = db.secret;
    if (!adminSecret) throw new Error('Aurora admin secret missing');

    // ---- Photo bucket (SEC-04) -----------------------------------------------------------
    // A fixed name (account + Region, resolved at deploy) so the CSP can name the bucket host
    // without depending on the bucket, whose CORS rule depends on the CloudFront address.
    const photoBucketName = `bagcheck-poc-photos-${this.account}-${this.region}`;
    const photos = new s3.Bucket(this, 'Photos', {
      bucketName: photoBucketName,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: key,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [
        {
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
          expiration: cdk.Duration.days(s.photoExpiryDays),
          noncurrentVersionExpiration: cdk.Duration.days(1),
        },
      ],
      removalPolicy: destroy,
      autoDeleteObjects: true,
    });

    // ---- Web app: private bucket behind CloudFront (OAC) --------------------------------
    const web = new s3.Bucket(this, 'Web', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: destroy,
      autoDeleteObjects: true,
    });

    const photoOrigin = `https://${photoBucketName}.s3.${this.region}.amazonaws.com`;
    const csp = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      `img-src 'self' data: blob: ${photoOrigin}`,
      `connect-src 'self' ${photoOrigin}`,
      "worker-src 'self' blob:",
      "media-src 'self' blob:",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ');
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: 'BagCheck POC security headers (SEC-09)',
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: csp, override: true },
        strictTransportSecurity: {
          accessControlMaxAge: cdk.Duration.days(365),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
      },
      customHeadersBehavior: {
        customHeaders: [
          {
            header: 'Permissions-Policy',
            value: 'camera=(self), microphone=(), geolocation=()',
            override: true,
          },
        ],
      },
    });
    // SPA routing without error-page rewrites (those would turn API 404s into index.html).
    const spaRewrite = new cloudfront.Function(this, 'SpaRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        "function handler(event) { var r = event.request; if (r.uri.indexOf('.') === -1) { r.uri = '/index.html'; } return r; }",
      ),
    });
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'BagCheck POC',
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200, // includes Asia-Pacific edges
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(web),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        functionAssociations: [
          { function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        // Same origin as the web app: no CORS for the API, first-party refresh cookie.
        '/api/*': {
          // POC exception (ADR-013): the load balancer has no TLS listener (no domain/cert),
          // so CloudFront reaches it over HTTP. Viewers always use HTTPS.
          origin: new origins.HttpOrigin(hp.albDnsName, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
            customHeaders: { [ORIGIN_HEADER]: originKeyValue },
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: headers,
        },
      },
    });
    const appOrigin = `https://${distribution.distributionDomainName}`;

    // Browser uploads go straight to S3 on presigned URLs (SEC-05), from the app origin only.
    photos.addCorsRule({
      allowedOrigins: [appOrigin],
      allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
      allowedHeaders: ['*'],
      exposedHeaders: ['ETag'],
      maxAge: 3000,
    });

    if (props.webSource) {
      // Hashed files: cache for a year. Everything else (index.html, service worker): no-cache.
      new s3deploy.BucketDeployment(this, 'WebAssets', {
        sources: [props.webSource],
        destinationBucket: web,
        exclude: ['*'],
        include: ['assets/*'],
        cacheControl: [s3deploy.CacheControl.fromString('public, max-age=31536000, immutable')],
        prune: false,
      });
      new s3deploy.BucketDeployment(this, 'WebShell', {
        sources: [props.webSource],
        destinationBucket: web,
        exclude: ['assets/*'],
        cacheControl: [s3deploy.CacheControl.fromString('no-cache')],
        prune: false,
        distribution,
        distributionPaths: ['/*'],
      });
    }

    // ---- API on Fargate (Happy Path cluster) ---------------------------------------------
    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: s.logRetentionDays as logs.RetentionDays,
      removalPolicy: destroy,
    });
    const platform = {
      cpuArchitecture: ecs.CpuArchitecture.X86_64,
      operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
    };
    const dbHost = db.clusterEndpoint.hostname;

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
      },
      secrets: {
        DB_API_PASSWORD: ecs.Secret.fromSecretsManager(apiPw),
        AUTH_LOCAL_SIGNING_KEY: ecs.Secret.fromSecretsManager(signingKey),
      },
    });
    // Least privilege (SEC-11): objects under photos/ only, plus the key for SSE-KMS.
    photos.grantPut(apiTask.taskRole, 'photos/*');
    photos.grantRead(apiTask.taskRole, 'photos/*');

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
      conditions: [
        elbv2.ListenerCondition.httpHeader(ORIGIN_HEADER, [originKeyValue]),
        elbv2.ListenerCondition.pathPatterns(['/api/*']),
      ],
      action: elbv2.ListenerAction.forward([targetGroup]),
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
      environment: { DB_HOST: dbHost },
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
    out('DistributionId', distribution.distributionId);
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
