#!/usr/bin/env node
// BagCheck POC on AWS, on the Happy Path network, cluster and load balancer (ADR-013,
// docs/backlog/poc-aws-deploy-backlog.md). Uses the AWS CLI credentials of the current shell.
//   pnpm poc:deploy                 # build, deploy, DB setup, smoke test (asks before IAM changes)
//   pnpm poc:deploy -- --yes        # same, without CDK's approval prompt
//   pnpm poc:diff                   # read-only preview of what a deploy would change
//   pnpm poc:setup                  # re-run only the DB setup task
//   pnpm loadtest:seed -- --target poc   # load-test users + Lots (runs `seed-loadtest` here)
//   node tools/poc-deploy.mjs reset-db --yes   # wipe the POC DB, rebuild it with the demo seed
//   pnpm poc:start                  # start the database and API now (outside 08:00-17:00)
//   pnpm poc:stop                   # stop them now; the schedule starts them again on the next weekday
//   pnpm poc:status                 # read-only: is it running?
//   pnpm poc:destroy                # remove the BagCheck POC stack (Happy Path is untouched)
// Behind Zscaler: set EXTRA_CA_CERT_FILE first (see README), as for pnpm stack:up.
// Nothing account-specific is written to the repo: IDs are read from AWS on every run.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const REGION = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'ap-southeast-2';
const STACK = 'Bagcheck-Poc';
const HAPPY_PATH_STACK = 'happy-path-dev';
const TOOLKIT = 'CDKToolkit-bagcheck-poc';
const QUALIFIER = 'bcpoc';
const SIGNING_KEY_SECRET = 'bagcheck-poc/auth-signing-key';
const args = process.argv.slice(2);
// The AWS CLI prints task logs (with characters like ×) through Python, which on Windows
// otherwise uses the console code page and fails on them.
process.env.PYTHONIOENCODING ??= 'utf-8';
process.env.PYTHONUTF8 ??= '1';
const yes = args.includes('--yes');

const fail = (msg) => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};
const step = (msg) => console.log(`\n▶ ${msg}`);

/** Runs a command with live output (shell for pnpm/npx .cmd shims on Windows). */
const run = (cmd, cmdArgs, opts = {}) => {
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', shell: true, cwd: root, ...opts });
  if (r.status !== 0)
    fail(`${cmd} ${cmdArgs[0] ?? ''} failed (exit ${r.status ?? r.error?.message})`);
};

