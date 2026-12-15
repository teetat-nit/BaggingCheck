import {
  baseConfig,
  nestConfig,
  nodeScriptConfig,
  reactConfig,
  testConfig,
} from '@bagcheck/config/eslint';

export default [
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/dev-dist/**',
      'apps/api/src/generated/**',
      'skills/**',
      'infra/**',
      'e2e/**',
    ],
  },
  ...baseConfig,
  ...reactConfig(['apps/web/**/*.{ts,tsx}']),
  ...nestConfig(['apps/api/**/*.ts']),
  ...testConfig(['**/*.test.{ts,tsx}', 'apps/api/test/**/*.ts']),
  ...nodeScriptConfig(['**/*.mjs', '**/*.js']),
  {
    // CLI scripts print progress to stdout; app code must use the structured logger.
    files: [
      'apps/api/prisma/seed.ts',
      'apps/api/prisma/seed-loadtest.ts',
      'apps/api/scripts/**',
      'apps/web/scripts/**',
      'tools/**',
      'loadtest/**',
    ],
    rules: { 'no-console': 'off' },
  },
  {
    // k6 scripts (docs/load-testing.md) run in k6's JavaScript runtime, not in Node.
    files: ['loadtest/**/*.js'],
    languageOptions: {
      globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly', open: 'readonly' },
    },
  },
];
