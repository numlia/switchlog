import { expect, test } from '@playwright/test';
import { action, headers, minute, morning, open, pendingKeys, record, refresh, state, submit } from './browser-helpers.ts';
import { responseView } from './api-helpers.ts';

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-005
for (const field of ['success', 'serverNow', 'receiptCursor'] as const) {
  test('取得応答の ' + field + ' が不正なら更新を止める', async ({ page }) => {
    await open(page, 'invalid-response-' + field.toLowerCase());
    await page.route('**/api/state', async route => {
      const response = await route.fetch();
      const data = responseView(await response.json());
      const json = field === 'success' ? { success: false, error: null, data }
        : { success: true, error: null, data: { ...data, [field]: field === 'serverNow' ? 0.5 : -1 } };
      await route.fulfill({ response, json });
    });
    await refresh(page);
    await expect(page.locator('#message')).toContainText(field === 'success' ? '取得できません' : '不整合');
    await expect(page.locator('#start')).toBeDisabled();
    await page.unroute('**/api/state');
    await page.locator('#retry').click();
    await expect(page.locator('#start')).toBeEnabled();
  });
}

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-005
test('控え位置を省いた状態を読み、位置0の操作IDで保存する', async ({ page }) => {
  await open(page, 'missing-cursor');
  await action(page, { kind: 'presets', lines: ['相談'] });
  await page.route('**/api/state', async route => {
    const response = await route.fetch();
    const { state, serverNow, receiptCursor } = responseView(await response.json());
    expect(receiptCursor).toBe(1);
    await route.fulfill({ response, json: { success: true, error: null, data: { state, serverNow } } });
  });
  await page.reload();
  await expect(page.locator('#start')).toBeEnabled();
  await page.unroute('**/api/state');
  const command = await submit(page, page.locator('#start'));
  expect(command.opId).toMatch(/^r0\./u);
  expect((await state(page)).version).toBe(2);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-006
for (const [status, error] of [[403, 'owner_verification_required'], [503, 'owner_binding_conflict']] as const) {
  test('本人引き継ぎの ' + status + ' では管理者への連絡を案内する', async ({ page }) => {
    await open(page, 'transfer-' + status);
    await action(page, { kind: 'add', content: '本人の作業', start: morning - minute, end: morning }, 'private');
    await refresh(page);
    await expect(record(page, 'private')).toBeVisible();
    await page.route('**/api/state', route => route.fulfill({ status: 503 }));
    await refresh(page);
    await expect(page.locator('#message')).toContainText('再取得');
    await page.unroute('**/api/state');
    await page.route('**/api/state', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, status, json: { success: false, data: null, error } });
    });
    await refresh(page);
    await expect(page.locator('#message')).toContainText('サイト管理者に連絡');
    await expect(record(page, 'private')).toBeHidden();
    await expect(page.locator('#start')).toBeDisabled();
  });
}

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-007
test('未知の照合結果で操作を保留し、正しい再照合で再開する', async ({ page }) => {
  await open(page, 'unexpected-outcome');
  let writes = 0;
  await page.route('**/api/operations', async route => {
    writes++;
    const saved = await route.fetch();
    expect(saved.status()).toBe(200);
    await route.abort();
  });
  await page.route('**/api/operations/resolve', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { success: true, data: { outcome: 'unknown' }, error: null } });
  });
  const firstResolution = page.waitForResponse(response => response.url().endsWith('/operations/resolve'));
  await page.locator('#start').click();
  await (await firstResolution).finished();
  const [key] = await pendingKeys(page);
  expect(key).toBeTruthy();
  await page.evaluate(key => navigator.locks.request(key, () => {}), key);
  await expect(page.locator('#message')).toContainText('照合が済むまで');
  await expect(page.locator('#start')).toBeDisabled();
  expect(await pendingKeys(page)).toHaveLength(1);
  await page.unroute('**/api/operations/resolve');
  await page.locator('#retry').click();
  await expect(page.locator('#message')).toContainText('反映済み');
  await expect(page.locator('#interrupt')).toBeEnabled();
  expect(await pendingKeys(page)).toEqual([]);
  expect(writes).toBe(1);
  expect((await state(page)).rows).toHaveLength(1);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-003
