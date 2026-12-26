import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:4189/morrow-web/';
export default defineConfig({
  testDir: './test/web-e2e',
  outputDir: '.cache/workbench-demo-results',
  testMatch: ['**/world/*.spec.ts', '**/editions/editions.spec.ts', '**/workbench-static.spec.ts', '**/alpha-static.spec.ts', '**/trip-setup.spec.ts', '**/trip-import.spec.ts'],
  workers: 1,
  timeout: 30_000,
  use: { baseURL: url, channel: 'chrome', viewport: { width: 1360, height: 900 }, screenshot: 'only-on-failure' },
  webServer: { command: 'pnpm web:demo', url, reuseExistingServer: false },
});
