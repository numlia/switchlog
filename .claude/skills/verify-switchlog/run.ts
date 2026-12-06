#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempDisposableSync, mkdtempSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';

const scenarios = new Map([
  ['timer', 'timer-and-picker TC-002'],
  ['history', 'history-dialog TC-003'],
  ['theme', 'theme-dialog TC-008'],
]);
const scenarioCommand = 'scenario';
const scenarioRoot = '.tmp/verify-scenarios';
const specSuffix = '.spec.ts';
const usage = '使い方: run.ts {timer|history|theme} または run.ts scenario ' + scenarioRoot + '/名前' + specSuffix;

/** 実体が scenarioRoot の下にある spec だけを受け付け、その絶対パスを返す。 */
function scenarioSpec(path: string | undefined): string {
  if (!path?.endsWith(specSuffix)) throw new Error(usage);
  const spec = realpathSync(path);
  const inside = relative(realpathSync(scenarioRoot), spec);
  if (!spec.endsWith(specSuffix) || inside.startsWith('..') || isAbsolute(inside)) {
    throw new Error(scenarioRoot + ' の下にある' + specSuffix + 'を指定してください: ' + path);
  }
  return spec;
}

const feature = process.argv[2];
const spec = feature === scenarioCommand ? scenarioSpec(process.argv[3]) : undefined;
const title = scenarios.get(feature);
if (!spec && !title) throw new Error(usage);
const filter = title ? ['--grep', title] : [];
const evidenceName = spec ? scenarioCommand + '-' + basename(spec, specSuffix) : feature;
// 呼び出し元のシェルに残った値で、既存シナリオの実行対象が差し替わらないようにする。
const { SWITCHLOG_VERIFY_SPEC: _inherited, ...inheritedEnv } = process.env;
const specEnv = spec ? { SWITCHLOG_VERIFY_SPEC: spec } : {};

const evidenceRoot = '.tmp/verify-switchlog';
mkdirSync(evidenceRoot, { recursive: true });
const evidence = mkdtempSync(join(evidenceRoot, evidenceName + '-'));
console.log('証跡:', evidence);
const scratch = mkdtempDisposableSync(join(tmpdir(), 'switchlog-verify-'));
try {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  const child = spawn(process.execPath, [
    cli, 'test', '--config', join(import.meta.dirname, 'playwright.config.ts'),
    ...filter, '--workers=1', '--output', evidence, '--reporter=list',
  ], { stdio: 'inherit', env: { ...inheritedEnv, ...specEnv, TMPDIR: scratch.path } });
  const stop = () => child.kill('SIGINT');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;
} finally {
  scratch.remove();
}
