import type { Miniflare } from 'miniflare';
import type { Command } from '../time-tracking/usecases/log.ts';
import { responseAccount, responseView } from '../test/api-helpers.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, cp, glob, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { browserBuild } from './assets.ts';
import { applyMigrations, migrationEntries, startRuntime } from '../test/local-worker.ts';

const run = promisify(execFile);
const webModules = ['app', 'editor', 'session', 'start'];
const domainModules = ['content', 'day', 'history', 'tracking'];
const modulePaths = [...webModules, ...domainModules.map(name => 'domain/' + name)].map(name => name + '.mjs');
const staticAssets = ['index.html', 'manifest.webmanifest', 'style.css', '_headers', 'apple-touch-icon.png',
  'icons/switchlog.svg', 'icons/switchlog-192.png', 'icons/switchlog-512.png'];
const project = process.cwd();
const initialMigrationIndex = 0;
const origin = 'https://package.example.test';
const owner = 'package@example.test';
const auth = { 'oai-authenticated-user-id': 'package-viewer' };
const get = (runtime: Miniflare) => runtime.dispatchFetch(origin + '/api/state', { headers: auth });
const send = (runtime: Miniflare, account: string, command: Command | Pick<Command, 'opId'>,
  path = '/api/operations') => runtime.dispatchFetch(origin + path, {
  method: 'POST', headers: { ...auth, Origin: origin, 'Content-Type': 'application/json', 'X-Switchlog-Account': account },
  body: JSON.stringify(command),
});

async function officialPackageHelper(plugins: string) {
  const found = await Array.fromAsync(glob('openai-curated-remote/sites/*/scripts/package-site.mjs', { cwd: plugins }));
  const newest = found.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  if (!newest) throw new Error('Sitesプラグインのpackage-site.mjsをSITES_PACKAGE_HELPERで指定してください。');
  return join(plugins, newest);
}

async function filesUnder(path: string) {
  const entries = await readdir(path, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(path.length + 1)).sort();
}

async function verify(dist: string) {
  const manifest = JSON.parse(await readFile(join(dist, '.openai/hosting.json'), 'utf8'));
  assert.equal(manifest.d1, 'DB');
  assert.equal(manifest.r2, null);
  assert.ok(!('static' in manifest));
  await access(join(dist, 'server/index.js'));
  const client = join(dist, 'client');
  const html = await readFile(join(client, 'index.html'), 'utf8');
  const references = [...html.matchAll(/<(script|link)\b[^>]*\b(?:src|href)=["']([^"']+)["']/gu)];
  assert.ok(references.some(([, tag]) => tag === 'script'));
  assert.ok(references.some(([, tag]) => tag === 'link'));
  for (const [, tag, reference] of references) {
    const asset = join(client, new URL(reference, origin).pathname);
    await access(asset);
    if (tag === 'script') await build({ entryPoints: [asset], bundle: true, write: false, platform: 'browser', format: 'esm' });
  }
  /** @see ../docs/testing/perspectives/scripts/assets-test.md */
  // Case: TC-002
  const compiled = await build({ ...browserBuild, write: false, metafile: true });
  const inputs = [...webModules.map(name => `web/${name}.ts`),
    ...domainModules.map(name => `time-tracking/domain/${name}.ts`)];
  assert.deepEqual(Object.keys(compiled.metafile.inputs).sort(), inputs.sort());
  const outputs = compiled.outputFiles.map(file => relative(resolve(browserBuild.outdir), file.path));
  for (const path of modulePaths) assert.ok(outputs.includes(path), path);
  assert.ok(outputs.every(path => modulePaths.includes(path) || /^chunks\/[\w-]+\.mjs$/u.test(path)));
  assert.deepEqual(await filesUnder(client), [...staticAssets, ...outputs].sort(), 'クライアント配布ファイル一覧');
  for (const asset of staticAssets) assert.deepEqual(await readFile(join(client, asset)), await readFile(join('web', asset)));
  for (const [index, file] of compiled.outputFiles.entries()) {
    assert.deepEqual(await readFile(join(client, outputs[index])), Buffer.from(file.contents));
  }
  const migrations = join(dist, '.openai/drizzle');
  const entries = await migrationEntries('drizzle');
  const files = entries.flatMap(({ tag }) => [tag + '.sql', 'meta/' + tag.split('_')[0] + '_snapshot.json']);
  for (const file of ['meta/_journal.json', ...files]) {
    assert.deepEqual(await readFile(join(migrations, file)), await readFile(join('drizzle', file)));
  }
  return migrations;
}

