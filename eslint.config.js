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
    files: ['apps/api/prisma/seed.ts', 'apps/api/scripts/**', 'apps/web/scripts/**', 'tools/**'],
    rules: { 'no-console': 'off' },
  },
];
