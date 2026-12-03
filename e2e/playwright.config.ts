import { defineConfig, devices } from '@playwright/test';

/**
 * Spec section 13 E2E: mobile viewport + fake camera stream, against the real stack
 * (API + PostgreSQL + AWS Emulator, web through the Vite dev server and its S3 proxy).
 *
 * Locally: docker compose up -d, pnpm db:setup, pnpm emulator:up,
 *   source ~/.aws/emulator/9297.env && pnpm s3:setup && pnpm test:e2e
 * A running `pnpm dev` is reused. Later (M6) E2E_BASE_URL points it at the Dev environment.
 */
const external = !!process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    locale: 'th-TH',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'android-chrome',
      use: {
        ...devices['Pixel 7'],
        permissions: ['camera'],
        launchOptions: {
          // Chromium's built-in fake camera (moving test pattern) and auto-accepted prompt.
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
  ],
  webServer: external
    ? undefined
    : [
        {
          command: 'pnpm --filter @bagcheck/api exec nest start -p tsconfig.build.json',
          cwd: '..',
          url: 'http://localhost:3000/api/v1/health',
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
        },
        {
          command: 'pnpm --filter @bagcheck/web exec vite',
          cwd: '..',
          url: 'http://localhost:5173',
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
        },
      ],
});