/** @see ../docs/testing/perspectives/scripts/check-package-test.md */
// Case: TC-001
async function verifyUpgrade(dist: string, migrations: string) {
  const account = createHash('sha256').update('switchlog:site-user:package-viewer').digest('hex');
  const bindings = { SWITCHLOG_VERIFIED_TRANSFER: JSON.stringify({ account, legacyOwner: owner }) };
  const { db, runtime, close } = await startRuntime(dist, migrations, initialMigrationIndex, bindings);
  try {
    const content = '#設計 旧版の作業';
    const presets = ['定例'];
    const start = Date.parse('2026-05-15T10:00:00+09:00');
    const boundary = Date.parse('2026-05-15T10:05:00+09:00');
    const resume = { content, elapsed: boundary - start };
    const commands: Command[] = [
      { opId: 'legacy-presets', baseVersion: 0, action: { kind: 'presets', lines: presets } },
      { opId: 'legacy-task', baseVersion: 1, action: { kind: 'start', content } },
      { opId: 'legacy-interrupt', baseVersion: 2, action: { kind: 'interrupt' } },
    ];
    const rows = [
      { id: 'legacy-task', kind: 'task', content, start, end: boundary },
      { id: 'legacy-interrupt', kind: 'interrupt', content: '', start: boundary, end: null },
    ];
    await db.batch([
      db.prepare(`INSERT INTO tracking_state (owner, version, presets, recent, resume, carry, last_boundary)
        VALUES (?, ?, ?, ?, ?, 0, ?)`).bind(owner, commands.length, JSON.stringify(presets), JSON.stringify([content]),
        JSON.stringify(resume), boundary),
      ...rows.map(row => db.prepare('INSERT INTO intervals (owner, id, kind, content, start, end) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(owner, row.id, row.kind, row.content, row.start, row.end)),
      ...commands.map(command => db.prepare(`INSERT INTO operations (owner, op_id, outcome, base_version, command)
        VALUES (?, ?, 'applied', ?, ?)`).bind(owner, command.opId, command.baseVersion, JSON.stringify(command))),
    ]);
    await applyMigrations(db, migrations, initialMigrationIndex);
    const restored = await get(runtime);
    assert.equal(restored.status, 200);
    const expected = { version: commands.length, rows, presets, recent: [content], hiddenTags: [], resume, carry: 0,
      lastBoundary: boundary };
    assert.deepEqual(responseView(await restored.json()).state, expected);
    for (const command of commands) {
      const replay = await send(runtime, responseAccount(restored), command);
      assert.equal(replay.status, 200);
      assert.deepEqual(responseView(await replay.json()).state, expected);
    }
  } finally { await close(); }
}

const scratch = await mkdtemp(join(tmpdir(), 'switchlog-package-'));
try {
  const fixture = join(scratch, 'other-marketplace/sites/99/scripts');
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, 'package-site.mjs'), '');
  await assert.rejects(officialPackageHelper(scratch), /SITES_PACKAGE_HELPER/u);
  const plugins = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'plugins/cache');
  const helper = process.env.SITES_PACKAGE_HELPER ? resolve(process.env.SITES_PACKAGE_HELPER) : await officialPackageHelper(plugins);
  const archive = join(scratch, 'site.tar.gz');
  await run(process.execPath, [helper, project, archive]);
  await run('tar', ['-xzf', archive, '-C', scratch]);
  const dist = join(scratch, 'dist');
  const migrations = await verify(dist);
  const { runtime, close } = await startRuntime(dist, migrations);
  try {
    const before = await get(runtime);
    const initial = responseView(await before.json()).state;
    assert.equal(initial.version, 0);
    assert.deepEqual(initial.hiddenTags, []);
    /** @see ../docs/testing/perspectives/scripts/check-package-test.md */
    // Case: TC-004
    const account = responseAccount(before);
    const command = { opId: 'pack', baseVersion: 0, action: { kind: 'start', content: '梱包テスト' } } satisfies Command;
    const saved = await send(runtime, account, command);
    assert.equal(saved.status, 200);
    const confirmed = responseView(await saved.json()).state;
    const replay = await send(runtime, account, command);
    assert.equal(replay.status, 200);
    assert.deepEqual(responseView(await replay.json()).state, confirmed);
    const resolved = await send(runtime, account, { opId: command.opId }, '/api/operations/resolve');
    assert.equal(resolved.status, 200);
    assert.deepEqual(await resolved.json(), { success: true, data: { outcome: 'applied' }, error: null });
    const { state } = responseView(await (await get(runtime)).json());
    assert.deepEqual(state, confirmed);
    assert.equal(state.version, 1);
    assert.equal(state.rows.length, 1);
    assert.equal(state.rows[0].content, '梱包テスト');
    /** @see ../docs/testing/perspectives/scripts/assets-test.md */
    // Case: TC-002
    for (const path of modulePaths) {
      const module = await runtime.dispatchFetch(origin + '/' + path);
      assert.equal(module.status, 200, path);
      assert.match(module.headers.get('Content-Type') ?? '', /^(?:text|application)\/javascript(?:;|$)/iu, path);
      assert.deepEqual(Buffer.from(await module.arrayBuffer()), await readFile(join(dist, 'client', path)));
    }
    /** @see ../docs/testing/perspectives/scripts/assets-test.md */
    // Case: TC-001
    const page = await runtime.dispatchFetch(origin);
    assert.match(await page.text(), /<title>Switchlog/u);
    assert.match(page.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/u);
    assert.equal(page.headers.get('X-Frame-Options'), 'DENY');
  } finally { await close(); }
  await verifyUpgrade(dist, migrations);
  const incomplete = join(scratch, 'incomplete');
  await cp(dist, incomplete, { recursive: true });
  /** @see ../docs/testing/perspectives/scripts/check-package-test.md */
  // Case: TC-002
  const entry = join(incomplete, 'client/start.mjs');
  await rm(entry);
  await assert.rejects(verify(incomplete), { code: 'ENOENT', path: entry });
  await cp(join(dist, 'client/start.mjs'), entry);

  // Case: TC-003
  for (const [source, filename] of [[join(dist, 'server/index.js'), 'server.js'],
    ['time-tracking/infrastructure/d1.ts', 'd1.ts']]) {
    const extra = join(incomplete, 'client', filename);
    await cp(source, extra);
    await assert.rejects(verify(incomplete), { name: 'AssertionError', message: /クライアント配布ファイル一覧/u });
    await rm(extra);
  }
  const latest = (await migrationEntries(migrations)).at(-1);
  assert.ok(latest && latest.idx > initialMigrationIndex);
  const missing = join(incomplete, '.openai/drizzle', latest.tag + '.sql');
  await rm(missing);
  await assert.rejects(verify(incomplete), { code: 'ENOENT', path: missing });
  console.log('package TC-001〜004 公開モジュール・移行資材の欠落と配布対象外ファイルの検出、開始・再送・再照合、保存済みデータの復元に合格');
} finally { await rm(scratch, { recursive: true, force: true }); }
