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
  try { await expect(input).toBeDisabled(); }
  finally { release.resolve(); }
  await expect(page.locator('#presets-dialog')).toBeHidden();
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
