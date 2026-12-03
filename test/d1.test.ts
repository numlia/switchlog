import type { Action } from '../time-tracking/domain/tracking.ts';
import type { Command, Store } from '../time-tracking/usecases/log.ts';
import { responseAccount, responseView } from './api-helpers.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyMigrations, startRuntime } from './local-worker.ts';
import { makeStore } from '../time-tracking/infrastructure/d1.ts';
import { makeHandler } from '../time-tracking/interfaces/http.ts';
import { commandDigest, makeLog } from '../time-tracking/usecases/log.ts';

let env: Awaited<ReturnType<typeof startRuntime>>;
let store: Store;
let log: ReturnType<typeof makeLog>;
let now = 1000;
const start = { opId: 'start', baseVersion: 0, action: { kind: 'start', content: '作業' } } satisfies Command;
before(async () => {
  env = await startRuntime();
  store = makeStore(env.db);
  log = makeLog(store, () => ++now);
});
after(async () => { if (env) await env.close(); });

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-001
test('owner-isolation TC-001 同一IDの2人と本人の別端末', async () => {
  for (const owner of ['a', 'b']) {
    await log.execute(owner, { ...start, action: { kind: 'start', content: owner } });
    await log.execute(owner, { opId: 'preset', baseVersion: 1, action: { kind: 'presets', lines: [owner] } });
    await log.execute(owner, { opId: 'pause', baseVersion: 2, action: { kind: 'interrupt' } });
    const otherDevice = makeLog(makeStore(env.db), () => now + 100);
    const { state } = await otherDevice.read(owner);
    assert.equal(state.version, 3);
    assert.equal(state.rows.length, 2);
    assert.equal(state.resume?.content, owner);
    assert.deepEqual(state.presets, [owner]);
    assert.deepEqual(state.recent, [owner]);
    const receipt = await store.receipt(owner, 'start');
    assert.equal(receipt?.outcome, 'applied');
    assert.equal(receipt.digest, await commandDigest({ ...start, action: { ...start.action, content: owner } }));
  }
  assert.equal((await log.read('a')).state.rows[0].content, 'a');
});
/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-002
test('rollback TC-002 同版競合とバッチ途中の失敗', async () => {
  const race = await Promise.allSettled(['first', 'second'].map(opId => log.execute('race', { ...start, opId })));
  assert.deepEqual(race.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(race.find(r => r.status === 'rejected')?.reason.code, 'version_conflict');
  const { state } = await log.read('race');
  assert.equal(state.version, 1);
  assert.equal(state.rows.filter(r => r.end === null).length, 1);
  await env.db.prepare("CREATE TRIGGER fail_meta BEFORE UPDATE ON tracking_state BEGIN SELECT RAISE(ABORT, 'test'); END").run();
  try {
    const cmd: Command = { opId: 'rollback', baseVersion: 1, action: { kind: 'switch', content: '別作業' } };
    await assert.rejects(log.execute('race', cmd), { code: 'storage_unavailable' });
    assert.equal(await store.receipt('race', 'rollback'), null);
    assert.deepEqual((await log.read('race')).state, state);
  } finally { await env.db.prepare('DROP TRIGGER fail_meta').run(); }
});
/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-003
test('replay TC-003 照合先着と確定先着', async () => {
  const interleaved = makeLog({ ...store, async commit(...args) {
    assert.equal(await log.resolve(args[0], 'other'), 'unapplied');
    return store.commit(...args);
  } }, () => now);
  const saved = await interleaved.execute('cursor-race', start);
  assert.equal(saved.state.version, 1);
  assert.equal(saved.receiptCursor, 2);
  assert.equal((await log.read('cursor-race')).receiptCursor, saved.receiptCursor);
  assert.equal(await log.resolve('late', start.opId), 'unapplied');
  await assert.rejects(log.execute('late', start), { code: 'operation_unapplied' });
  assert.equal(await log.resolve('late', start.opId), 'unapplied');
  assert.equal((await log.read('late')).state.version, 0);
  assert.deepEqual((await log.read('late')).state.rows, []);
  const [first, retry] = await Promise.all([log.execute('sent', start), log.execute('sent', start)]);
  assert.deepEqual(first.state, retry.state);
  assert.equal(first.state.rows.length, 1);
  assert.equal(first.state.version, 1);
  assert.equal(await log.resolve('sent', start.opId), 'applied');
  assert.equal(await log.resolve('sent', start.opId), 'applied');
  assert.equal(await log.resolve('late', start.opId), 'unapplied');
});

const origin = 'https://local.example.test';
const visitor = 'viewer';
const account = 'X-Switchlog-Account';
const auth = 'oai-authenticated-user-id';
const read = (id = visitor) => env.runtime.dispatchFetch(origin + '/api/state', { headers: id ? { [auth]: id } : {} });
const send = (identity: string, body: unknown, extra: Record<string, string> = {}, path = 'operations') => env.runtime.dispatchFetch(origin + '/api/' + path, {
  method: 'POST', headers: { [auth]: visitor, [account]: identity, Origin: origin, 'Content-Type': 'application/json', ...extra },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

type FailureResponse = Pick<Response, 'status' | 'json'> & {
  headers: Pick<Headers, 'get'>;
  clone(): Pick<Response, 'text'>;
};

async function expectFailure(response: FailureResponse, status: number, code: string, expectedAccount: string | null) {
  assert.equal(response.headers.get(account), expectedAccount);
  assert.equal(response.status, status, await response.clone().text());
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { success: false, data: null, error: code });
}

/** @see ../docs/testing/perspectives/time-tracking/interfaces/http-test.md */
// Case: TC-001
test('http-errors TC-001 本人なしと所有者の持ち込み', async () => {
  for (const id of ['', 'ambiguous, duplicate']) {
    const denied = await read(id);
    await expectFailure(denied, 401, 'unauthenticated', null);
  }
  const identity = responseAccount((await read()));
  const emailOnly = await env.runtime.dispatchFetch(origin + '/api/state', { headers: { 'oai-authenticated-user-email': 'viewer@example.test' } });
  await expectFailure(emailOnly, 401, 'unauthenticated', null);
  assert.match(identity, /^[0-9a-f]{64}$/u);
  await expectFailure(await send(identity, start, { [auth]: 'other@example.test' }), 412, 'account_changed', null);
  await expectFailure(await send(identity, { ...start, owner: 'other' }), 400, 'invalid_request', identity);
  for (const email of [visitor, 'other@example.test']) assert.equal(responseView(await (await read(email)).json()).state.version, 0);
});
/** @see ../docs/testing/perspectives/time-tracking/interfaces/http-test.md */
// Case: TC-002
test('http-errors TC-002 入力・競合・業務違反・保存障害', async () => {
  const identity = responseAccount((await read()));
  for (const [body, extra] of [['{', {}], [{ ...start, action: { kind: 'x' } }, {}], [start, { Origin: 'https://other.test' }],
    [start, { 'Content-Type': 'text/plain' }]] satisfies [unknown, Record<string, string>][]) await expectFailure(await send(identity, body, extra), 400, 'invalid_request', identity);
  await expectFailure(await send(identity, { ...start, action: { kind: 'stop' } }), 422, 'business_rule', identity);
  assert.equal((await send(identity, start)).status, 200);
  await expectFailure(await send(identity, { ...start, opId: 'old' }), 409, 'version_conflict', identity);
  await expectFailure(await send(identity, { ...start, action: { kind: 'interrupt' } }), 409, 'operation_id_conflict', identity);
  await send(identity, { opId: 'late' }, {}, 'operations/resolve');
  await expectFailure(await send(identity, { ...start, opId: 'late' }), 409, 'operation_unapplied', identity);
  const otherIdentity = responseAccount((await read('broken@example.test')));
  assert.match(otherIdentity, /^[0-9a-f]{64}$/u);
  assert.notEqual(otherIdentity, identity);
  await env.db.prepare("INSERT INTO intervals VALUES (?,'x','task','x',0,1)").bind(otherIdentity).run();
  const corrupt = await read('broken@example.test');
  await expectFailure(corrupt, 500, 'corrupt_state', otherIdentity);
  assert.equal(await store.receipt(otherIdentity, 'x'), null);
  await env.db.prepare("CREATE TRIGGER fail_stop BEFORE UPDATE ON tracking_state BEGIN SELECT RAISE(ABORT, 'test'); END").run();
  try {
    const unavailable = await send(identity, { opId: 'stop', baseVersion: 1, action: { kind: 'stop' } });
    await expectFailure(unavailable, 503, 'storage_unavailable', identity);
  } finally { await env.db.prepare('DROP TRIGGER fail_stop').run(); }
});

const command = <T extends Action>(opId: string, baseVersion: number, action: T) => ({ opId, baseVersion, action });
const forget = (source: 'recent' | 'tags', value: string) => ({ kind: 'forgetSuggestion', source, value } as const);
const erase = (id: string) => ({ kind: 'deleteRecord', id } as const);
const completed = command('same', 0, { kind: 'add', content: '#設計 初稿', start: 10, end: 20 });

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-003
test('replay TC-003 期限切れの両結果を不明にし、履歴を保って計測を続ける', async () => {
  const owner = 'retention';
  const original = await log.execute(owner, completed);
  const raw = await env.db.prepare('SELECT command FROM operations WHERE owner = ?').bind(owner).first<string>('command');
  assert.ok(raw);
  assert.match(JSON.parse(raw), /^[a-f0-9]{64}$/u);
  const latest = command('r1.preset', 1, { kind: 'presets', lines: ['朝', '夕'] });
  assert.equal(await log.resolve(owner, 'cancel'), 'unapplied');
  await log.execute(owner, latest);
  await log.execute('other-retention', completed);
  await env.db.prepare('UPDATE operations SET recorded_at = unixepoch() - 30*24*60*60 WHERE owner = ? AND op_id IN (?, ?)')
    .bind(owner, 'same', 'cancel').run();
  const { state, receiptCursor } = await log.read(owner);
  assert.equal(receiptCursor, 3);
  assert.deepEqual(state, { ...original.state, version: 2, presets: ['朝', '夕'] });
  assert.deepEqual(await env.db.prepare('SELECT retired, applied FROM receipt_archive WHERE owner = ?').bind(owner).first(),
    { retired: 2, applied: 1 });
  for (const opId of ['same', 'cancel']) {
    assert.equal(await log.resolve(owner, opId), 'expired');
    await assert.rejects(log.execute(owner, { ...completed, opId, baseVersion: 2 }), { code: 'receipt_expired' });
  }
  assert.deepEqual((await log.execute(owner, { ...latest, action: { lines: ['朝', '夕'], kind: 'presets' } })).state, state);
  await assert.rejects(log.execute(owner, { ...latest, action: { kind: 'presets', lines: ['夕', '朝'] } }), { code: 'operation_id_conflict' });
  assert.equal(await log.resolve('other-retention', completed.opId), 'applied');
  assert.equal((await log.execute(owner, command('r3.next', 2, start.action))).state.version, 3);
  await env.db.prepare('DELETE FROM operations WHERE owner = ? AND op_id = ?').bind(owner, latest.opId).run();
  await assert.rejects(log.read(owner), { code: 'corrupt_state' });
});

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-003
test('replay TC-003 未反映だけでも直近1,024件を保ち、古い版0の書き込みを拒否する', async () => {
  for (const applied of [true, false]) {
    const legacy = 'legacy-overflow-' + applied;
    if (applied) await log.execute(legacy, start);
    else await log.resolve(legacy, start.opId);
    await env.db.prepare('UPDATE operations SET recorded_at = 0 WHERE owner = ?').bind(legacy).run();
    await env.db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 1024)
      INSERT INTO operations (owner, op_id, outcome, recorded_at)
      SELECT ?, 'late-' || n, 'unapplied', 0 FROM seq`).bind(legacy).run();
    await assert.rejects(log.execute(legacy, start), { code: 'receipt_expired' });
    assert.equal(await log.resolve(legacy, start.opId), 'expired');
    assert.equal((await log.read(legacy)).state.version, Number(applied));
  }
  const owner = 'receipt-boundary';
  await env.db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 1024)
    INSERT INTO operations (owner, op_id, outcome, recorded_at)
    SELECT ?, 'entry-' || n, 'unapplied', unixepoch() FROM seq`).bind(owner).run();
  assert.equal(await log.resolve(owner, 'entry-1'), 'unapplied');
  assert.equal((await log.read(owner)).receiptCursor, 1024);
  await assert.rejects(log.resolve(owner, 'r1025.future'), { code: 'invalid_receipt_cursor' });
  const more = await Promise.all([log.resolve(owner, 'r1024.new'), log.resolve(owner, 'r1024.new')]);
  assert.deepEqual(more, ['unapplied', 'unapplied']);
  assert.equal(await env.db.prepare('SELECT count(*) AS n FROM operations WHERE owner = ?').bind(owner).first('n'), 1024);
  assert.equal(await log.resolve(owner, 'entry-1'), 'expired');
  await assert.rejects(log.execute(owner, { ...start, opId: 'entry-1' }), { code: 'receipt_expired' });
  assert.equal(await log.resolve(owner, 'entry-2'), 'unapplied');
  const { state, receiptCursor } = await log.read(owner);
  assert.equal(state.version, 0);
  assert.equal(receiptCursor, 1025);
  const fresh = await log.execute(owner, { ...start, opId: 'r1025.fresh' });
  assert.equal(fresh.state.rows.length, 1);
  assert.equal(await log.resolve(owner, 'entry-2'), 'expired');
});

/** @see ../docs/testing/perspectives/time-tracking/interfaces/http-test.md */
// Case: TC-002
test('http-errors TC-002 本文・件数・操作IDの境界と宣言のないストリームを検証する', async () => {
  const owner = 'limits@example.test';
  const identity = responseAccount((await read(owner)));
  const post = (body: unknown, path?: string) => send(identity, body, { [auth]: owner }, path);
  const max = '😀'.repeat(1024);
  const lines = [max, ...Array.from({ length: 63 }, (_, i) => String(i))];
  const cmd = command('k'.repeat(128), 0, { kind: 'presets', lines });
  const json = JSON.stringify(cmd);
  const exact = json + ' '.repeat(64 * 1024 - Buffer.byteLength(json));
  const snapshot = await persisted(identity);
  for (const invalid of [exact + ' ', { ...cmd, opId: cmd.opId + 'x' },
    { ...cmd, action: { kind: 'start', content: max + 'x' } },
    { ...cmd, action: { kind: 'presets', lines: [...lines, 'x'] } },
    { ...cmd, action: { kind: 'presets', lines: [max + 'x'] } }]) {
    await expectFailure(await post(invalid), 413, 'input_too_large', identity);
  }
  await expectFailure(await post({ opId: cmd.opId + 'x' }, 'operations/resolve'), 413, 'input_too_large', identity);
  // Case: TC-016
  const handler = makeHandler(log);
  const headers = { [auth]: owner, [account]: identity, Origin: origin, 'Content-Type': 'application/json' };
  const declaredTooLarge = await handler(new Request(origin + '/api/operations', {
    method: 'POST', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(exact) + 1) },
    body: JSON.stringify(start),
  }));
  await expectFailure(declaredTooLarge, 413, 'input_too_large', identity);
  assert.deepEqual(await persisted(identity), snapshot);
  // Case: TC-015
  for (const extra of [' ', '']) {
    const bytes = new TextEncoder().encode(exact + extra);
    const split = bytes.indexOf(0xf0) + 1;
    const body = new ReadableStream({ start(controller) {
      controller.enqueue(bytes.slice(0, split));
      controller.enqueue(bytes.slice(split));
      controller.close();
    } });
    const init = { method: 'POST', body, duplex: 'half', headers };
    const res = await handler(new Request(origin + '/api/operations', init));
    assert.equal(res.headers.get(account), identity);
    if (extra) {
      await expectFailure(res, 413, 'input_too_large', identity);
      assert.deepEqual(await persisted(identity), snapshot);
    } else {
      assert.equal(res.status, 200);
      assert.deepEqual(responseView(await res.json()).state.presets, lines);
    }
  }
  const view = await log.read(identity);
  assert.equal(view.state.version, 1);
  assert.equal(view.receiptCursor, 1);
  assert.deepEqual(view.state.presets, lines);
  const replay = await post(exact);
  assert.equal(replay.status, 200);
  assert.deepEqual(responseView(await replay.json()).state, view.state);
  assert.equal((await post({ opId: cmd.opId }, 'operations/resolve')).status, 200);
  await env.db.prepare('UPDATE operations SET recorded_at = 1 WHERE owner = ?').bind(identity).run();
  const expired = await post({ opId: cmd.opId }, 'operations/resolve');
  assert.deepEqual(await expired.json(), { success: true, error: null, data: { outcome: 'expired' } });
  await expectFailure(await post(cmd), 410, 'receipt_expired', identity);
});

