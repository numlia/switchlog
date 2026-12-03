import type { Action } from '../time-tracking/domain/tracking.ts';
import type { Command, Receipt, Store } from '../time-tracking/usecases/log.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState } from '../time-tracking/domain/tracking.ts';
import { commandDigest, makeLog, StorageError, WriteConflictError } from '../time-tracking/usecases/log.ts';

const owner = '本人';
const request: Command = { opId: 'a', baseVersion: 0, action: { kind: 'start', content: '作業' } };
const at = 1000;

function memory(): Store {
  let state = emptyState();
  const receipts = new Map<string, Receipt>();
  return {
    ownerStatus: async () => ({ owner: null, pending: 0 }),
    linkLegacyOwner: async () => { throw new Error('このテストでは引き継ぎを実行しません'); },
    load: async () => ({ state, receiptCursor: receipts.size }),
    receipt: async (_, id) => receipts.get(id) ?? null,
    commit: async (_, cmd, next) => {
      const digest = await commandDigest(cmd);
      if (receipts.has(cmd.opId) || cmd.baseVersion !== state.version) throw new WriteConflictError();
      receipts.set(cmd.opId, { outcome: 'applied', baseVersion: cmd.baseVersion, digest });
      state = next;
      return receipts.size;
    },
    settle: async (_, id) => {
      const receipt = receipts.get(id) ?? { outcome: 'unapplied' };
      receipts.set(id, receipt);
      return receipt.outcome;
    },
  };
}

/** @see ../docs/testing/perspectives/time-tracking/usecases/log-test.md */
// Case: TC-001
test('failed-write TC-001 保存障害では区間、版、控えが進まない', async () => {
  const store = memory();
  const failing = { ...store, commit: async () => { throw new StorageError(); } };
  const log = makeLog(failing, () => at + 1);
  const initial = await store.load(owner);
  await assert.rejects(log.execute(owner, request), { code: 'storage_unavailable' });
  assert.deepEqual(await store.load(owner), initial);
  assert.equal(await store.receipt(owner, request.opId), null);
  await makeLog(store, () => at).execute(owner, request);
  const before = await store.load(owner);
  assert.equal(before.state.lastBoundary, at);
  assert.equal(before.state.rows[0].end, null);
  const change: Command = { opId: 'failed-switch', baseVersion: 1, action: { kind: 'switch', content: '別作業' } };
  await assert.rejects(log.execute(owner, change), { code: 'storage_unavailable' });
  assert.deepEqual(await store.load(owner), before);
  assert.equal(await store.receipt(owner, change.opId), null);
});
/** @see ../docs/testing/perspectives/time-tracking/usecases/log-test.md */
// Case: TC-002
for (const phase of ['receipt', 'load', 'commit']) {
  for (const same of [true, false]) {
    test('retry TC-002 ' + phase + (same ? ' 同じ要求' : ' 別の要求'), async () => {
      const store = memory();
      const first = makeLog(store, () => at);
      let injected = false;
      const inject = async (step: string) => {
        if (phase === step && !injected) {
          injected = true;
          await first.execute(owner, same ? request : { ...request, opId: 'other' });
        }
      };
      const concurrent: Store = {
        ...store,
        load: async (...args) => { await inject('load'); return store.load(...args); },
        receipt: async (...args) => { await inject('receipt'); return store.receipt(...args); },
        commit: async (...args) => { await inject('commit'); return store.commit(...args); },
      };
      const later = makeLog(concurrent, () => at + 50).execute(owner, request);
      if (same) assert.equal((await later).state.version, 1);
      else await assert.rejects(later, { code: 'version_conflict' });
      const { state } = await first.read(owner);
      assert.equal(state.version, 1);
      assert.equal(state.rows.length, 1);
      assert.equal(state.rows[0].start, at);
    });
  }
}
/** @see ../docs/testing/perspectives/time-tracking/usecases/log-test.md */
// Case: TC-003
test('conflict TC-003 版と操作IDの衝突、破損した状態での照合', async () => {
  const store = memory();
  const log = makeLog(store, () => at);
  await log.execute(owner, request);
  await assert.rejects(log.execute(owner, { ...request, action: { kind: 'presets', lines: [] } }), { code: 'operation_id_conflict' });
  await assert.rejects(log.execute(owner, { ...request, baseVersion: 2, opId: 'x' }), { code: 'invalid_version' });
  const { state } = await log.read(owner);
  const broken = { ...store, load: async () => ({ receiptCursor: 1, state: { ...state, rows: [...state.rows, { ...state.rows[0], id: 'b' }] } }) };
  const bad = makeLog(broken, () => at);
  await assert.rejects(bad.read(owner), { code: 'corrupt_state' });
  await assert.rejects(bad.execute(owner, { ...request, opId: 'bad' }), { code: 'corrupt_state' });
  await assert.rejects(bad.resolve(owner, 'bad'), { code: 'corrupt_state' });
  assert.equal(await store.receipt(owner, 'bad'), null);
  const offline = makeLog({ ...store, load: () => Promise.reject(new StorageError()) }, () => at);
  await assert.rejects(offline.resolve(owner, 'offline'), { code: 'storage_unavailable' });
  assert.equal(await store.receipt(owner, 'offline'), null);
});

