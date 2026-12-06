import { basename, dirname } from 'node:path';
import { defineConfig } from '@playwright/test';
import project from '../../../playwright.config.ts';

// run.ts scenario は検証済みの絶対パスを渡す。その1ファイルだけを実行する。
const spec = process.env.SWITCHLOG_VERIFY_SPEC;
const tests = spec
  ? { testDir: dirname(spec), testMatch: new RegExp('(^|/)' + RegExp.escape(basename(spec)) + '$') }
  : { testDir: '../../../test' };

export default defineConfig({
  ...project,
  ...tests,
  globalSetup: './health.ts',
  webServer: {
    cwd: '../../..',
    command: 'exec node test/local-worker.ts',
    // 自分が起動したプロセスがマイグレーションとlistenに成功した時だけ操作する。
    wait: { stdout: /^http:\/\/127\.0\.0\.1:4173$/m },
    stdout: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10000 },
  },
  use: {
    ...project.use,
    channel: process.env.SWITCHLOG_BROWSER_CHANNEL,
    screenshot: 'on',
    trace: 'on',
  },
});
