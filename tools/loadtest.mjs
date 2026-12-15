#!/usr/bin/env node
// BagCheck load test runner (docs/load-testing.md). k6 runs from its Docker image, so nothing
// needs installing besides Docker.
//
//   pnpm loadtest:seed [-- --workload rollout] [--lots N] [--target local|poc]
//   pnpm loadtest <smoke|load|stress|spike|soak|breakpoint> [-- options]
//
// Options:
//   --workload poc|pilot|rollout|factory|future   level from loadtest/workloads.json (rollout)
//   --target local|poc|<https URL>                 local = the `pnpm stack:up` stack (default)
//   --scale N        multiply volumes and users (growth beyond the defined levels)
//   --duration D     hold time (load 10m, spike 5m, soak 2h, breakpoint ramp 20m)
//   --yes            required for any target that is not local (it costs AWS money)
//   -- <k6 args>     anything after a second `--` goes to `k6 run` as is
// Every k6 env var in docs/load-testing.md (PEAK_USERS, LOTS_PER_DAY, …) passes through.
// Behind Zscaler set EXTRA_CA_CERT_FILE as for pnpm stack:up. Never point this at Prod.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Pinned k6 image; bump it on purpose (Dependabot does not watch this file). */
const K6_IMAGE = process.env.K6_IMAGE ?? 'grafana/k6:2.4.0';
const REGION = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'ap-southeast-2';
const POC_STACK = 'Bagcheck-Poc';
const TESTS = ['smoke', 'load', 'stress', 'spike', 'soak', 'breakpoint'];
const PASS_THROUGH = [
  'SCALE',
  'DURATION',
  'STEP_DURATION',
  'MAX_MULTIPLIER',
  'THINK_SCALE',
  'PHOTO_KB',
  'PHOTOS_PER_SAVE',
  'UPDATE_RATIO',
  'CONFLICT_RATIO',
  'AREAS',
  'LOTS_PER_DAY',
  'ACTIVE_HOURS',
  'PEAK_FACTOR',
  'PEAK_USERS',
  'READS_PER_SAVE',
  'EXPORTS_PER_SAVE',
  'EXTERNAL_VIEWS_PER_DAY',
  'PRELOAD_LOTS_PER_AREA',
  'LT_OPERATORS',
  'LT_SUPERVISORS',
  'LT_QA',
  'RUN_ID',
  'LOADTEST_PASSWORD',
];

const fail = (msg) => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};

// ---- arguments ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const split = argv.indexOf('--', argv.indexOf('--') + 1);
const own = (split === -1 ? argv : argv.slice(0, split)).filter((a) => a !== '--');
const k6Extra = split === -1 ? [] : argv.slice(split + 1);
const flag = (name) => {
  const i = own.indexOf(`--${name}`);
  return i === -1 ? undefined : own[i + 1];
};
const VALUE_FLAGS = ['--workload', '--target', '--scale', '--duration', '--lots'];
const positional = own.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(own[i - 1]));
const [command, testArg] = positional;
const yes = own.includes('--yes');

const workloads = JSON.parse(readFileSync(join(root, 'loadtest', 'workloads.json'), 'utf8'));
const workloadName = flag('workload') ?? process.env.WORKLOAD ?? 'rollout';
const workload = workloads[workloadName];
if (!workload || workloadName.startsWith('$')) fail(`unknown workload "${workloadName}"`);
const target = flag('target') ?? 'local';
const scale = Number(flag('scale') ?? process.env.SCALE ?? 1);
if (!(scale > 0)) fail('--scale must be a positive number');

const docker = (args, opts = {}) =>
  spawnSync('docker', args, { stdio: 'inherit', cwd: root, ...opts });

const dockerOut = (args) => {
  const r = spawnSync('docker', args, { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
};

const requireDocker = () => {
  if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0)
    fail('Docker is not running: start Docker Desktop first');
};

const pocUrl = () => {
  const r = spawnSync(
    'aws',
    ['cloudformation', 'describe-stacks', '--stack-name', POC_STACK, '--region', REGION],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) fail(`cannot read ${POC_STACK} outputs: ${r.stderr.trim()}`);
  const outputs = JSON.parse(r.stdout).Stacks[0].Outputs ?? [];
  const url = outputs.find((o) => o.OutputKey === 'Url')?.OutputValue;
  if (!url) fail(`${POC_STACK} has no Url output`);
  return url;
};

const guardRemote = (url) => {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    fail(`not a URL: ${url}`);
  }
  if (/prod/i.test(host))
    fail('refusing a Prod-looking host: load tests run on local, POC, Dev or Test only');
  if (!yes) fail(`${url} is not local: add --yes to confirm (load on AWS costs money)`);
  if (!process.env.LOADTEST_PASSWORD)
    fail(
      'set LOADTEST_PASSWORD to the seed password of that environment (POC: secret bagcheck-poc/seed-login)',
    );
};

/** Sizes for the seed, from the workload (scaled), so users always cover the k6 VUs. */
const seedEnv = () => {
  const lots = flag('lots') ?? process.env.LOADTEST_LOTS_PER_AREA ?? workload.preloadLotsPerArea;
  return {
    LOADTEST_AREAS: String(process.env.AREAS ?? workload.areas),
    LT_OPERATORS: String(process.env.LT_OPERATORS ?? Math.ceil(workload.users.operators * scale)),
    LT_SUPERVISORS: String(
      process.env.LT_SUPERVISORS ?? Math.ceil(workload.users.supervisors * scale),
    ),
    LT_QA: String(process.env.LT_QA ?? Math.ceil(workload.users.qa * scale)),
    LOADTEST_LOTS_PER_AREA: String(lots),
  };
};