test('2端末が同じ割り込みから復帰すると元の作業を一度だけ再開する', async ({ page, browser }) => {
  const owner = 'simultaneous-return';
  await open(page, owner, morning - 2 * minute);
  await action(page, { kind: 'start', content: '設計' });
  await page.context().setExtraHTTPHeaders(headers(owner, morning - minute));
  await action(page, { kind: 'interrupt' });
  await page.context().setExtraHTTPHeaders(headers(owner, morning));
  await refresh(page);
  const other = await browser.newContext();
  const release = Promise.withResolvers<void>();
  try {
    const peer = await other.newPage();
    await open(peer, owner);
    const waiting = Promise.withResolvers<void>();
    await peer.route('**/api/operations', async route => {
      waiting.resolve();
      await release.promise;
      await route.continue();
    });
    const second = submit(peer, peer.locator('#resume'), 409);
    await waiting.promise;
    const first = await submit(page, page.locator('#resume'));
    release.resolve();
    expect((await second).baseVersion).toBe(first.baseVersion);
    await expect(peer.locator('#phase')).toHaveText('計測中');
    const saved = await state(peer);
    expect(saved.version).toBe(3);
    expect(saved.rows.map(row => row.kind)).toEqual(['task', 'interrupt', 'task']);
    expect(saved.rows.at(-1)).toMatchObject({ content: '設計', end: null });
  } finally { release.resolve(); await other.close(); }
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-007
test('プリセットの複数行を保存・取消し、別端末との競合で下書きを保つ', async ({ page, browser }) => {
  const owner = 'preset-dialog';
  await open(page, owner);
  const edit = page.getByRole('button', { name: 'プリセットを編集' });
  async function openEditor() {
    if (!await edit.isVisible()) await page.locator('#picker [data-mode="presets"]').click();
    await edit.click();
  }
  await openEditor();
  const input = page.locator('#presets-text');
  await input.fill('設計\nレビュー');
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/operations', async route => {
    const response = await route.fetch();
    reached.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await page.locator('#presets-save').click();
  await reached.promise;
  try {
    await expect(input).toBeDisabled();
    await expect(page.locator('#presets-cancel')).toHaveText('閉じる');
    await expect(page.locator('#presets-dialog .dialog-status')).toContainText('この編集ダイアログは閉じられます');
  }
  finally { release.resolve(); }
  await expect(page.locator('#presets-dialog')).toBeHidden();
  await expect(edit).toBeFocused();
  await page.unroute('**/api/operations');
  await page.reload();
  await expect(page.locator('#start')).toBeEnabled();
  await openEditor();
  await expect(input).toHaveValue('設計\nレビュー');
  await input.fill('取消');
  await page.locator('#presets-cancel').click();
  expect(await state(page)).toMatchObject({ version: 1, presets: ['設計', 'レビュー'] });
  await openEditor();
  await input.fill('後着の下書き');
  const other = await browser.newContext();
  try {
    const peer = await other.newPage();
    await open(peer, owner);
    await action(peer, { kind: 'presets', lines: ['別端末の確定値'] });
    await submit(page, page.locator('#presets-save'), 409);
    await expect(page.locator('#presets-dialog .dialog-status')).toContainText('先に確定');
    await expect(input).toHaveValue('後着の下書き');
    expect(await state(peer)).toMatchObject({ version: 2, presets: ['別端末の確定値'] });
  } finally { await other.close(); }
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-003
test('別タブの保存待ちに試みた変更が未送信なら明示して下書きを保つ', async ({ page, context }) => {
  await open(page, 'shared-pending');
  const peer = await context.newPage();
  await open(peer, 'shared-pending');
  await peer.locator('#content').fill('こちらの下書き');
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/operations', async route => {
    reached.resolve();
    await release.promise;
    await route.continue();
  });
  let peerWrites = 0;
  peer.on('request', request => { if (request.url().endsWith('/api/operations')) peerWrites++; });
  try {
    await page.locator('#start').click();
    await reached.promise;
    await peer.locator('#start').click();
    await expect.poll(() => peer.evaluate(async () => (await navigator.locks.query()).pending?.length)).toBe(1);
  } finally { release.resolve(); }
  await expect(peer.locator('#message')).toContainText('今回の変更は送信していません');
  await expect(peer.locator('#phase')).toHaveText('計測中');
  await expect(peer.locator('#content')).toHaveValue('こちらの下書き');
  expect(peerWrites).toBe(0);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('保存成功後のキー消去に失敗しても確定を示し、再照合で消去する', async ({ page }) => {
  await open(page, 'cleanup-after-write');
  await page.evaluate(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key: string) {
      if (key.startsWith('switchlog:pending:')) {
        Storage.prototype.removeItem = remove;
        throw new DOMException('消去不能', 'SecurityError');
      }
      remove.call(this, key);
    };
  });
  let writes = 0;
  page.on('request', request => { if (request.url().endsWith('/api/operations')) writes++; });
  await page.locator('#content').fill('確定する作業');
  await submit(page, page.locator('#start'));
  await expect(page.locator('#message')).toContainText('保存しました');
  await expect(page.locator('#content')).toHaveValue('');
  await expect(page.locator('#retry')).toHaveText('再照合');
  await page.locator('#retry').click();
  await expect(page.locator('#interrupt')).toBeEnabled();
  expect(await pendingKeys(page)).toEqual([]);
  expect(writes).toBe(1);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('変更を試みた時の照合が期限切れなら、今回の未送信と前回の結果不明を両方伝える', async ({ page }) => {
  await open(page, 'expired-before-submit');
  await page.locator('#content').fill('次に送る作業');
  await page.evaluate(async () => {
    const owner = (await fetch('/api/state')).headers.get('X-Switchlog-Account');
    localStorage.setItem('switchlog:pending:' + owner + ':old', '');
  });
  await page.route('**/api/operations/resolve', route => route.fulfill({ status: 200,
    headers: { 'X-Switchlog-Account': route.request().headers()['x-switchlog-account'] },
    json: { success: true, data: { outcome: 'expired' }, error: null } }));
  let writes = 0;
  page.on('request', request => { if (request.url().endsWith('/api/operations')) writes++; });
  await page.locator('#start').click();
  await expect(page.locator('#message')).toContainText('今回の変更は送信していません');
  await expect(page.locator('#message')).toContainText('前回の操作結果は不明');
  await expect(page.locator('#content')).toHaveValue('次に送る作業');
  await expect(page.locator('#start')).toBeEnabled();
  expect(await pendingKeys(page)).toEqual([]);
  expect(writes).toBe(0);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-003
test('履歴の競合直後に取得が切れても、復旧後に未反映と下書きを表示する', async ({ page }) => {
  await open(page, 'conflict-offline');
  await action(page, { kind: 'add', content: '元の記録', start: morning - minute, end: morning }, 'original');
  await refresh(page);
  await record(page, 'original').click();
  await page.locator('#edit-content').fill('後着の編集');
  await action(page, { kind: 'presets', lines: ['別端末の保存'] });
  await page.route('**/api/state', route => route.abort());
  await submit(page, page.locator('#edit-save'), 409);
  await expect(page.locator('#editor-dialog')).toBeHidden();
  await page.unroute('**/api/state');
  await page.locator('#retry').click();
  await expect(page.locator('#edit-notice')).toContainText('今回の変更は未反映');
  await expect(page.locator('#edit-content')).toHaveValue('後着の編集');
  expect((await state(page)).rows[0].content).toBe('元の記録');
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('初回取得で端末の保存領域を読めないときは原因を案内し、再取得で再開する', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    configurable: true, get() { throw new DOMException('読み取り不能', 'SecurityError'); },
  }));
  await open(page, 'unreadable-storage');
  await expect(page.locator('#message')).toContainText('ブラウザーの保存設定');
  await expect(page.locator('#start')).toBeDisabled();
  await page.evaluate(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: sessionStorage });
  });
  await page.locator('#retry').click();
  await expect(page.locator('#start')).toBeEnabled();
  await expect(page.locator('#notice')).toBeHidden();
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('期限切れを受けた直後の通信断と、別の控えの照合結果を両方伝える', async ({ page }) => {
  await open(page, 'expired-then-offline');
  const prefix = await page.evaluate(async () => {
    const owner = (await fetch('/api/state')).headers.get('X-Switchlog-Account');
    const prefix = 'switchlog:pending:' + owner + ':';
    localStorage.setItem(prefix + 'expired', '');
    return prefix;
  });
  await page.route('**/api/operations/resolve', route => {
    const outcome = route.request().postDataJSON().opId;
    return route.fulfill({ status: 200, headers: { 'X-Switchlog-Account': route.request().headers()['x-switchlog-account'] },
      json: { success: true, data: { outcome }, error: null } });
  });
  await page.route('**/api/state', route => route.abort());
  await page.locator('#start').click();
  const notice = page.locator('#message');
  await expect(notice).toContainText('今回の変更は送信していません');
  await expect(notice).toContainText('前回の操作結果は不明');
  await expect(notice).toContainText('再取得');
  expect(await pendingKeys(page)).toEqual([prefix + 'expired']);
  await page.evaluate(prefix => {
    localStorage.removeItem(prefix + 'expired');
    localStorage.setItem(prefix + 'applied', '');
    localStorage.setItem(prefix + 'unapplied', '');
  }, prefix);
  await page.unroute('**/api/state');
  await page.locator('#retry').click();
  await expect(page.locator('#start')).toBeEnabled();
  for (const result of ['未反映', '反映済み', '結果不明']) await expect(notice).toContainText(result);
  expect(await pendingKeys(page)).toEqual([]);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('保存直前に端末のキーを一度だけ読めなくても、回復後に未送信と再操作を案内する', async ({ page }) => {
  await open(page, 'storage-before-submit');
  await page.locator('#content').fill('保存をやり直す作業');
  await page.evaluate(() => {
    const storage = localStorage;
    Object.defineProperty(window, 'localStorage', { configurable: true, get() {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
      throw new DOMException('読み取り不能', 'SecurityError');
    } });
  });
  let writes = 0;
  page.on('request', request => { if (request.url().endsWith('/api/operations')) writes++; });
  await page.locator('#start').click();
  await expect(page.locator('#start')).toBeEnabled();
  await expect(page.locator('#message')).toContainText('今回の変更は送信していません');
  await expect(page.locator('#content')).toHaveValue('保存をやり直す作業');
  expect(writes).toBe(0);
  await submit(page, page.locator('#start'));
  await expect(page.locator('#active-content')).toHaveText('保存をやり直す作業');
  expect(writes).toBe(1);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('反映済みを受けてからの通信断は、同じ操作の確定結果で編集を完了する', async ({ page }) => {
  await open(page, 'known-receipt-recovery');
  await action(page, { kind: 'add', start: morning - minute, end: morning, content: '初稿' }, 'target');
  await refresh(page);
  await record(page, 'target').click();
  await page.locator('#edit-content').fill('修正済み');
  let writes = 0;
  let lookups = 0;
  await page.route('**/api/operations', async route => {
    writes++;
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await page.route('**/api/operations/resolve', async route => {
    lookups++;
    if (lookups === 1) await route.fulfill({ response: await route.fetch() });
    else await route.fulfill({ headers: { 'X-Switchlog-Account': route.request().headers()['x-switchlog-account'] },
      json: { success: true, data: { outcome: 'expired' }, error: null } });
  });
  await page.route('**/api/state', route => route.abort());
  await page.locator('#edit-save').click();
  await expect(page.locator('#message')).toContainText('反映済み');
  await expect(page.locator('#editor-dialog')).toBeHidden();
  const [key] = await pendingKeys(page);
  expect(key).toBeTruthy();
  await page.evaluate(key => localStorage.removeItem(key), key);
  await page.unroute('**/api/state');
  await page.locator('#retry').click();
  await expect(record(page, 'target')).toBeFocused();
  await expect(record(page, 'target')).toContainText('修正済み');
  await expect(page.locator('#editor-dialog')).toBeHidden();
  await expect(page.locator('#message')).not.toContainText('結果不明');
  expect(writes).toBe(1);
  expect(lookups).toBe(1);
});
