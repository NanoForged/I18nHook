import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/ui', timeout: 30_000,
  use: { baseURL: 'http://127.0.0.1:1420', channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome', headless: true, viewport: { width: 1480, height: 940 } },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js apps/workbench',
    url: 'http://127.0.0.1:1420', reuseExistingServer: !process.env.CI, timeout: 30_000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
});