/** @see ../docs/testing/perspectives/time-tracking/interfaces/http-test.md */
// Case: TC-003
test('http-operations TC-003 新操作の形式・本人・対象・元版を厳密に照合する', async () => {
  const owner = 'new-operations@example.test';
  const other = 'separate@example.test';
  const first = await read(owner);
  const identity = responseAccount(first);
  const post = (cmd: unknown, extra: Record<string, string> = {}) => send(identity, cmd, { [auth]: owner, ...extra });
  const state = async () => responseView(await (await read(owner)).json()).state;
  const otherAccount = responseAccount((await read(other)));
  await log.execute(otherAccount, { ...completed, opId: 'foreign-only' });
  assert.equal((await post(completed)).status, 200);
  assert.equal((await post(command('live', 1, { kind: 'start', content: '#別' }))).status, 200);
  const before = await state();
  for (const action of [{ kind: 'deleteRecord', id: 1 }, { ...erase('same'), end: 20 }, { ...erase('same'), owner },
    { kind: 'forgetSuggestion', source: 'presets', value: '#設計' }, { kind: 'forgetSuggestion', source: 'recent', value: [] }, { ...forget('tags', '#設計'), owner }]) {
    await expectFailure(await post({ opId: 'invalid', baseVersion: 2, action }), 400, 'invalid_request', identity);
  }
  for (const action of [erase('foreign-only'), erase('live'), forget('recent', '#不在'), forget('tags', '#不在')]) {
    await expectFailure(await post(command('invalid', 2, action)), 422, 'business_rule', identity);
  }
  const deletion = command('delete', 2, erase('same'));
  await expectFailure(await post(deletion, { [auth]: other }), 412, 'account_changed', null);
  await expectFailure(await post(deletion, { [auth]: '' }), 401, 'unauthenticated', null);
  assert.deepEqual(await state(), before);
  const deleted = await post(deletion);
  assert.equal(deleted.status, 200);
  assert.deepEqual(responseView(await deleted.json()).state, { ...before, version: 3, rows: [before.rows[1]] });
  await expectFailure(await post({ ...deletion, opId: 'stale' }), 409, 'version_conflict', identity);
  await expectFailure(await post({ ...deletion, action: erase('live') }), 409, 'operation_id_conflict', identity);
  for (const [version, source, value] of [[3, 'recent', '#設計 初稿'], [4, 'tags', '#別']] as const) {
    assert.equal((await post(command(source, version, forget(source, value)))).status, 200);
  }
  assert.deepEqual(await state(), { ...before, version: 5, rows: [before.rows[1]], recent: ['#別'], hiddenTags: ['#別'] });
  assert.deepEqual((await log.read(otherAccount)).state.rows.map(row => row.id), ['foreign-only']);
});

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-004
test('upgrade TC-004 D1の全移行後に区間・版・控えを復元する', async () => {
  const old = await startRuntime('dist', 'drizzle', 0);
  const owner = 'upgrade@example.test';
  try {
    await old.db.batch([
      old.db.prepare('INSERT INTO tracking_state VALUES (?, 1, ?, ?, NULL, 0, NULL)').bind(owner, '[]', '["#設計 初稿"]'),
      old.db.prepare("INSERT INTO intervals VALUES (?, 'same', 'task', ?, 10, 20)").bind(owner, completed.action.content),
      old.db.prepare("INSERT INTO operations VALUES (?, 'same', 'applied', 0, ?)").bind(owner, JSON.stringify(completed)),
    ]);
    const longText = '長'.repeat(1025);
    const legacy = { ...completed, action: { ...completed.action, content: longText } };
    await old.db.batch([
      old.db.prepare('INSERT INTO tracking_state VALUES (?, 1, ?, ?, NULL, 0, NULL)').bind('long-owner', '[]', JSON.stringify([longText])),
      old.db.prepare("INSERT INTO intervals VALUES (?, 'same', 'task', ?, 10, 20)").bind('long-owner', longText),
      old.db.prepare("INSERT INTO operations VALUES (?, 'same', 'applied', 0, ?)").bind('long-owner', JSON.stringify(legacy)),
    ]);
    await applyMigrations(old.db, 'drizzle', 0);
    const migrated = makeLog(makeStore(old.db), Date.now);
    assert.equal(await migrated.resolve('long-owner', 'same'), 'applied');
    assert.equal((await migrated.read('long-owner')).state.rows[0].content, longText);
    const recordedAt = old.db.prepare('SELECT recorded_at FROM operations WHERE owner = ? AND op_id = ?').bind(owner, 'same');
    assert.equal(await recordedAt.first('recorded_at'), 0);
    const request = new Request(origin + '/api/state', { headers: { [auth]: 'original-user', 'oai-authenticated-user-email': owner } });
    const unbound = await old.runtime.dispatchFetch(request.url, { headers: Object.fromEntries(request.headers) });
    await expectFailure(unbound, 403, 'owner_verification_required', createHash('sha256').update('switchlog:site-user:original-user').digest('hex'));
    const siteAccount = responseAccount(unbound);
    const oldLog = makeLog(makeStore(old.db), Date.now);
    const transfer = JSON.stringify({ account: siteAccount, legacyOwner: owner });
    const restored = await makeHandler(oldLog, transfer)(request);
    assert.equal(restored.status, 200);
    assert.equal(restored.headers.get(account), createHash('sha256').update(owner).digest('hex'));
    // 承認直前に別タブが空の保存先を読んでいても、遅れた初回操作をそこへ書かない。
    await assert.rejects(oldLog.execute(siteAccount, completed, true), { code: 'owner_binding_conflict' });
    await assert.rejects(oldLog.resolve(siteAccount, 'late', true), { code: 'owner_binding_conflict' });
    assert.equal((await oldLog.read(siteAccount)).receiptCursor, 0);
    const changedEmail = await old.runtime.dispatchFetch(origin + '/api/state', { headers: { [auth]: 'original-user', 'oai-authenticated-user-email': 'changed@example.test' } });
    assert.equal(responseView(await changedEmail.json()).state.version, 1);
    const successorRequest = new Request(origin + '/api/state', { headers: { [auth]: 'successor', 'oai-authenticated-user-email': owner } });
    const successor = await old.runtime.dispatchFetch(successorRequest.url, { headers: Object.fromEntries(successorRequest.headers) });
    assert.equal(responseView(await successor.json()).state.version, 0);
    const conflicting = JSON.stringify({ account: successor.headers.get(account), legacyOwner: owner });
    await expectFailure(await makeHandler(oldLog, conflicting)(successorRequest), 503, 'owner_binding_conflict', responseAccount(successor));
    const recorded = await recordedAt.first<number>('recorded_at');
    assert.ok(recorded !== null && recorded > 0);
    assert.deepEqual(responseView(await restored.json()).state, {
      version: 1, rows: [{ id: 'same', kind: 'task', content: '#設計 初稿', start: 10, end: 20 }],
      recent: ['#設計 初稿'], presets: [], hiddenTags: [], carry: 0, resume: null, lastBoundary: null,
    });
    assert.deepEqual(await makeStore(old.db).receipt(owner, 'same'), { baseVersion: 0, digest: await commandDigest(completed), outcome: 'applied' });
    await old.db.prepare("INSERT INTO operations (owner, op_id, outcome) VALUES (?, 'old-client', 'unapplied')").bind(owner).run();
    assert.deepEqual(await makeStore(old.db).receipt(owner, 'old-client'), { outcome: 'unapplied' });
    await old.db.prepare("UPDATE operations SET recorded_at = -1 WHERE owner = ? AND op_id = 'same'").bind(owner).run();
    await assert.rejects(oldLog.read(owner), { code: 'corrupt_state' });
    await assert.rejects(makeStore(old.db).receipt(owner, 'same'), { code: 'corrupt_state' });
  } finally { await old.close(); }
});

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-004
test('corrupt-hidden TC-004 壊れたJSON・型違い・不正なタグは読取と更新を止める', async () => {
  const owner = 'corrupt-suggestions';
  await log.execute(owner, completed);
  for (const raw of ['{', 'null', '{}', '"#A"', '[1]', '["#A","#A"]', '["#A ラベル"]']) {
    await env.db.prepare('UPDATE tracking_state SET hidden_tags = ? WHERE owner = ?').bind(raw, owner).run();
    await assert.rejects(log.read(owner), { code: 'corrupt_state' });
    await assert.rejects(log.execute(owner, command('invalid', 1, erase('same'))), { code: 'corrupt_state' });
    assert.equal(await store.receipt(owner, 'invalid'), null);
    assert.equal(await env.db.prepare('SELECT version FROM tracking_state WHERE owner = ?').bind(owner).first('version'), 1);
  }
});

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-005
test('delete-atomic TC-005 本人と終了済みIDを限定しバッチ途中の失敗をロールバックする', async () => {
  const owner = 'delete-a', other = 'delete-b';
  await log.execute(owner, completed);
  const before = (await log.execute(other, completed)).state;
  const deletion = command('delete', 1, erase('same'));
  const saved = (await log.execute(owner, deletion)).state;
  assert.deepEqual(saved, { ...before, version: 2, rows: [] });
  assert.deepEqual((await log.execute(owner, deletion)).state, saved);
  await assert.rejects(log.execute(owner, { ...deletion, opId: 'stale' }), { code: 'version_conflict' });
  assert.equal(await store.receipt(owner, 'stale'), null);
  assert.deepEqual((await log.read(other)).state, before);
  await env.db.prepare("CREATE TRIGGER fail_delete BEFORE UPDATE ON tracking_state BEGIN SELECT RAISE(ABORT, 'test'); END").run();
  try {
    await assert.rejects(log.execute(other, deletion), { code: 'storage_unavailable' });
    assert.deepEqual((await log.read(other)).state, before);
    assert.equal(await store.receipt(other, 'delete'), null);
    assert.deepEqual(await store.receipt(other, 'same'), { outcome: 'applied', baseVersion: 0, digest: await commandDigest(completed) });
  } finally { await env.db.prepare('DROP TRIGGER fail_delete').run(); }
});

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-006
test('suggestion-sync TC-006 本人の別端末に候補削除と再利用が反映される', async () => {
  const owner = 'suggestion-a', other = 'suggestion-b';
  const presets = command('preset', 1, { kind: 'presets', lines: ['#設計'] });
  const peer = makeLog(makeStore(env.db), () => now);
  for (const who of [owner, other]) {
    await log.execute(who, completed);
    await log.execute(who, presets);
  }
  const original = (await peer.read(owner)).state;
  await log.execute(owner, command('recent', 2, forget('recent', '#設計 初稿')));
  assert.deepEqual((await peer.read(owner)).state, { ...original, version: 3, recent: [] });
  await log.execute(owner, command('tag', 3, forget('tags', '#設計')));
  assert.deepEqual((await peer.read(owner)).state, { ...original, version: 4, recent: [], hiddenTags: ['#設計'] });
  const reused = (await peer.execute(owner, command('again', 4, { kind: 'start', content: '#設計 初稿' }))).state;
  assert.deepEqual(reused.hiddenTags, []);
  assert.deepEqual(reused.recent, original.recent);
  assert.deepEqual((await log.read(owner)).state, reused);
  assert.deepEqual((await log.read(other)).state, original);
});

