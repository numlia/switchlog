import assert from 'node:assert/strict';
import type { Page, Locator, Request } from '@playwright/test';
import type { Command } from '../time-tracking/usecases/log.ts';
import { test, expect } from '@playwright/test';
import { at, morning, minute, headers, open, state, action, refresh, record, save, submit, timerClick, pendingKeys } from './browser-helpers.ts';

import * as theme from './theme-scenarios.ts';

const today = (time: string) => at('02', time);
const clock = (page: Page, owner: string, time: number) => page.context().setExtraHTTPHeaders(headers(owner, time));
const button = (where: Locator | Page, name: string) => where.getByRole('button', { name, exact: true });
const operation = '**/api/operations';
const resolution = '**/api/operations/resolve';
const added = (page: Page, id: string, content: string, start: number, end: number) => action(page, { kind: 'add', content, start, end }, id);

async function primary(page: Page, id: string, label: string) {
  const panel = page.locator('.timer-display');
  await expect(panel.locator('button:visible')).toHaveCount(1);
  const primary = panel.locator(id);
  await expect(primary).toHaveAccessibleName(label);
  const [timer, control, box] = await Promise.all([page.locator('#elapsed'), primary, panel].map(item => item.boundingBox()));
  assert.ok(timer && control && box);
  expect(timer.x + timer.width).toBeLessThanOrEqual(control.x);
  expect(control.x + control.width).toBeLessThanOrEqual(box.x + box.width);
  expect(control.y).toBeGreaterThanOrEqual(box.y);
  expect(control.y + control.height).toBeLessThanOrEqual(box.y + box.height);
  expect(control.y).toBeLessThan(timer.y + timer.height);
  expect(timer.y).toBeLessThan(control.y + control.height);
}

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-004
for (const width of [320, 699, 700]) {
  test('timer TC-004 ' + width + 'pxで無名開始・割り込み・長い作業名への復帰を時計の右で操作する', async ({ page }) => {
    const owner = 'timer-improved-' + width;
    const longName = '設計図の内容を確認する'.repeat(8) + 'A'.repeat(45);
    await page.setViewportSize({ width, height: 850 });
    await page.clock.install({ time: today('09:55') });
    await page.clock.pauseAt(morning);
    await open(page, owner);
    await primary(page, '#start', '計測開始');
    await page.fill('#content', '　');
    await timerClick(page, '#start');
    await primary(page, '#interrupt', '割り込み');
    await expect(page.locator('#commit-content')).toBeDisabled();
    await clock(page, owner, today('10:04'));
    await timerClick(page, '#interrupt');
    await page.reload();
    await primary(page, '#resume', '元の作業に戻る');
    await clock(page, owner, today('10:06'));
    await timerClick(page, '#resume');
    await primary(page, '#interrupt', '割り込み');
    const unnamed = (await state(page)).rows;
    await clock(page, owner, today('10:09'));
    await page.fill('#content', longName);
    await timerClick(page, '#commit-content');
    const named = await state(page);
    expect(named.rows).toEqual([unnamed[0], unnamed[1], { ...unnamed[2], content: longName }]);
    await expect(page.locator('#timeline .entry')).toHaveText(['作業内容なし', '割り込み', longName]);
    await expect(page.locator('#elapsed')).toHaveText('00:07:00');
    await expect(page.locator('#total')).toHaveText('9分');
    await page.fill('#content', longName);
    await expect(page.locator('#commit-content')).toBeDisabled();
    await page.fill('#content', '切替先');
    await clock(page, owner, today('10:10'));
    await timerClick(page, '#interrupt');
    await primary(page, '#resume', longName + 'に戻る');
    await clock(page, owner, today('10:11'));
    await timerClick(page, '#resume');
    await expect(page.locator('#active-content')).toHaveText(longName);
    await expect(page.locator('#content')).toHaveValue('切替先');
    await clock(page, owner, today('10:12'));
    await timerClick(page, '#commit-content');
    expect((await state(page)).rows.at(-1)?.content).toBe('切替先');
  });
}

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-004
test('timer TC-004 初回命名は元の開始時刻を保ち、古い下書きを新しい作業に適用しない', async ({ page }) => {
  const owner = 'naming-conflict';
  await page.clock.install({ time: today('09:55') });
  await page.clock.pauseAt(morning);
  await open(page, owner);
  await timerClick(page, '#start');
  const first = (await state(page)).rows[0];
  await clock(page, owner, today('10:05'));
  await page.fill('#content', '#設計 初稿');
  const cmd = await submit(page, page.locator('#commit-content'));
  expect(cmd.action).toEqual({ kind: 'edit', id: first.id, link: false, content: '#設計 初稿' });
  expect((await state(page)).rows).toEqual([{ ...first, start: morning, content: '#設計 初稿' }]);
  await expect(page.locator('#elapsed')).toHaveText('00:05:00');
  await timerClick(page, '#stop');
  await timerClick(page, '#start');
  const original = await state(page);
  await page.fill('#content', '古い下書き');
  await clock(page, owner, today('10:06'));
  await action(page, { kind: 'switch', content: '別端末の作業' }, 'other');
  await refresh(page);
  await expect(page.locator('#active-content')).toHaveText('別端末の作業');
  const rejected = await submit(page, page.locator('#commit-content'), 409);
  expect(rejected.baseVersion).toBe(original.version);
  expect(rejected.action).toEqual({ kind: 'edit', id: original.rows.at(-1)?.id, content: '古い下書き', link: false });
  expect((await state(page)).rows.at(-1)).toMatchObject({ id: 'other', content: '別端末の作業' });
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-004
for (const otherTab of [false, true]) {
  test('timer TC-004 命名の応答喪失後、' + (otherTab ? '別タブで照合して' : '手動で照合して') + '次の作業へ切り替える', async ({ page, context }) => {
    const owner = 'naming-recovery-' + otherTab;
    await open(page, owner);
    await timerClick(page, '#start');
    const first = (await state(page)).rows[0];
    const content = page.locator('#content');
    await content.fill('初稿');
    await page.route(operation, async route => {
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    });
    await page.route(resolution, route => route.abort());
    const failed = page.waitForEvent('requestfailed', request => request.url().endsWith('/resolve'));
    await button(page, '内容を保存').click();
    await failed;
    await expect(content).toHaveValue('初稿');
    if (otherTab) {
      const second = await context.newPage();
      await open(second, owner);
      await expect.poll(() => pendingKeys(second)).toEqual([]);
    }
    await page.unroute(operation);
    await page.unroute(resolution);
    await button(page, '再照合').click();
    await expect(content).toHaveValue('');
    await clock(page, owner, today('10:05'));
    await content.fill('次の作業');
    const next = await submit(page, button(page, '切り替え'));
    expect(next.baseVersion).toBe(2);
    expect(next.action).toEqual({ kind: 'switch', content: '次の作業' });
    expect((await state(page)).rows).toEqual([
      { ...first, content: '初稿', end: today('10:05') },
      { id: next.opId, kind: 'task', content: '次の作業', start: today('10:05'), end: null },
    ]);
  });
}

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-004
for (const replacement of ['送信中の下書き', '初稿']) {
  test('timer TC-004 命名の送信中に入力し直した「' + replacement + '」を保持する', async ({ page }) => {
    await open(page, replacement === '初稿' ? 'naming-reopened' : 'naming-edited');
    await timerClick(page, '#start');
    const content = page.locator('#content');
    await content.fill('初稿');
    const received = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route(operation, async route => {
      const response = await route.fetch();
      received.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    try {
      await button(page, '内容を保存').click();
      await received.promise;
      if (replacement === '初稿') await content.fill('');
      await content.fill(replacement);
    } finally { release.resolve(); }
    await expect(page.locator('#active-content')).toHaveText('初稿');
    await expect(content).toHaveValue(replacement);
    await page.unroute(operation);
    if (replacement === '初稿') await content.fill('次の作業');
    const nextContent = await content.inputValue();
    await clock(page, replacement === '初稿' ? 'naming-reopened' : 'naming-edited', morning + minute);
    const next = await submit(page, button(page, '切り替え'));
    expect(next.baseVersion).toBe(2);
    expect(next.action).toEqual({ kind: 'switch', content: nextContent });
    expect((await state(page)).rows.at(-1)?.content).toBe(nextContent);
  });
}

async function seedAdjacent(page: Page, owner: string) {
  await open(page, owner);
  await added(page, 'one', '#甲 初稿', today('09:00'), today('09:10'));
  await added(page, 'two', '#乙 再読', today('09:10'), today('09:30'));
  await refresh(page);
  await expect(page.locator('#total')).toHaveText('30分');
}

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-005
test('history-delete TC-005 元日時を確認して取り消した後、指定した1件だけを消す', async ({ page }) => {
  await seedAdjacent(page, 'confirm-history');
  const before = await state(page);
  await record(page, 'one').click();
  await page.fill('#edit-content', '未保存の値');
  await page.fill('#edit-start-time', '09:01');
  await page.click('#edit-delete');
  await expect(page.locator('#delete-content')).toHaveText('#甲 初稿');
  await expect(page.locator('#editor-original')).toHaveText('2026-12-02 09:00 〜 2026-12-02 09:10');
  await expect(page.locator('#delete-days')).toBeHidden();
  await expect(page.locator('#edit-cancel')).toBeFocused();
  await page.click('#edit-cancel');
  await expect(page.locator('#edit-delete')).toBeFocused();
  await expect(page.locator('#edit-content')).toHaveValue('未保存の値');
  await expect(page.locator('#edit-start-time')).toHaveValue('09:01');
  await expect(page.locator('#edit-link')).toBeChecked();
  expect(await state(page)).toEqual(before);
  await page.click('#edit-delete');
  const cmd = await submit(page, button(page, '削除する'));
  expect(cmd.action).toEqual({ kind: 'deleteRecord', id: 'one' });
  await expect(page.locator('#history')).toBeFocused();
  await expect(page.locator('#total')).toHaveText('20分');
  expect((await state(page)).rows).toEqual([before.rows[1]]);
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-005
for (const [owner, fromPrevious] of [['delete-previous', true], ['delete-today', false]] as const) {
  test('history-delete TC-005 ' + (fromPrevious ? '前日' : '当日') + 'から日またぎの全区間を削除する', async ({ page }) => {
    await open(page, owner);
    await added(page, 'cross', '境界', today('04:55'), today('05:05'));
    await refresh(page);
    if (fromPrevious) await page.click('#prev');
    await expect(page.locator('#total')).toHaveText('5分');
    await record(page, 'cross').click();
    await page.click('#edit-delete');
    await expect(page.locator('#delete-days')).toBeVisible();
    await expect(page.locator('#editor-original')).toHaveText('2026-12-02 04:55 〜 2026-12-02 05:05');
    await button(page, '削除する').click();
    await expect(page.locator('#no-records')).toBeVisible();
    await expect(page.locator('#total')).toHaveText('0分');
    await page.click(fromPrevious ? '#next' : '#prev');
    await expect(page.locator('#no-records')).toBeVisible();
    await expect(page.locator('#total')).toHaveText('0分');
    await page.reload();
    await expect(page.locator('#no-records')).toBeVisible();
    expect((await state(page)).rows).toEqual([]);
  });
}

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-005
test('history-delete TC-005 05時の終端と過去日まで継続中の元区間を区別する', async ({ page }) => {
  const owner = 'delete-cutoff';
  await open(page, owner, today('04:55'));
  await added(page, 'closed', '境界まで', at('01', '04:55'), at('01', '05:00'));
  await action(page, { kind: 'start', content: '' }, 'live');
  await clock(page, owner, morning);
  await refresh(page);
  for (const visibleDay of ['今日', '昨日']) {
    if (visibleDay === '昨日') await page.click('#prev');
    await record(page, 'live').click();
    await expect(page.locator('#edit-delete')).toBeHidden();
    await page.click('#edit-cancel');
  }
  await page.click('#add');
  await expect(page.locator('#edit-delete')).toBeHidden();
  await page.click('#edit-cancel');
  await page.click('#prev');
  await record(page, 'closed').click();
  await page.click('#edit-delete');
  await expect(page.locator('#delete-days')).toBeHidden();
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-005
test('history-delete TC-005 応答と初回照合を失っても手動照合で履歴へ戻れる', async ({ page }) => {
  await seedAdjacent(page, 'delete-recovery');
  await record(page, 'one').click();
  await page.click('#edit-delete');
  const sent: Command[] = [];
  const resolved: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/resolve')) resolved.push(req.postDataJSON().opId);
  });
  await page.route(operation, async route => {
    sent.push(route.request().postDataJSON());
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await page.route(resolution, route => route.abort());
  await button(page, '削除する').click();
  await expect(page.locator('#edit-retry')).toBeEnabled();
  await expect(button(page, '削除する')).toBeDisabled();
  await page.unroute(resolution);
  await page.click('#edit-retry');
  await expect(page.locator('#history')).toBeFocused();
  expect(sent).toHaveLength(1);
  expect(resolved).toEqual([sent[0].opId, sent[0].opId]);
  expect((await state(page)).rows.map(row => row.id)).toEqual(['two']);
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-005
test('history-delete TC-005 確認中に別端末が同じ行を削除しても、隣の行を消さない', async ({ page }) => {
  await seedAdjacent(page, 'delete-conflict');
  await record(page, 'one').click();
  await page.click('#edit-delete');
  const before = await action(page, { kind: 'deleteRecord', id: 'one' }, 'other');
  const stale = await submit(page, button(page, '削除する'), 409);
  expect(stale.action).toEqual({ kind: 'deleteRecord', id: 'one' });
  expect(stale.baseVersion).toBe(2);
  await expect(page.locator('#edit-notice')).toContainText('未反映');
  expect(await state(page)).toEqual(before.state);
  await expect(record(page, 'two')).toHaveCount(1);
});

async function beginDrafts(page: Page, owner: string) {
  await seedAdjacent(page, owner);
  await page.fill('#content', '計測の下書き');
  await record(page, 'one').click();
  await page.fill('#edit-content', '編集の下書き');
  await page.fill('#edit-start-time', '09:01');
  await page.uncheck('#edit-link');
  const picker = page.locator('#edit-picker');
  await button(picker, '最近').click();
  return picker;
}

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
for (const [changed, offline] of [[false, false], [true, false], [false, true], [true, true]]) {
  test('本人照会の' + (offline ? '通信断' : '503') + '後に' + (changed ? '別人の画面へ切り替える' : '同じ本人の下書きを復帰する'), async ({ page }) => {
    await beginDrafts(page, 'outage-' + changed + '-' + offline);
    await page.route('**/api/state', route => offline ? route.abort() : route.fulfill({ status: 503,
      json: { success: false, data: null, error: 'storage_unavailable' } }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('#message')).toContainText('再取得');
    await expect(page.locator('#content')).toBeHidden();
    await expect(page.locator('#editor-dialog')).toBeHidden();
    await expect(page.locator('#history')).toBeHidden();
    if (changed) await clock(page, 'new-after-outage', morning);
    await page.unroute('**/api/state');
    await page.locator('#retry').click();
    if (changed) {
      await expect(page.locator('#start')).toBeEnabled();
      await expect(page.locator('#editor-dialog')).toBeHidden();
      await expect(page.locator('#edit-content')).toHaveValue('');
      await expect(page.locator('#content')).toHaveValue('');
    } else {
      await expect(page.locator('#edit-save')).toBeEnabled();
      await expect(page.locator('#edit-content')).toHaveValue('編集の下書き');
      await expect(page.locator('#edit-start-time')).toHaveValue('09:01');
      await expect(page.locator('#content')).toHaveValue('計測の下書き');
    }
  });
}

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-003
for (const kind of ['add', 'edit'] as const) {
  test('手動照合で履歴の' + kind + 'の確定を確認したら対象行に戻る', async ({ page }) => {
    await open(page, 'confirm-' + kind, morning);
    if (kind === 'edit') {
      await added(page, 'original', '初稿', today('09:00'), today('09:10'));
      await refresh(page);
      await record(page, 'original').click();
    } else {
      await page.locator('#add').click();
      await page.fill('#edit-start-time', '09:00');
      await page.fill('#edit-end-time', '09:10');
    }
    await page.fill('#edit-content', '確定する記録');
    const sent: Command[] = [];
    await page.route(operation, async route => {
      sent.push(route.request().postDataJSON());
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    });
    await page.route(resolution, route => route.abort());
    await page.locator('#edit-save').click();
    await expect(page.locator('#edit-retry')).toBeEnabled();
    await page.unroute(resolution);
    await page.locator('#edit-retry').click();
    await expect(page.locator('#editor-dialog')).toBeHidden();
    expect(sent).toHaveLength(1);
    await expect(record(page, kind === 'edit' ? 'original' : sent[0].opId)).toBeFocused();
    expect((await state(page)).rows.map(row => row.content)).toEqual(['確定する記録']);
  });
}

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('session-recovery TC-002 保存先が503でも本人が変われば履歴と下書きを消す', async ({ page }) => {
  await beginDrafts(page, 'draft-before-outage');
  await page.route('**/api/state', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, status: 503, json: { success: false, data: null, error: 'storage_unavailable' } });
  });

  await refresh(page);
  await expect(page.locator('#edit-notice')).toContainText('記録を取得できません');
  await expect(page.locator('#editor-dialog')).toBeVisible();
  await expect(page.locator('#edit-content')).toHaveValue('編集の下書き');
  await expect(page.locator('#content')).toHaveValue('計測の下書き');
  await expect(page.locator('#edit-save')).toBeDisabled();

  await clock(page, 'draft-after-outage', morning);
  await refresh(page);
  await expect(page.locator('#editor-dialog')).toBeHidden();
  await expect(page.locator('#editor-original')).toBeEmpty();
  await expect(page.locator('#edit-content')).toHaveValue('');
  await expect(page.locator('#edit-start-time')).toHaveValue('');
  await expect(page.locator('#content')).toHaveValue('');
  await expect(page.locator('#timeline li')).toHaveCount(0);
  await expect(page.locator('#start')).toBeDisabled();
  await page.unroute('**/api/state');
  await refresh(page);
  await expect(page.locator('#start')).toBeEnabled();
  await expect(page.locator('#no-records')).toBeVisible();
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-006
test('draft TC-006 自分の候補削除後、計測と履歴の両方の下書きに同じ次版が反映される', async ({ page }) => {
  const picker = await beginDrafts(page, 'simultaneous-drafts');
  await page.locator('#edit-content').evaluate(input => {
    input.addEventListener('input', () => { input.dataset.changed = 'true'; });
  });
  const select = button(picker, '#乙 再読'), remove = button(picker, '#乙 再読を最近から削除');
  await select.focus();
  await page.keyboard.press('Tab');
  await expect(remove).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(remove).toHaveCount(0);
  await expect(button(picker, '#甲 初稿')).toBeFocused();
  expect(await page.locator('#edit-content').getAttribute('data-changed')).toBeNull();
  await expect(page.locator('#edit-content')).toHaveValue('編集の下書き');
  await expect(page.locator('#edit-start-time')).toHaveValue('09:01');
  await expect(page.locator('#edit-link')).not.toBeChecked();
  const edit = await submit(page, page.locator('#edit-save'));
  expect(edit.baseVersion).toBe(3);
  expect(edit.action).toEqual({ kind: 'edit', id: 'one', content: '編集の下書き', start: today('09:01'), link: false });
  await expect(page.locator('#editor-dialog')).toBeHidden();
  const timer = await submit(page, page.locator('#start'), 409);
  expect(timer.baseVersion).toBe(3);
  expect(timer.action).toEqual({ kind: 'start', content: '計測の下書き' });
  expect((await state(page)).rows[0]).toMatchObject({ start: today('09:01'), content: '編集の下書き' });
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-005
test('picker TC-005 手動追加で最後のタグを削除するとタブへ戻り、入力した時刻で保存できる', async ({ page }) => {
  await seedAdjacent(page, 'add-suggestions');
  await page.click('#add');
  await page.fill('#edit-content', '手動追加');
  await page.fill('#edit-start-time', '09:40');
  await page.fill('#edit-end-time', '09:50');
  const picker = page.locator('#edit-picker');
  await button(picker, 'タグ').click();
  for (const value of ['#甲', '#乙']) {
    const cmd = await submit(page, button(picker, value + 'をタグから削除'));
    expect(cmd.action).toEqual({ kind: 'forgetSuggestion', source: 'tags', value });
    await expect(button(picker, value)).toHaveCount(0);
  }
  await expect(button(picker, 'タグ')).toBeFocused();
  await expect(picker).toContainText('候補はありません');
  await save(page);
  expect((await state(page)).rows.at(-1)).toMatchObject({ content: '手動追加', start: today('09:40'), end: today('09:50') });
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-005
test('picker TC-005 最近とタグの削除を別端末で読み直し、明示的に使った候補を復元する', async ({ page, browser }) => {
  const owner = 'picker-sync';
  const peer = await browser.newPage();
  try {
    await seedAdjacent(page, owner);
    await action(page, { kind: 'presets', lines: ['#甲 初稿'] });
    await refresh(page);
    await page.fill('#content', '#甲 初稿');
    const picker = page.locator('#picker');
    await button(picker, '最近').click();
    await submit(page, button(picker, '#甲 初稿を最近から削除'));
    await button(picker, 'タグ').click();
    await expect(button(picker, '#甲')).toBeVisible();
    await submit(page, button(picker, '#甲をタグから削除'));
    await expect(page.locator('#content')).toHaveValue('#甲 初稿');
    await open(peer, owner);
    const peerPicker = peer.locator('#picker');
    await button(peerPicker, '最近').click();
    await expect(button(peerPicker, '#甲 初稿')).toHaveCount(0);
    await button(peerPicker, 'タグ').click();
    await expect(button(peerPicker, '#甲')).toHaveCount(0);
    await expect(record(peer, 'one')).toContainText('#甲 初稿');
    await expect(peer.locator('#groups')).toContainText('#甲10分');
    await button(peerPicker, 'プリセット').click();
    await expect(button(peerPicker, '#甲 初稿')).toBeVisible();
    await timerClick(page, '#start');
    await refresh(peer);
    await button(peerPicker, '最近').click();
    await button(peerPicker, '#甲 初稿').focus();
    await peer.keyboard.press('Enter');
    await expect(peer.locator('#content')).toHaveValue('#甲 初稿');
    await button(peerPicker, 'タグ').click();
    await expect(button(peerPicker, '#甲')).toBeVisible();
    expect((await state(peer)).version).toBe(6);
  } finally { await peer.close(); }
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-006
test('draft TC-006 表示版で候補を消しても、すでに古い編集を他端末の更新に上書きしない', async ({ page }) => {
  const picker = await beginDrafts(page, 'already-stale');
  await action(page, { kind: 'edit', id: 'one', content: '他端末の本文', link: false });
  await refresh(page);
  await expect(button(picker, '他端末の本文')).toBeVisible();
  const erased = await submit(page, button(picker, '#乙 再読を最近から削除'));
  expect(erased.baseVersion).toBe(3);
  const edit = await submit(page, page.locator('#edit-save'), 409);
  expect(edit.baseVersion).toBe(2);
  await expect(page.locator('#edit-notice')).toContainText('未反映');
  expect((await state(page)).rows[0].content).toBe('他端末の本文');
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-004
for (const [scenario, label] of [['applied', '本人の次版'], ['advanced', '別端末の追加更新'],
  ['resolved', '別タブで照合済み'], ['unapplied', '未反映'], ['owner', '本人変更'], ['closed', '編集取消']]) {
  test('suggestion-recovery TC-004 応答喪失後の' + label, async ({ page, context }) => {
    const owner = 'resolve-suggestion-' + scenario;
    const picker = await beginDrafts(page, owner);
    const second = await context.newPage();
    await open(second, owner);
    const probes: string[] = [];
    page.on('request', req => { if (req.url().endsWith('/resolve')) probes.push(req.postDataJSON().opId); });
    let opId: string | undefined;
    await page.route(operation, async route => {
      opId = route.request().postDataJSON().opId;
      if (scenario !== 'unapplied') expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    });
    await page.route(resolution, route => route.abort());
    await button(picker, '#乙 再読を最近から削除').click();
    await expect(page.locator('#edit-retry')).toBeEnabled();
    await expect(page.locator('#edit-save')).toBeDisabled();
    assert.ok(opId);
    expect(await page.evaluate(() => Object.entries(localStorage))).toEqual([[expect.stringContaining(opId), '']]);
    if (scenario === 'advanced') await action(second, { kind: 'edit', id: 'one', content: '他操作', link: false });
    if (scenario === 'resolved') {
      await refresh(second);
      await expect.poll(() => pendingKeys(second)).toEqual([]);
    }
    if (scenario === 'owner') {
      await clock(page, owner + '-new', morning);
      await refresh(page);
      await expect(page.locator('#editor-dialog')).toBeHidden();
      await expect(page.locator('#content')).toHaveValue('');
      expect((await state(page)).version).toBe(0);
      return;
    }
    if (scenario === 'closed') await page.click('#edit-cancel');
    await page.unroute(operation);
    await page.unroute(resolution);
    const retry = page.waitForResponse(response => response.url().endsWith('/resolve'));
    await page.click(scenario === 'closed' ? '#retry' : '#edit-retry');
    expect((await retry).status()).toBe(200);
    expect(probes).toEqual([opId, opId]);
    if (scenario === 'closed') {
      await expect(page.locator('#editor-dialog')).toBeHidden();
      const cmd = await submit(page, page.locator('#start'));
      expect(cmd.baseVersion).toBe(3);
      return;
    }
    await expect(page.locator('#edit-save')).toBeEnabled();
    if (scenario === 'unapplied') await expect(button(picker, '#乙 再読')).toBeVisible();
    if (['resolved', 'applied'].includes(scenario)) await expect(button(picker, '#甲 初稿')).toBeFocused();
    const cmd = await submit(page, page.locator('#edit-save'), scenario === 'advanced' ? 409 : 200);
    expect(cmd.baseVersion).toBe(['resolved', 'applied'].includes(scenario) ? 3 : 2);
    expect(cmd.action).toEqual({ kind: 'edit', id: 'one', content: '編集の下書き', start: today('09:01'), link: false });
    const persisted = await state(second);
    expect(persisted.rows[0].content).toBe(scenario === 'advanced' ? '他操作' : '編集の下書き');
  });
}

const historyOrder = (page: Page) => page.getByRole('combobox', { name: '記録の並び順' });
const entries = (page: Page) => page.locator('#timeline .entry');
const firstTwo = ['#先', '#後'];
async function seedOrder(page: Page, owner: string) {
  await open(page, owner, today('12:00'));
  const seconds = 15_000;
  await added(page, 'first', '#先', morning, morning + seconds);
  await added(page, 'second', '#後', morning + seconds, morning + 2 * seconds);
  await refresh(page);
  await expect(entries(page)).toHaveText(firstTwo);
}

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-006
test('history-order TC-006 同じ分の記録だけを反転し、本人・ブラウザごとに再起動後も表示順を保つ',
  async ({ playwright, browser }, info) => {
    const owner = 'order-restart';
    const profile = info.outputPath('history-profile');
    const launch = () => playwright.chromium.launchPersistentContext(profile, { viewport: { width: 320, height: 800 } });
    let context = await launch();
    const peer = await browser.newPage();
    try {
      let page = await context.newPage();
      await seedOrder(page, owner);
      const original = await state(page);
      const posts: string[] = [];
      const observe = (req: Request) => { if (req.method() === 'POST' && req.url().includes('/api/operations')) posts.push(req.url()); };
      page.on('request', observe);
      await historyOrder(page).selectOption('desc');
      await expect(entries(page)).toHaveText(firstTwo.toReversed());
      await expect(page.locator('#timeline .times')).toHaveText(['10:00 – 10:00', '10:00 – 10:00']);
      await expect(page.locator('#groups li')).toHaveText(['#先15秒', '#後15秒']);
      await expect(page.locator('#total')).toHaveText('1分未満');
      expect(original.rows.reduce((sum, row) => sum + (row.end ?? assert.fail()) - row.start, 0)).toBe(30_000);
      expect(await state(page)).toEqual(original);
      await page.click('[data-tab=summary]');
      await page.click('[data-tab=history]');
      await page.click('#prev');
      await page.click('#today');
      await expect(entries(page)).toHaveText(firstTwo.toReversed());
      await context.close();
      context = await launch();
      page = await context.newPage();
      page.on('request', observe);
      await open(page, owner, today('12:00'));
      await expect(entries(page)).toHaveText(firstTwo.toReversed());
      await expect(historyOrder(page)).toHaveValue('desc');
      await open(peer, owner, today('12:00'));
      await expect(entries(peer)).toHaveText(firstTwo);
      await historyOrder(peer).selectOption('desc');
      await historyOrder(peer).selectOption('asc');
      await added(peer, 'new', '11時の記録', today('11:00'), today('11:01'));
      await refresh(page);
      await expect(entries(page)).toHaveText(['11時の記録', '#後', '#先']);
      await clock(page, 'order-another-person', today('12:00'));
      await refresh(page);
      await expect(historyOrder(page)).toHaveValue('asc');
      await expect(entries(page)).toHaveCount(0);
      await clock(page, owner, today('12:00'));
      await refresh(page);
      await expect(historyOrder(page)).toHaveValue('desc');
      await historyOrder(page).selectOption('asc');
      await expect(entries(page)).toHaveText(['#先', '#後', '11時の記録']);
      expect(await pendingKeys(page)).toEqual([]);
      expect(posts).toEqual([]);
    } finally { await context.close(); await peer.close(); }
  });

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-006
test('history-order TC-006 表示設定の消去・不正値・読込失敗・書込失敗を計測と独立して扱う', async ({ page }) => {
  await seedOrder(page, 'order-unavailable');
  const before = await state(page);
  const key = 'switchlog:history-order:' + await page.evaluate(async () => (await fetch('/api/state')).headers.get('X-Switchlog-Account'));
  const posts: string[] = [];
  page.on('request', req => { if (req.method() === 'POST') posts.push(req.url()); });
  for (const value of [null, '壊れた設定']) {
    await historyOrder(page).selectOption('desc');
    await page.evaluate(([key, value]) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }, [key, value] as const);
    await page.reload();
    await expect(entries(page)).toHaveText(firstTwo);
    await expect(historyOrder(page)).toHaveValue('asc');
  }
  await historyOrder(page).selectOption('desc');
  await page.addInitScript(key => {
    const read = Storage.prototype.getItem, write = Storage.prototype.setItem;
    Storage.prototype.getItem = function (name) {
      if (name === key) throw new DOMException('読込を拒否', 'SecurityError');
      return read.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('書込を拒否', 'QuotaExceededError');
      return write.call(this, name, value);
    };
  }, key);
  await page.reload();
  await expect(entries(page)).toHaveText(firstTwo);
  const message = await page.locator('#message').textContent();
  await historyOrder(page).selectOption('desc');
  await expect(entries(page)).toHaveText(firstTwo.toReversed());
  await refresh(page);
  await expect(historyOrder(page)).toHaveValue('desc');
  await expect(page.locator('#history-order-notice')).toContainText('保存できません');
  expect(await page.locator('#message').textContent()).toBe(message);
  expect(await state(page)).toEqual(before);
  expect(await pendingKeys(page)).toEqual([]);
  expect(posts).toEqual([]);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-008
test('theme-dialog TC-008 配色を即時に切り替え、閉じ方にかかわらず次回に引き継ぐ', async ({ page }) => {
  await theme.dialog(page);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-009
test('theme-tracking TC-009 計測中の過去日・集計・並び順・下書きを保つ', async ({ page }) => {
  await theme.tracking(page);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-010
test('theme-width TC-010 320・699・700pxで状態とタイトルバーの操作が収まる', async ({ page }) => {
  await theme.width(page);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-011
test('theme-profile TC-011 保存した配色はブラウザーのプロファイルに属する', async ({ playwright, page }, info) => {
  await theme.profile(playwright.chromium, info.outputPath('theme-profile'), page);
});

for (const changed of [false, true]) {
  /** @see ../docs/testing/perspectives/web/app-test.md */
  // Case: TC-012
  test('theme-identity TC-012 設定中の本人再確認から' + (changed ? '別人へ切り替える' : '同じ本人へ戻る'), async ({ page }) => {
    await theme.identity(page, changed);
  });
}

for (const kind of ['editor', 'presets'] as const) {
  for (const outcome of ['draft', 'saved'] as const) {
    /** @see ../docs/testing/perspectives/web/app-test.md */
    // Case: TC-012
    test('theme-identity TC-012 ' + (kind === 'editor' ? '記録' : 'プリセット') + '編集の復旧で' +
      (outcome === 'saved' ? '設定中に完了した保存を再表示しない' : '設定を閉じてから下書きを復帰する'), async ({ page }) => {
      await theme.suspendedEditor(page, kind, outcome);
    });
  }
}

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-012
test('theme-identity TC-012 設定中にプリセット保存が競合すると、編集再開時に未反映と表示する', async ({ page }) => {
  await theme.suspendedEditor(page, 'presets', 'conflict');
});

for (const scenario of theme.startupCases.filter(s => s.fault || s.value === '' || s.value === 'DARK')) {
  /** @see ../docs/testing/perspectives/web/app-test.md */
  // Case: TC-013
  test('theme-read TC-013 ' + scenario.name + 'でライトを選び、保存内容を維持する', async ({ page }) => {
    await theme.readFailure(page, scenario);
  });
}

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-014
test('theme-write-reload TC-014 保存失敗後の再読で最後に保存した配色へ戻る', async ({ page }) => {
  await theme.writeReload(page);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-015
test('theme-write-recover TC-015 同じページで次の保存が成功すると通知が消える', async ({ page }) => {
  await theme.writeRecover(page);
});

for (const width of [360, 1040]) {
  for (const color of ['light', 'dark'] as const) {
    /** @see ../docs/testing/perspectives/web/app-test.md */
    // Case: TC-016
    test('theme-surfaces TC-016 ' + width + 'px・' + (color === 'dark' ? 'ダーク' : 'ライト') + 'で各画面の文字とフォーカスを識別できる', async ({ page }) => {
      await theme.surfaceColors(page, width, color);
    });
  }
}

async function enter(page: Page): Promise<Command> {
  const received = page.waitForResponse(response => response.url().endsWith('/api/operations'));
  await page.locator('#content').press('Enter');
  const response = await received;
  expect(response.status()).toBe(200);
  return response.request().postDataJSON();
}

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-017
for (const width of [320, 699, 700]) {
  test('composer-enter TC-017 ' + width + 'pxでEnterで開始・命名・切り替えし、切り替えを候補タブの右端に置く', async ({ page }) => {
    const owner = 'composer-enter-' + width;
    await page.setViewportSize({ width, height: 850 });
    await page.clock.install({ time: today('09:55') });
    await page.clock.pauseAt(morning);
    await open(page, owner);
    expect((await enter(page)).action).toEqual({ kind: 'start', content: '' });
    await clock(page, owner, today('10:05'));
    await page.fill('#content', '設計');
    expect((await enter(page)).action).toMatchObject({ kind: 'edit', content: '設計' });
    await expect(page.locator('#content')).toHaveValue('');
    await page.fill('#content', '設計');
    await page.locator('#content').dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await page.locator('#content').press('Enter');
    expect((await state(page)).version).toBe(2);
    await page.fill('#content', '#案件 レビュー');
    await page.locator('#content').dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    expect((await state(page)).version).toBe(2);
    const content = page.locator('#content');
    const commit = page.locator('#commit-content');
    await expect(commit).toHaveText('切り替え');
    const [input, tabs, control] = await Promise.all([content, page.locator('#picker .picker-tabs'), commit].map(item => item.boundingBox()));
    assert.ok(input && tabs && control);
    expect(control.y).toBeGreaterThanOrEqual(input.y + input.height);
    expect(control.y).toBeLessThan(tabs.y + tabs.height);
    expect(tabs.y).toBeLessThan(control.y + control.height);
    expect(tabs.x + tabs.width).toBeLessThanOrEqual(control.x);
    expect(Math.abs(control.x + control.width - (input.x + input.width))).toBeLessThanOrEqual(1);
    await clock(page, owner, today('10:10'));
    expect((await enter(page)).action).toMatchObject({ kind: 'switch', content: '#案件 レビュー' });
    const saved = await state(page);
    expect(saved.rows.map(row => row.content)).toEqual(['設計', '#案件 レビュー']);
    await expect(content).toHaveValue('');
  });
}
