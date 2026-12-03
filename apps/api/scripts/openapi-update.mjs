// Regenerates docs/openapi.json from the code (cross-platform: no shell env syntax).
import { spawnSync } from 'node:child_process';

const run = (args) =>
  spawnSync('pnpm', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, UPDATE_OPENAPI: '1' },
  });

const gen = run(['exec', 'prisma', 'generate']);
if (gen.status !== 0) process.exit(gen.status ?? 1);
const r = run(['exec', 'vitest', 'run', '--project', 'unit', 'src/openapi.test.ts']);
process.exit(r.status ?? 1);
