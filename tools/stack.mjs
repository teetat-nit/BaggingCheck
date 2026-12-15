#!/usr/bin/env node
// Build and run the whole local stack in Docker with one command (docker-compose.yml,
// profile "full"): PostgreSQL, AWS Emulator, DB + bucket setup, API, web.
//   pnpm stack:up     # build, start, wait until healthy  ->  http://localhost:5173
//   pnpm stack:down   # stop and remove containers (DB data kept; emulator state dropped)
//   pnpm stack:logs   # follow logs
// Behind a TLS-inspecting proxy (e.g. Zscaler), set EXTRA_CA_CERT_FILE to its root CA (PEM):
//   PowerShell: $env:EXTRA_CA_CERT_FILE="$HOME\certs\zscaler-root.pem"; pnpm stack:up
//   cmd:        set EXTRA_CA_CERT_FILE=%USERPROFILE%\certs\zscaler-root.pem && pnpm stack:up
//   bash:       EXTRA_CA_CERT_FILE=$HOME/certs/zscaler-root.pem pnpm stack:up
// Node, not bash, so it runs the same from cmd, PowerShell, Git Bash, macOS and Linux.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const certs = join(root, 'tools', 'aws-emulator', 'certs');
const compose = ['compose', '-f', join(root, 'docker-compose.yml'), '--profile', 'full'];

/** Runs `docker compose ...` with live output; returns its exit code. */
const docker = (...args) => {
  const r = spawnSync('docker', [...compose, ...args], { stdio: 'inherit' });
  if (r.error) {
    console.error(
      `Cannot run docker (${r.error.message}). Is Docker Desktop installed and running?`,
    );
    return 1;
  }
  return r.status ?? 1;
};

const up = () => {
  // Both images read extra root CAs from here (git-ignored). Trust is added, never removed.
  for (const f of readdirSync(certs)) if (f.endsWith('.pem')) rmSync(join(certs, f));
  const extra = process.env.EXTRA_CA_CERT_FILE;
  if (extra) {
    if (!existsSync(extra)) {
      console.error(`EXTRA_CA_CERT_FILE not found: ${extra}`);
      return 1;
    }
    copyFileSync(extra, join(certs, 'extra-ca.pem'));
  }
  if (docker('up', '--build', '--detach', '--wait', '--wait-timeout', '600') !== 0) {
    docker('logs', '--tail', '50', 'setup', 'api', 'web', 'emulator');
    if (!extra) {
      // Most common cause on office networks: the build's downloads fail TLS checks
      // ("unable to get local issuer certificate") behind a TLS-inspecting proxy.
      console.error(
        '\nIf the build failed with "unable to get local issuer certificate", you are behind a\n' +
          'TLS-inspecting proxy (e.g. Zscaler). Set EXTRA_CA_CERT_FILE to its root CA and retry:\n' +
          '  PowerShell: $env:EXTRA_CA_CERT_FILE="$HOME\\certs\\zscaler-root.pem"; pnpm stack:up\n' +
          '  bash:       EXTRA_CA_CERT_FILE=$HOME/certs/zscaler-root.pem pnpm stack:up',
      );
    }
    return 1;
  }
  console.log('BagCheck is up: http://localhost:5173  (API http://localhost:3000/api/v1/health)');
  console.log('Sign in as sb.operator / BagCheck-dev-2026 (local seed). Stop: pnpm stack:down');
  return 0;
};

const commands = { up, down: () => docker('down'), logs: () => docker('logs', '-f') };
const run = commands[process.argv[2] ?? ''];
if (!run) {
  console.error('usage: node tools/stack.mjs up|down|logs');
  process.exit(2);
}
process.exit(run());
