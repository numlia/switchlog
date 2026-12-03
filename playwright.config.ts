import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  testMatch: '**/*.spec.ts',
  use: { baseURL: 'http://127.0.0.1:4173', timezoneId: 'America/Los_Angeles' },
  webServer: { command: 'node test/local-worker.ts', url: 'http://127.0.0.1:4173', reuseExistingServer: false },
});