const command = (opId: string, baseVersion: number, action: Action): Command => ({ opId, baseVersion, action });
const name: Action = { kind: 'edit', id: 'active', content: '#設計 初稿', link: false };
const forget: Action = { kind: 'forgetSuggestion', source: 'recent', value: '#元' };
const remove: Action = { kind: 'deleteRecord', id: 'done' };
const edit: Action = { kind: 'edit', id: 'done', content: '修正', link: false };

async function setupOperations() {
  const store = memory();
  const log = makeLog(store, () => at);
  await log.execute(owner, command('done', 0, { kind: 'add', content: '#元', start: at - 20, end: at - 10 }));
  await log.execute(owner, command('active', 1, { kind: 'start', content: '' }));
  return { store, log };
}

/** @see ../docs/testing/perspectives/time-tracking/usecases/log-test.md */
// Case: TC-004
for (const [label, action, contents, recent] of [
  ['初回命名', name, ['#元', '#設計 初稿'], ['#設計 初稿', '#元']],
  ['記録削除', remove, [''], ['#元']],
  ['候補削除', forget, ['#元', ''], []],
] as const) {
  test('operation-replay TC-004 ' + label + 'の再送で最新状態と同じ控えを返す', async () => {
    const { log, store } = await setupOperations();
    const cmd = command('op', 2, action);
    const saved = (await log.execute(owner, cmd)).state;
    assert.equal(saved.version, 3);
    assert.deepEqual(saved.rows.map(row => row.content), contents);
    assert.deepEqual(saved.recent, recent);
    const latest = (await log.execute(owner, command('preset', 3, { kind: 'presets', lines: ['後続'] }))).state;
    assert.equal(await log.resolve(owner, cmd.opId), 'applied');
    assert.deepEqual((await log.execute(owner, cmd)).state, latest);
    await assert.rejects(log.execute(owner, { ...cmd, action: edit }), { code: 'operation_id_conflict' });
    assert.deepEqual(await store.receipt(owner, 'op'), { outcome: 'applied', baseVersion: 2, digest: await commandDigest(cmd) });
    assert.deepEqual(latest, { ...saved, version: 4, presets: ['後続'] });
    assert.deepEqual((await log.read(owner)).state, latest);
  });
}

/** @see ../docs/testing/perspectives/time-tracking/usecases/log-test.md */
// Case: TC-005
for (const [first, second] of [[remove, edit], [edit, remove], [edit, forget], [edit, name]]) {
  test('operation-conflict TC-005 ' + first.kind + '先着後の' + second.kind + 'は元版で競合する', async () => {
    const { log, store } = await setupOperations();
    const won = (await log.execute(owner, command('winner', 2, first))).state;
    assert.equal(won.version, 3);
    assert.deepEqual(won.rows.filter(row => row.id === 'done').map(row => row.content), first === remove ? [] : ['修正']);
    await assert.rejects(log.execute(owner, command('loser', 2, second)), { code: 'version_conflict' });
    assert.equal(await store.receipt(owner, 'loser'), null);
    assert.deepEqual((await log.read(owner)).state, won);
  });
}

/** @see ../docs/testing/perspectives/time-tracking/usecases/log-test.md */
// Case: TC-005
test('operation-failure TC-005 保存失敗・対象消失・未適用の照合で版と成功控えを増やさない', async () => {
  const { store, log } = await setupOperations();
  const failing = makeLog({ ...store, commit: async () => { throw new StorageError(); } }, () => at);
  const before = (await log.read(owner)).state;
  for (const action of [name, remove, forget]) {
    const cmd = command(action.kind, 2, action);
    await assert.rejects(failing.execute(owner, cmd), { code: 'storage_unavailable' });
    assert.equal(await store.receipt(owner, cmd.opId), null);
    assert.deepEqual((await log.read(owner)).state, before);
    assert.equal(await log.resolve(owner, cmd.opId), 'unapplied');
    await assert.rejects(log.execute(owner, cmd), { code: 'operation_unapplied' });
    assert.deepEqual(await store.receipt(owner, cmd.opId), { outcome: 'unapplied' });
  }
  for (const action of [{ ...name, id: 'missing' }, { ...remove, id: 'missing' }, { ...forget, value: '不在' }]) {
    const cmd = command('missing', 2, action);
    await assert.rejects(log.execute(owner, cmd), { code: 'business_rule' });
    assert.equal(await store.receipt(owner, cmd.opId), null);
  }
  assert.deepEqual((await log.read(owner)).state, before);
});