/** AWS CLI call returning parsed JSON (or null when allowed to fail). */
const aws = (cmdArgs, { allowFail = false } = {}) => {
  const r = spawnSync('aws', [...cmdArgs, '--region', REGION, '--output', 'json'], {
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    if (allowFail) return null;
    fail(`aws ${cmdArgs.slice(0, 2).join(' ')}: ${(r.stderr || r.error?.message || '').trim()}`);
  }
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
};

const identity = () => {
  const id = aws(['sts', 'get-caller-identity'], { allowFail: true });
  if (!id) fail('Not signed in to AWS. Run `aws login` first.');
  return id.Account;
};

/** Happy Path resources, read from its CloudFormation stack (never modified). */
const happyPath = () => {
  const res = aws(['cloudformation', 'describe-stack-resources', '--stack-name', HAPPY_PATH_STACK]);
  const pick = (type) => {
    const r = res.StackResources.find((x) => x.ResourceType === type);
    if (!r) fail(`${HAPPY_PATH_STACK} has no ${type}`);
    return r.PhysicalResourceId;
  };
  const lbArn = pick('AWS::ElasticLoadBalancingV2::LoadBalancer');
  const lb = aws(['elbv2', 'describe-load-balancers', '--load-balancer-arns', lbArn])
    .LoadBalancers[0];
  const listeners = aws(['elbv2', 'describe-listeners', '--load-balancer-arn', lbArn]).Listeners;
  const http = listeners.find((l) => l.Port === 80);
  if (!http) fail('Happy Path load balancer has no port 80 listener');
  return {
    'hp:vpcId': pick('AWS::EC2::VPC'),
    'hp:clusterName': pick('AWS::ECS::Cluster'),
    'hp:listenerArn': http.ListenerArn,
    'hp:albDnsName': lb.DNSName,
    'hp:albSecurityGroupId': lb.SecurityGroups[0],
  };
};

/** The ES256 sign-in key (ADR-009) lives only in Secrets Manager; created once. */
const ensureSigningKey = () => {
  if (
    aws(['secretsmanager', 'describe-secret', '--secret-id', SIGNING_KEY_SECRET], {
      allowFail: true,
    })
  )
    return;
  step('Creating the sign-in signing key secret (once)');
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const dir = mkdtempSync(join(tmpdir(), 'bagcheck-'));
  const file = join(dir, 'key.pem');
  try {
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    aws([
      'secretsmanager',
      'create-secret',
      '--name',
      SIGNING_KEY_SECRET,
      '--description',
      'BagCheck POC: ES256 key that signs local access tokens',
      '--secret-string',
      `file://${file}`,
      '--tags',
      'Key=app,Value=bagcheck',
      'Key=env,Value=poc',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const prepareCerts = () => {
  const certs = join(root, 'tools', 'aws-emulator', 'certs');
  for (const f of readdirSync(certs)) if (f.endsWith('.pem')) rmSync(join(certs, f));
  const extra = process.env.EXTRA_CA_CERT_FILE;
  if (!extra) return;
  if (!existsSync(extra)) fail(`EXTRA_CA_CERT_FILE not found: ${extra}`);
  copyFileSync(extra, join(certs, 'extra-ca.pem'));
};

const cdk = (cdkArgs) =>
  run('pnpm', ['--filter', '@bagcheck/infra', 'exec', 'cdk', ...cdkArgs], {
    env: { ...process.env, AWS_REGION: REGION, CDK_DEFAULT_REGION: REGION },
  });

const outputs = () => {
  const s = aws(['cloudformation', 'describe-stacks', '--stack-name', STACK]).Stacks[0];
  return Object.fromEntries((s.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
};

/**
 * Runs the one-off setup task and prints its log. `override` swaps the command (and adds env
 * vars) for other one-off jobs on the same image, such as the load-test seed.
 */
const runSetup = (o, override) => {
  step(override?.title ?? 'Running the DB setup task (bootstrap, migrations, synthetic seed)');
  const net = `awsvpcConfiguration={subnets=[${o.PrivateSubnetIds}],securityGroups=[${o.AppSecurityGroupId}],assignPublicIp=DISABLED}`;
  const overrides = override
    ? [
        '--overrides',
        JSON.stringify({
          containerOverrides: [
            {
              name: 'setup',
              command: override.command,
              environment: Object.entries(override.env).map(([name, value]) => ({ name, value })),
            },
          ],
        }),
      ]
    : [];
  const started = aws([
    'ecs',
    'run-task',
    '--cluster',
    o.ClusterName,
    '--task-definition',
    o.SetupTaskDefinitionArn,
    '--launch-type',
    'FARGATE',
    '--network-configuration',
    net,
    ...overrides,
  ]);
  const taskArn = started.tasks?.[0]?.taskArn;
  if (!taskArn) fail(`setup task did not start: ${JSON.stringify(started.failures)}`);
  console.log('  waiting for it to finish…');
  const w = spawnSync(
    'aws',
    [
      'ecs',
      'wait',
      'tasks-stopped',
      '--cluster',
      o.ClusterName,
      '--tasks',
      taskArn,
      '--region',
      REGION,
    ],
    { stdio: 'inherit' },
  );
  if (w.status !== 0) fail('waiting for the setup task failed');
  const task = aws(['ecs', 'describe-tasks', '--cluster', o.ClusterName, '--tasks', taskArn])
    .tasks[0];
  const exit = task.containers?.[0]?.exitCode;
  const id = taskArn.split('/').pop();
  spawnSync(
    'aws',
    [
      'logs',
      'get-log-events',
      '--log-group-name',
      o.LogGroupName,
      '--log-stream-name',
      `setup/setup/${id}`,
      '--region',
      REGION,
      '--query',
      'events[].message',
      '--output',
      'text',
    ],
    { stdio: 'inherit' },
  );
  if (exit !== 0) fail(`setup task failed (exit ${exit}, ${task.stoppedReason ?? ''})`);
};

// ---- Office hours (infra/lib/office-hours.ts does this on a schedule, in AWS) --------------
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

const dbId = () => {
  const r = aws(['cloudformation', 'describe-stack-resources', '--stack-name', STACK]);
  const db = r.StackResources.find((x) => x.ResourceType === 'AWS::RDS::DBInstance');
  if (!db?.PhysicalResourceId) fail(`${STACK} has no database`);
  return db.PhysicalResourceId;
};
const dbStatus = (id) =>
  aws(['rds', 'describe-db-instances', '--db-instance-identifier', id]).DBInstances[0]
    .DBInstanceStatus;
const scaleApi = (o, count) =>
  aws([
    'ecs',
    'update-service',
    '--cluster',
    o.ClusterName,
    '--service',
    o.ServiceName,
    '--desired-count',
    String(count),
  ]);

/** Starts the database if it is stopped, waits for it, then starts the API. */
const startAll = async () => {
  const id = dbId();
  step('Starting the database (about 5 to 10 minutes if it was stopped)');
  let last = '';
  for (let i = 0; ; i++) {
    const status = dbStatus(id);
    if (status !== last) console.log(`  database: ${status}`);
    last = status;
    if (status === 'available') break;
    if (i >= 120) fail('the database is not available after 30 minutes');
    if (status === 'stopped') aws(['rds', 'start-db-instance', '--db-instance-identifier', id]);
    await sleep(15_000);
  }
  step('Starting the API');
  scaleApi(outputs(), 1);
};

const smoke = async (url) => {
  step(`Smoke test ${url}`);
  for (const path of ['/api/v1/health', '/', '/lot/SB-2026-0001']) {
    let ok = false;
    for (let i = 0; i < 20 && !ok; i++) {
      const r = await fetch(url + path).catch(() => null);
      ok = r?.ok ?? false;
      if (!ok) await new Promise((res) => setTimeout(res, 6000));
    }
    console.log(`  ${ok ? '✓' : '✗'} ${path}`);
    if (!ok) fail(`smoke test failed on ${path}`);
  }
};

const deploy = async () => {
  const account = identity();
  console.log(`AWS account …${String(account).slice(-4)}, Region ${REGION}`);
  // cdk loads the app for every command (bootstrap too), so it always needs these values.
  const ctx = Object.entries(happyPath()).flatMap(([k, v]) => ['-c', `${k}=${v}`]);
  ensureSigningKey();

  if (!aws(['cloudformation', 'describe-stacks', '--stack-name', TOOLKIT], { allowFail: true })) {
    step(`CDK bootstrap (own qualifier "${QUALIFIER}"; Happy Path's bootstrap is not touched)`);
    cdk([
      'bootstrap',
      `aws://${account}/${REGION}`,
      '--qualifier',
      QUALIFIER,
      '--toolkit-stack-name',
      TOOLKIT,
      ...ctx,
    ]);
  }

  // The image builds the web app and API itself; only the optional office CA is copied in.
  prepareCerts();

  // A failed first create leaves an empty stack that CloudFormation cannot update: remove it.
  const prev = aws(['cloudformation', 'describe-stacks', '--stack-name', STACK], {
    allowFail: true,
  });
  if (prev?.Stacks?.[0]?.StackStatus === 'ROLLBACK_COMPLETE') {
    step(`Removing the empty ${STACK} left by a failed first deploy`);
    aws(['cloudformation', 'delete-stack', '--stack-name', STACK]);
    aws(['cloudformation', 'wait', 'stack-delete-complete', '--stack-name', STACK]);
  }

  // Outside office hours the database is stopped: an update and the setup task both need it.
  if (['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(prev?.Stacks?.[0]?.StackStatus))
    await startAll();

  step(`Deploying ${STACK} (the API image builds locally the first time: several minutes)`);
  cdk(['deploy', STACK, ...ctx, '--require-approval', yes ? 'never' : 'broadening']);

  const o = outputs();
  runSetup(o);
  await smoke(o.Url);
  console.log(`\n✓ BagCheck POC is up: ${o.Url}`);
  console.log('  Sign in as sb.operator. Password (synthetic seed users):');
  console.log(
    `  aws secretsmanager get-secret-value --secret-id ${o.SeedPasswordSecretArn} --query SecretString --output text --region ${REGION}`,
  );
};

const commands = {
  deploy,
  // Read-only preview of what a deploy would create or change.
  diff: () => {
    identity();
    const ctx = Object.entries(happyPath()).flatMap(([k, v]) => ['-c', `${k}=${v}`]);
    cdk(['diff', STACK, ...ctx, '--no-change-set']);
  },
  setup: () => {
    identity();
    runSetup(outputs());
  },
  // Load-test users and preloaded Lots (docs/load-testing.md). Sizes come from the
  // LOADTEST_* / LT_* env vars that tools/loadtest.mjs sets; needs an image with the script.
  'seed-loadtest': () => {
    identity();
    const env = Object.fromEntries(
      ['LOADTEST_AREAS', 'LT_OPERATORS', 'LT_SUPERVISORS', 'LT_QA', 'LOADTEST_LOTS_PER_AREA']
        .filter((k) => process.env[k] !== undefined)
        .map((k) => [k, process.env[k]]),
    );
    runSetup(outputs(), {
      title: `Running the load-test seed task (${JSON.stringify(env)})`,
      command: ['sh', '/app/infra/docker/seed-loadtest.sh'],
      env,
    });
  },
  // Wipes the POC database (synthetic data only) and rebuilds it: roles, migrations, demo seed.
  // The append-only triggers stay on: the whole database is dropped instead of deleting rows.
  // Photos already in S3 stay until their lifecycle rules remove them.
  'reset-db': async () => {
    identity();
    if (!yes) fail('reset-db deletes every Lot, user and audit row in the POC: add --yes');
    const o = outputs();
    step('Stopping the API so nothing writes during the reset');
    scaleApi(o, 0);
    const drop = [
      "const pg = require('pg');",
      '(async () => {',
      '  const c = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });',
      '  await c.connect();',
      "  await c.query('DROP DATABASE IF EXISTS bagcheck WITH (FORCE)');",
      '  await c.end();',
      "  console.log('dropped database bagcheck');",
      '})().catch((e) => { console.error(e.message); process.exit(1); });',
    ].join(' ');
    runSetup(o, {
      title: 'Dropping the POC database, then bootstrap, migrations and demo seed',
      command: [
        'sh',
        '-c',
        `cd /app/apps/api && node -e "${drop}" && sh /app/infra/docker/setup.sh`,
      ],
      env: {},
    });
    await startAll();
    await smoke(o.Url);
    console.log(`\n✓ POC database reset: ${o.Url} (demo seed users only)`);
  },
  start: async () => {
    identity();
    await startAll();
    const { Url } = outputs();
    await smoke(Url);
    console.log(`\n✓ BagCheck POC is up: ${Url} (the schedule stops it at the next 17:00)`);
  },
  stop: () => {
    identity();
    scaleApi(outputs(), 0);
    const id = dbId();
    const status = dbStatus(id);
    if (status === 'available') aws(['rds', 'stop-db-instance', '--db-instance-identifier', id]);
    else if (!['stopping', 'stopped'].includes(status))
      fail(`API stopped, but the database is "${status}" and cannot stop yet: try again later`);
    console.log(
      '✓ API and database are stopping (the schedule starts them on the next weekday at 08:00)',
    );
  },
  status: () => {
    identity();
    const o = outputs();
    const s = aws([
      'ecs',
      'describe-services',
      '--cluster',
      o.ClusterName,
      '--services',
      o.ServiceName,
    ]).services[0];
    console.log(`database: ${dbStatus(dbId())}`);
    console.log(`API:      ${s.runningCount} running, ${s.desiredCount} wanted`);
  },
  destroy: () => {
    identity();
    const ctx = Object.entries(happyPath()).flatMap(([k, v]) => ['-c', `${k}=${v}`]);
    cdk(['destroy', STACK, ...ctx, ...(yes ? ['--force'] : [])]);
    console.log(
      `Removed ${STACK}. Left on purpose: secret ${SIGNING_KEY_SECRET} and the ${TOOLKIT} bootstrap.`,
    );
  },
};
const cmd = commands[args.find((a) => !a.startsWith('-')) ?? ''];
if (!cmd) {
  console.error(
    'usage: node tools/poc-deploy.mjs deploy|diff|setup|seed-loadtest|reset-db|start|stop|status|destroy [--yes]',
  );
  process.exit(2);
}
await cmd();