/** @see ../docs/testing/perspectives/time-tracking/interfaces/http-test.md */
test('HTTPの既知パスで本人・メソッド・クエリ・書き込み条件を順に確認する', async () => {
  const owner = 'route-matrix';
  const identity = createHash('sha256').update('switchlog:site-user:' + owner).digest('hex');
  const visitorHeaders = { [auth]: owner };
  const deviceHeaders = { ...visitorHeaders, [account]: identity, 'Content-Type': 'application/json' };
  const cases: [method: string, path: string, headers: Record<string, string>, status: number,
    accountHeader: string | null, error: string | null][] = [
    ['GET', '/api/missing', {}, 404, null, 'not_found'], // Case: TC-004
    ['GET', '/api/state/', visitorHeaders, 404, null, 'not_found'], // Case: TC-005
    ['POST', '/api/state', {}, 401, null, 'unauthenticated'], // Case: TC-006
    ['POST', '/api/state?q=1', visitorHeaders, 405, identity, 'method_not_allowed'], // Case: TC-007
    ['HEAD', '/api/state', visitorHeaders, 405, identity, 'method_not_allowed'], // Case: TC-008
    ['GET', '/api/state?q=1', visitorHeaders, 400, identity, 'invalid_request'], // Case: TC-009
    ['POST', '/api/operations', visitorHeaders, 412, null, 'account_changed'], // Case: TC-010
    ['POST', '/api/operations', deviceHeaders, 400, identity, 'invalid_request'], // Case: TC-011
    ['POST', '/api/operations/resolve', deviceHeaders, 400, identity, 'invalid_request'], // Case: TC-012
    ['POST', '/api/operations?q=1', { ...deviceHeaders, Origin: origin }, 400, identity, 'invalid_request'], // Case: TC-017
    ['POST', '/api/operations/resolve?q=1', { ...deviceHeaders, Origin: origin }, 400, identity, 'invalid_request'], // Case: TC-017
    ['GET', '/api/state', visitorHeaders, 200, identity, null], // Case: TC-013
    ['OPTIONS', '/api/state', visitorHeaders, 405, identity, 'method_not_allowed'], // Case: TC-014
    ['GET', '/api/st%61te', visitorHeaders, 404, null, 'not_found'], // Case: TC-005
  ];
  const handler = makeHandler(log);
  const before = await persisted(identity);
  for (const [method, path, headers, status, expectedAccount, error] of cases) {
    const body = method === 'POST' ? JSON.stringify(path.includes('/resolve') ? { opId: start.opId } : start) : undefined;
    const local = await handler(new Request(origin + path, { method, headers, body }));
    const worker = await env.runtime.dispatchFetch(origin + path, { method, headers, body });
    for (const response of [local, worker]) {
      assert.equal(response.status, status, method + ' ' + path);
      assert.equal(response.headers.get(account), expectedAccount);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      // 通信路ではHEADの応答本文が取り除かれる。
      if (method === 'HEAD' && response === worker) {
        assert.equal(await response.text(), '');
        continue;
      }
      if (error) {
        assert.deepEqual(await response.json(), { success: false, data: null, error });
      } else {
        assert.deepEqual(responseView(await response.json()).state, (await store.load(identity)).state);
      }
    }
    assert.deepEqual(await persisted(identity), before);
  }
});