// ---- seed --------------------------------------------------------------------------------
const seed = () => {
  const env = seedEnv();
  const total = Number(env.LOADTEST_LOTS_PER_AREA) * Number(env.LOADTEST_AREAS);
  console.log(`Load-test seed for "${workloadName}" on ${target}:`, env);
  if (total > 200_000)
    console.log(
      `  ${total.toLocaleString()} preloaded Lots: this takes a while (use --lots N for fewer).`,
    );

  if (target === 'local') {
    const r = spawnSync('pnpm', ['--filter', '@bagcheck/api', 'db:seed:loadtest'], {
      stdio: 'inherit',
      cwd: root,
      shell: true,
      env: {
        ...process.env,
        ...env,
        // The local stack's migrator (docker-compose.yml, apps/api/.env.example). Set
        // MIGRATOR_DATABASE_URL yourself to seed another local database.
        MIGRATOR_DATABASE_URL:
          process.env.MIGRATOR_DATABASE_URL ??
          'postgresql://bagcheck_migrator:local_migrator_pw@127.0.0.1:5432/bagcheck',
      },
    });
    process.exit(r.status ?? 1);
  }
  if (target === 'poc') {
    if (!yes) fail('seeding the POC runs an ECS task: add --yes to confirm');
    const r = spawnSync('node', [join(root, 'tools', 'poc-deploy.mjs'), 'seed-loadtest'], {
      stdio: 'inherit',
      env: { ...process.env, ...env },
    });
    process.exit(r.status ?? 1);
  }
  fail('seed supports --target local or poc; for Dev/Test use the pipeline job (M6/BC-35)');
};

// ---- run ---------------------------------------------------------------------------------
const runK6 = () => {
  const test = testArg ?? 'smoke';
  if (!TESTS.includes(test)) fail(`test must be one of: ${TESTS.join(', ')}`);
  requireDocker();

  const results = join(root, 'loadtest', 'results');
  mkdirSync(results, { recursive: true });
  const env = {
    TEST: test,
    WORKLOAD: workloadName,
    RESULTS_DIR: '/results',
    ...(flag('duration') ? { DURATION: flag('duration') } : {}),
    ...(flag('scale') ? { SCALE: flag('scale') } : {}),
  };
  const vols = ['-v', `${join(root, 'loadtest')}:/scripts:ro`, '-v', `${results}:/results`];
  const cas = [];
  let net = [];

  if (target === 'local') {
    // Join the emulator's network namespace like the API does: the API is 127.0.0.1:3000 and
    // presigned S3 URLs (https://127.0.0.1:9297) verify against the emulator's own CA.
    const emulator = dockerOut(['compose', 'ps', '-q', 'emulator']);
    if (!emulator) fail('the local stack is not running: pnpm stack:up first');
    const project = dockerOut([
      'inspect',
      '-f',
      '{{index .Config.Labels "com.docker.compose.project"}}',
      emulator,
    ]);
    // The emulator's files are private to uid 1000 (the user the API runs as): read them as it.
    net = ['--network', `container:${emulator}`, '--user', '1000:1000'];
    vols.push('-v', `${project}_emulator-home:/emu:ro`);
    cas.push('/emu/emulator/9297/ca.pem');
    env.BASE_URL = 'http://127.0.0.1:3000';
  } else {
    const url = target === 'poc' ? pocUrl() : target;
    guardRemote(url);
    env.BASE_URL = url;
  }

  const extra = process.env.EXTRA_CA_CERT_FILE;
  if (extra) {
    if (!existsSync(extra)) fail(`EXTRA_CA_CERT_FILE not found: ${extra}`);
    vols.push('-v', `${resolve(extra)}:/extra-ca.pem:ro`);
    cas.push('/extra-ca.pem');
  }

  for (const k of PASS_THROUGH)
    if (process.env[k] !== undefined && !(k in env)) env[k] = process.env[k];
  // Values go through the environment (`-e NAME`), so the password never shows in a process list.
  const envArgs = Object.keys(env).flatMap((k) => ['-e', k]);
  // k6 trusts the system CAs plus the extra ones (Go reads SSL_CERT_FILE on Linux).
  const script = `cat /etc/ssl/certs/ca-certificates.crt ${cas.join(' ')} > /tmp/ca.pem && SSL_CERT_FILE=/tmp/ca.pem exec k6 "$@"`;

  // Log only scheme + host: a URL from the command line could carry user:password@.
  const shownTarget = new URL(String(env.BASE_URL)).origin;
  console.log(`k6 ${test} / ${workloadName} (scale ${scale}) → ${shownTarget}`);
  const r = docker(
    [
      'run',
      '--rm',
      '-i',
      ...net,
      ...vols,
      ...envArgs,
      '--entrypoint',
      'sh',
      K6_IMAGE,
      '-c',
      script,
      'k6',
      'run',
      // k6 reads __ENV from the container environment only with this flag.
      '--include-system-env-vars',
      ...k6Extra,
      '/scripts/bagcheck.js',
    ],
    { env: { ...process.env, ...env } },
  );
  console.log(`Reports: ${results}`);
  process.exit(r.status ?? 1);
};

if (command === 'seed') seed();
else if (command === 'run') runK6();
else fail('usage: node tools/loadtest.mjs seed|run [test] [--workload W] [--target T] [--yes]');
