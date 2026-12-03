import swc from 'unplugin-swc';
import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// NestJS 12 is ESM-only, so the API uses Vitest instead of Jest (ADR-007). SWC emits the
// decorator metadata Nest DI needs, which Vite's default transform does not.
const swcPlugin = swc.vite({
  jsc: {
    parser: { syntax: 'typescript', decorators: true },
    transform: { legacyDecorator: true, decoratorMetadata: true },
    target: 'es2023',
  },
  module: { type: 'es6' },
});

// Resolve workspace packages (e.g. @bagcheck/contracts) to their TS source in tests, so tests
// never run against a stale dist build.
const shared = {
  plugins: [swcPlugin],
  // No "module" condition: it selects bundler-only builds (e.g. AWS SDK dist-es with
  // extensionless imports) that Node cannot load. The API runs on plain Node, so test like it.
  ssr: {
    resolve: {
      conditions: ['@bagcheck/source', ...defaultServerConditions.filter((c) => c !== 'module')],
    },
  },
};

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**', 'src/**/*.test.ts', 'src/main.ts'],
      // Spec section 11: >= 70% overall for the API (>= 80% on records/photos/auth from M2/M3).
      thresholds: { lines: 70 },
    },
    projects: [
      {
        ...shared,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        ...shared,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.int.test.ts'],
          environment: 'node',
          globalSetup: ['test/integration/global-setup.ts'],
          // One database for the run; files run one after another to keep state predictable.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