async function persisted(owner: string) {
  const snapshot = await store.load(owner);
  const receipts = await env.db.prepare('SELECT * FROM operations WHERE owner = ? ORDER BY op_id')
    .bind(owner).all();
  return { snapshot, receipts: receipts.results };
}

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-007
test('本人不一致と未知の操作を拒否し、両者の区間・版・成功控えを保持する', async () => {
  const owners = ['rejected-owner', 'other-device'] as const;
  const identities = await Promise.all(owners.map(async owner => {
    const identity = responseAccount(await read(owner));
    await log.execute(identity, { ...completed, opId: owner });
    return identity;
  }));
  const [owner, other] = identities;
  const before = await Promise.all(identities.map(persisted));
  const valid = { ...start, baseVersion: 1 };
  const denied = await send(other, valid, { [auth]: owners[0] });
  await expectFailure(denied, 412, 'account_changed', null);
  assert.deepEqual(await Promise.all(identities.map(persisted)), before);
  const wrongOwner = await send(other, { opId: 'unseen' }, { [auth]: owners[0] }, 'operations/resolve');
  await expectFailure(wrongOwner, 412, 'account_changed', null);
  const extraOwner = await send(owner, { opId: 'unseen', owner: other }, { [auth]: owners[0] }, 'operations/resolve');
  await expectFailure(extraOwner, 400, 'invalid_request', owner);
  assert.deepEqual(await Promise.all(identities.map(persisted)), before);
  // Case: TC-008
  const invalid = await send(owner, { ...valid, action: { kind: 'unknown' } }, { [auth]: owners[0] });
  await expectFailure(invalid, 400, 'invalid_request', owner);
  assert.deepEqual(await Promise.all(identities.map(persisted)), before);
});

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-009
test('成功控えに保存された旧形式のJSONが壊れていれば再送と照合を拒む', async () => {
  const owner = 'broken-receipt';
  await log.execute(owner, completed);
  for (const command of [null, {}, { ...completed, action: null }, { ...completed, action: { kind: 'add' } },
    { ...completed, action: { ...completed.action, start: '10' } }, { ...completed, action: { kind: 'unknown' } }]) {
    await env.db.prepare('UPDATE operations SET command = ? WHERE owner = ? AND op_id = ?')
      .bind(JSON.stringify(command), owner, completed.opId).run();
    const before = await persisted(owner);
    await assert.rejects(log.execute(owner, completed), { code: 'corrupt_state' });
    await assert.rejects(log.resolve(owner, completed.opId), { code: 'corrupt_state' });
    assert.deepEqual(await persisted(owner), before);
  }
});

/** @see ../docs/testing/perspectives/time-tracking/infrastructure/d1-test.md */
// Case: TC-004
test('前後に空白のある保存済み区間IDは復元と更新を止める', async () => {
  const owner = 'broken-interval-id';
  await log.execute(owner, completed);
  await env.db.prepare('UPDATE intervals SET id = ? WHERE owner = ?').bind(' same ', owner).run();
  await assert.rejects(log.read(owner), { code: 'corrupt_state' });
  await assert.rejects(log.execute(owner, { ...start, baseVersion: 1 }), { code: 'corrupt_state' });
  assert.equal(await store.receipt(owner, start.opId), null);
  assert.equal(await env.db.prepare('SELECT version FROM tracking_state WHERE owner = ?').bind(owner).first('version'), 1);
});
