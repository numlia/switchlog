import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';
import type { Action } from '../time-tracking/domain/tracking.ts';
import type { Command } from '../time-tracking/usecases/log.ts';
import { test, expect } from '@playwright/test';
import { origin, minute, at, morning, headers, open, state, action, refresh, record, save, timerClick, pendingKeys, holdStateResponse } from './browser-helpers.ts';

import { firstFrame, startupCases } from './theme-scenarios.ts';

declare global {
  interface Window {
    waitForReadBody(): Promise<void>;
  }
}

/** @see ../docs/testing/perspectives/scripts/assets-test.md */
// Case: TC-001
test('pwa TC-001 ブラウザがSwitchlogを単独ウィンドウで起動するアプリとして認識する', async ({ playwright }) => {
  const profile = await playwright.chromium.launchPersistentContext('', { channel: 'chromium' });
  try {
    const page = profile.pages()[0];
    await open(page, 'pwa');
    await expect(page).toHaveTitle('Switchlog');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('crossorigin', 'use-credentials');
    const cdp = await profile.newCDPSession(page);
    const { manifest, errors } = await cdp.send('Page.getAppManifest');
    expect(errors).toEqual([]);
    expect(manifest).toMatchObject({ name: 'Switchlog', display: 'kStandalone', startUrl: origin + '/', scope: origin + '/' });
    assert.ok(manifest.icons);
    const sizes = await page.evaluate(async icons => Promise.all(icons.map(async icon => {
      const image = new Image();
      image.src = icon.url;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    })), manifest.icons);
    expect(sizes).toEqual(expect.arrayContaining([[192, 192], [512, 512]]));
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    expect(installabilityErrors).toEqual([]);
  } finally { await profile.close(); }
});

/** @see ../docs/testing/perspectives/scripts/assets-test.md */
// Case: TC-001
test('standalone TC-001 埋め込みでは履歴を取得せずに単独表示を案内する', async ({ page }) => {
  const applicationRequests: string[] = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/app.mjs' || pathname.startsWith('/api/')) applicationRequests.push(pathname);
  });
  await page.route(origin + '/', async route => {
    const response = await route.fetch();
    const headers = response.headers();
    delete headers['content-security-policy'];
    delete headers['x-frame-options'];
    await route.fulfill({ response, headers });
  });
  await page.route('**/frame-fixture', route => route.fulfill({ contentType: 'text/html', body: '<iframe src="/"></iframe>' }));
  await page.goto(origin + '/frame-fixture');
  await expect(page.frameLocator('iframe').locator('body')).toHaveText('Switchlogは単独のタブまたはアプリで開いてください。');
  expect(applicationRequests).toEqual([]);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-001
test('timer-and-picker TC-001 呼び出しとタグの追記では計測しない', async ({ page }) => {
  await open(page, 'picker');
  await action(page, { kind: 'presets', lines: ['#案件 レビュー', 'B'] });
  await action(page, { kind: 'add', content: '#案件 下調べ', start: morning - minute, end: morning });
  await refresh(page);
  const picker = page.locator('#picker');
  await picker.getByRole('button', { name: 'プリセット', exact: true }).click();
  await picker.getByRole('button', { name: '#案件 レビュー' }).click();
  await expect(page.locator('#content')).toHaveValue('#案件 レビュー');
  await page.locator('#content').fill('連絡');
  await picker.getByRole('button', { name: 'タグ', exact: true }).click();
  await picker.getByRole('button', { name: '#案件', exact: true }).click();
  await expect(page.locator('#content')).toHaveValue('連絡 #案件');
  await picker.getByRole('button', { name: 'タグ', exact: true }).click();
  await picker.getByRole('button', { name: '#案件', exact: true }).click();
  await expect(page.locator('#content')).toHaveValue('連絡 #案件');
  await page.locator('#content').dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  expect((await state(page)).version).toBe(2);
  await timerClick(page, '#start');
  const saved = await state(page);
  expect(saved.rows.at(-1)?.content).toBe('連絡 #案件');
  expect(saved.presets).toEqual(['#案件 レビュー', 'B']);
  await picker.getByRole('button', { name: '最近' }).click();
  await picker.getByRole('button', { name: '#案件 下調べ', exact: true }).click();
  await expect(page.locator('#content')).toHaveValue('#案件 下調べ');
  expect((await state(page)).version).toBe(3);
});
/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-002
test('timer-and-picker TC-002 本人の別端末で20分から復帰', async ({ page, browser }) => {
  const owner = 'two-devices';
  await open(page, owner);
  await page.fill('#content', '#設計 A');
  await timerClick(page, '#start');
  await page.context().setExtraHTTPHeaders(headers(owner, morning + 20 * minute));
  await timerClick(page, '#interrupt');
  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await second.clock.install({ time: morning });
    await second.clock.pauseAt(morning + minute);
    await open(second, owner, morning + 35 * minute);
    await expect(second.locator('#elapsed')).toHaveText('00:15:00');
    await expect(second.locator('#resume')).toHaveText('#設計 Aに戻る');
    await timerClick(second, '#resume');
    await expect(second.locator('#elapsed')).toHaveText('00:20:00');
    await page.context().setExtraHTTPHeaders(headers(owner, morning + 60 * minute));
    await refresh(page);
    await expect(page.locator('#active-content')).toHaveText('#設計 A');
    await timerClick(page, '#stop');
    const saved = await state(page);
    expect(saved.rows.map(r => ((r.end ?? assert.fail()) - r.start) / minute)).toEqual([20, 15, 25]);
    await record(page, saved.rows[1].id).click();
    await page.fill('#edit-content', '連絡');
    await save(page);
    await expect(page.locator('#groups li')).toHaveText(['#設計45分', 'タグなし15分']);
    await expect(page.locator('#total')).toHaveText('1時間');
  } finally { await other.close(); }
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-002
test('live-rows TC-002 計測の目印が記録と加算先に付き、割り込み・復帰・終了に追従する', async ({ page }) => {
  const owner = 'live-rows';
  await open(page, owner);
  await action(page, { kind: 'add', content: '#紙 #本', start: morning - 2 * minute, end: morning - minute }, 'finished');
  await action(page, { kind: 'add', content: '#本', start: morning - minute, end: morning });
  await action(page, { kind: 'start', content: '#本 #紙' }, 'running');
  await page.context().setExtraHTTPHeaders(headers(owner, morning + minute));
  await refresh(page);
  const recordPhase = page.locator('#timeline .row-phase:not(:empty)');
  const groupPhase = page.locator('#groups .row-phase:not(:empty)');
  const combined = page.locator('#groups li').filter({ hasText: '#紙 #本' });
  await expect(recordPhase).toHaveText(['計測中']);
  await expect(record(page, 'running')).toHaveAccessibleName(/計測中/u);
  await expect(groupPhase).toHaveText(['計測中']);
  await expect(combined).toContainText('計測中');
  await page.selectOption('#history-order', 'desc');
  await expect(page.locator('#timeline .record').first()).toHaveAccessibleName(/計測中/u);

  const ringStyle = (el: Element) => {
    const ring = getComputedStyle(el, '::after');
    return [ring.animationName, ring.animationDuration, ring.animationIterationCount];
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const phase of [recordPhase, groupPhase]) {
    expect(await phase.evaluate(ringStyle)).toEqual(['live-ring', '1s', 'infinite']);
  }
  const originalMarker = await groupPhase.elementHandle();
  await page.context().setExtraHTTPHeaders(headers(owner, morning + 2 * minute));
  await refresh(page);
  await expect(combined.locator('strong')).toHaveText('3分');
  expect(await groupPhase.evaluate((el, original) => el === original, originalMarker)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const phase of [recordPhase, groupPhase]) {
    expect((await phase.evaluate(ringStyle))[0]).toBe('none');
    await expect(phase).toBeVisible();
  }

  await timerClick(page, '#interrupt');
  await expect(recordPhase).toHaveText(['割り込み中']);
  await expect(groupPhase).toHaveText(['割り込み中']);
  await expect(page.locator('#groups li').filter({ hasText: 'タグなし' })).toContainText('割り込み中');
  await page.context().setExtraHTTPHeaders(headers(owner, morning + 3 * minute));
  await timerClick(page, '#resume');
  await expect(recordPhase).toHaveText(['計測中']);
  await page.setViewportSize({ width: 320, height: 730 });
  await page.getByRole('button', { name: '集計へ' }).click();
  await expect(combined.getByText('計測中')).toBeVisible();
  await page.getByRole('button', { name: '計測へ' }).click();
  await page.context().setExtraHTTPHeaders(headers(owner, morning + 4 * minute));
  await timerClick(page, '#stop');
  await expect(recordPhase).toHaveCount(0);
  await expect(groupPhase).toHaveCount(0);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-003
test('past-day TC-003 過去日の固定・700px・05時送り・秒未満', async ({ page }) => {
  const owner = 'past';
  const before = at('03', '04:59:50');
  await page.setViewportSize({ width: 699, height: 800 });
  await page.clock.install({ time: before });
  await open(page, owner, before);
  await action(page, { kind: 'add', content: '昨日', start: at('01', '10:00'), end: at('01', '10:40') });
  await action(page, { kind: 'add', content: '#僅少', start: morning, end: morning + 999 });
  await refresh(page);
  await expect(page.locator('#groups')).toContainText('1秒未満');
  await expect(page.locator('#total')).toHaveText('1分未満');
  await page.click('#prev');
  await expect(page.locator('#total')).toHaveText('40分');
  await page.fill('#content', '今日の計測');
  await timerClick(page, '#start');
  await expect(page.locator('#elapsed')).toHaveText('00:00:00');
  await page.fill('#content', '次の下書き');
  await page.click('[data-tab="summary"]');
  await expect(page.locator('#history')).toBeHidden();
  await expect(page.locator('#live-phase')).toHaveText('計測中');
  await expect(page.locator('#live-phase')).toBeVisible();
  await expect(page.locator('#mobile-total')).toHaveText('40分');
  await page.setViewportSize({ width: 700, height: 800 });
  await expect(page.locator('#history')).toBeVisible();
  await expect(page.locator('#summary')).toBeVisible();
  await page.setViewportSize({ width: 699, height: 800 });
  await expect(page.locator('#history')).toBeHidden();
  await page.clock.fastForward(12_000);
  await expect(page.locator('#day')).toHaveValue('2026-12-01');
  await expect(page.locator('#total')).toHaveText('40分');
  await expect(page.locator('#content')).toHaveValue('次の下書き');
  await page.click('#today');
  await expect(page.locator('#day')).toHaveValue('2026-12-03');
  // 別のページを境目前から今日に固定して開く。同じ区間が日付をまたいで継続する。
  await page.reload();
  await expect(page.locator('#day')).toHaveValue('2026-12-02');
  await page.clock.fastForward(12_000);
  await expect(page.locator('#day')).toHaveValue('2026-12-03');
  expect((await state(page)).rows.at(-1)?.end).toBe(null);
  await expect(page.locator('#timeline .row-phase:not(:empty)')).toHaveText(['計測中']);
  await page.click('#prev');
  await expect(page.locator('#timeline .entry')).toContainText(['#僅少', '今日の計測']);
  await expect(page.locator('.panes .row-phase:not(:empty)')).toHaveCount(0);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-003
test('pane-navigation TC-003 縦にスクロールした場所から集計を開き、元の記録に戻る', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 460 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'pane-scroll');
  const rowCount = 12;
  for (let index = 0; index < rowCount; index++) {
    const end = morning - index * minute;
    await action(page, { kind: 'add', content: '#確認', start: end - minute, end });
  }
  await refresh(page);
  await page.getByRole('textbox', { name: '作業内容', exact: true }).fill('入力途中');
  const reader = page.locator('.pane-reader');
  const overview = page.getByRole('button', { name: '集計へ', exact: true });
  const calendar = page.locator('.day-controls');
  const dayBox = await calendar.boundingBox();
  const buttonBox = await overview.boundingBox();
  const timerBox = await page.locator('#timer').boundingBox();
  const history = await page.locator('#history').boundingBox();
  assert.ok(history && timerBox && buttonBox && dayBox);
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(dayBox.y);
  expect(dayBox.y + dayBox.height).toBeLessThanOrEqual(timerBox.y);
  await expect(reader).toHaveCSS('scrollbar-width', 'none');
  const scrollY = () => reader.evaluate(el => el.scrollTop);
  await page.mouse.move(100, 350);
  await page.mouse.wheel(0, 400);
  await expect.poll(scrollY).toBeGreaterThan(0);
  const before = await scrollY();
  expect(await page.locator('#timer').boundingBox()).toEqual(timerBox);
  expect(await overview.boundingBox()).toEqual(buttonBox);
  await overview.click();
  await expect(page.locator('#timer')).toBeHidden();
  expect(await reader.evaluate(el => el.getAnimations().length)).toBe(0);
  expect(await calendar.boundingBox()).toEqual(dayBox);
  expect((await page.locator('.summary-metric').boundingBox())?.y).toBe(timerBox.y);
  await expect(page.locator('#mobile-total')).toBeVisible();
  await expect(page.locator('#mobile-total')).toHaveText('12分');
  await expect(page.locator('#live-phase')).toBeHidden();
  const summary = await page.locator('#summary').boundingBox();
  assert.ok(summary);
  expect(summary.width).toBe(history.width);
  expect(summary.x).toBe(history.x);
  await expect(page.locator('#total')).toHaveText('12分');
  await expect.poll(scrollY).toBe(0);
  const back = page.getByRole('button', { name: '計測へ', exact: true });
  await expect(back).toBeFocused();
  await back.press('Enter');
  await expect(overview).toBeFocused();
  await expect.poll(scrollY).toBe(before);
  await expect(page.locator('#content')).toHaveValue('入力途中');
  await expect(page.locator('#timeline .record')).toHaveCount(rowCount);
});

/** @see ../docs/testing/perspectives/web/app-test.md */
// Case: TC-003
test('pane-motion TC-003 日付とタイトルを固定して時計と一覧を一緒に切り替える', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page, 'pane-motion');
  for (const destination of ['summary', 'history']) {
    const frames = await page.evaluate(destination => {
      const element = (selector: string) => {
        const item = document.querySelector<HTMLElement>(selector);
        if (!item) throw new Error(selector);
        return item;
      };
      const position = (selector: string) => element(selector).getBoundingClientRect();
      const fixed = () => [position('.mode-switch').toJSON(), position('.day-controls').toJSON()];
      const before = fixed();
      element(`[data-tab="${destination}"]`).click();
      const offsets = [destination === 'summary' ? '.summary-metric' : '#timer', '.pane-reader'].map(selector => {
        const [entry] = element(selector).getAnimations();
        entry.pause();
        const duration = entry.effect?.getTiming().duration;
        if (typeof duration !== 'number') throw new Error('アニメーション時間を取得できません');
        entry.currentTime = duration / 2;
        const during = position(selector);
        entry.finish();
        return during.x - position(selector).x;
      });
      return { before, after: fixed(), offsets };
    }, destination);
    expect(frames.after).toEqual(frames.before);
    expect(frames.offsets[0] * (destination === 'summary' ? 1 : -1)).toBeGreaterThan(1);
    expect(frames.offsets[0]).toBeCloseTo(frames.offsets[1]);
  }
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-003
test('history-dialog TC-003 連動・隙間・追加と戻り先', async ({ page }) => {
  await open(page, 'edit-history', at('02', '12:00'));
  const seed = async (time: string, act: Action, id: string) => {
    await page.context().setExtraHTTPHeaders(headers('edit-history', at('01', time)));
    await action(page, act, id);
  };
  await seed('10:20', { kind: 'start', content: '#設計' }, 'zero');
  await seed('10:20', { kind: 'interrupt' }, 'break');
  await seed('10:35', { kind: 'return' }, 'work');
  await seed('11:00', { kind: 'stop' }, 'stop');
  await page.context().setExtraHTTPHeaders(headers('edit-history', at('02', '12:00')));
  await refresh(page);
  await page.click('#prev');
  await expect(page.locator('#total')).toHaveText('40分');
  await record(page, 'break').click();
  const link = page.locator('#edit-link');
  await expect(link).toBeChecked();
  await expect(link).toHaveAccessibleName('次の記録（10:35〜11:00）の開始も一緒に変更する');
  await page.getByRole('button', { name: '終了を次の5分目盛りへ' }).click();
  await expect(page.locator('#edit-preview')).toContainText('10:35 → 2026-12-01 10:40');
  await save(page);
  await expect(record(page, 'break')).toBeFocused();
  await expect(page.locator('#total')).toHaveText('40分');
  await record(page, 'work').click();
  await expect(link).toHaveAccessibleName('前の記録（10:20〜10:40）の終了も一緒に変更する');
  await page.fill('#edit-start-time', '10:20');
  await expect(page.locator('#edit-error')).toHaveText('前の記録の終了が開始と同じ時刻になります。この記録だけを移すには、チェックを外してください。');
  await page.click('#edit-cancel');
  await record(page, 'break').click();
  await page.uncheck('#edit-link');
  await page.fill('#edit-end-time', '10:35');
  await save(page);
  await expect(page.locator('#total')).toHaveText('35分');
  await page.click('#add');
  await expect(link).toBeHidden();
  await page.fill('#edit-content', '連絡');
  await page.fill('#edit-start-time', '10:35');
  await page.fill('#edit-end-time', '10:40');
  await save(page);
  const added = (await state(page)).rows.find(r => r.content === '連絡');
  assert.ok(added);
  await expect(record(page, added.id)).toBeFocused();
  await expect(page.locator('#total')).toHaveText('40分');
  await record(page, added.id).click();
  await expect(link).toHaveAccessibleName('前の記録（10:20〜10:35）の終了と次の記録（10:40〜11:00）の開始も一緒に変更する');
  await page.fill('#edit-start-date', '2026-12-02');
  await expect(page.locator('#edit-error')).toHaveText('終了は開始より後の時刻にしてください。');
  await page.fill('#edit-end-date', '2026-12-02');
  await expect(page.locator('#edit-error')).toHaveText('次の記録の開始が終了より後になります。この記録だけを移すには、チェックを外してください。');
  await link.uncheck();
  await expect(page.locator('#edit-error')).toBeEmpty();
  await save(page);
  await expect(page.locator('#history')).toBeFocused();
  await expect(page.locator('#total')).toHaveText('35分');
});
/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-004
test('history-dialog TC-004 空欄・保存失敗・取消・秒保持', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 730 });
  const owner = 'edit-precision';
  await open(page, owner, morning);
  const start = morning - 60_000 + 174;
  await action(page, { kind: 'add', content: '確認', start, end: start + 40_000 }, 'forty');
  await refresh(page);
  await record(page, 'forty').click();
  const dialog = page.locator('#editor-dialog');
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.fill('#edit-content', '　');
  await page.click('#edit-save');
  await expect(page.locator('#edit-error')).toContainText('入力');
  await page.click('#edit-cancel');
  await expect(record(page, 'forty')).toBeFocused();
  await page.click('#add');
  await page.keyboard.press('Escape');
  await expect(page.locator('#add')).toBeFocused();
  await record(page, 'forty').click();
  await page.fill('#edit-content', '#確認 新しいラベル');
  await page.route('**/api/operations', route => route.abort());
  await page.click('#edit-save');
  await expect(page.locator('#edit-notice')).toContainText('未反映');
  await expect(page.locator('#edit-content')).toHaveValue('#確認 新しいラベル');
  expect((await state(page)).rows[0].content).toBe('確認');
  await page.unroute('**/api/operations');
  await save(page);
  const current = await state(page);
  expect(current.rows[0]).toMatchObject({ start, end: start + 40_000 });
  expect(current.recent[0]).toBe('#確認 新しいラベル');
  await page.fill('#content', '設計');
  await timerClick(page, '#start');
  await page.context().setExtraHTTPHeaders(headers(owner, morning + minute));
  await refresh(page);
  const active = (await state(page)).rows.at(-1);
  assert.ok(active);
  await record(page, active.id).click();
  await expect(page.getByLabel('開始時刻', { exact: true })).toBeVisible();
  await expect(page.getByLabel('終了時刻', { exact: true })).toBeHidden();
  await page.fill('#edit-content', '　');
  await page.click('#edit-save');
  await expect(page.locator('#edit-error')).toContainText('入力');
  await page.click('#edit-cancel');
  await timerClick(page, '#interrupt');
  await page.context().setExtraHTTPHeaders(headers(owner, morning + 2 * minute));
  await refresh(page);
  const pause = (await state(page)).rows.at(-1);
  assert.ok(pause);
  await record(page, pause.id).click();
  await page.fill('#edit-content', '電話');
  const req = page.waitForRequest(r => r.url().endsWith('/api/operations'));
  await save(page);
  expect((await req).postDataJSON().action).toEqual({ kind: 'edit', id: pause.id, content: '電話', link: false });
  await record(page, pause.id).click();
  await page.fill('#edit-content', '');
  await save(page);
  await expect(page.locator('#resume')).toHaveText('設計に戻る');
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-004
test('history-dialog TC-004 計測を続けたまま開始を直して再読み込みする', async ({ page }) => {
  const owner = 'active-start';
  await open(page, owner);
  await action(page, { kind: 'add', content: '前の作業', start: at('02', '09:30'), end: at('02', '09:40') }, 'previous');
  await action(page, { kind: 'start', content: '#作業' }, 'ongoing');
  await page.context().setExtraHTTPHeaders(headers(owner, at('02', '10:07')));
  await refresh(page);
  const original = await state(page);
  await record(page, 'ongoing').click();
  await page.fill('#edit-start-time', '09:35');
  await page.click('#edit-save');
  await expect(page.locator('#edit-error')).toContainText('重なって');
  await page.fill('#edit-start-time', '10:15');
  await page.click('#edit-save');
  await expect(page.locator('#edit-error')).toContainText('未来');
  expect(await state(page)).toEqual(original);
  await page.fill('#edit-start-time', '09:45');
  await save(page);
  await page.reload();
  await expect(page.locator('#elapsed')).toHaveText(/^00:22:/);
  await expect(page.locator('#total')).toHaveText('32分');
  const corrected = await state(page);
  expect(corrected.rows).toEqual([original.rows[0], { ...original.rows[1], start: at('02', '09:45') }]);
  await timerClick(page, '#stop');
  expect((await state(page)).rows[1].end).toBe(at('02', '10:07'));
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-004
test('history-dialog TC-004 背景クリックで削除確認と編集を一段ずつ取り消す', async ({ page }) => {
  await open(page, 'editor-backdrop');
  await action(page, { kind: 'add', content: '元の記録', start: morning - minute, end: morning }, 'original');
  await refresh(page);
  const original = await state(page);
  const row = record(page, 'original');
  const dialog = page.locator('#editor-dialog');
  await row.click();
  await page.fill('#edit-content', '未保存の変更');

  const bounds = await dialog.boundingBox();
  assert.ok(bounds);
  const centerX = bounds.x + bounds.width / 2;
  await page.mouse.click(centerX, bounds.y + 5);
  await expect(dialog).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(centerX, 1);
  await page.mouse.up();
  await expect(dialog).toBeVisible();

  await page.click('#edit-delete');
  await page.mouse.click(centerX, 1);
  await expect(page.locator('#edit-delete')).toBeFocused();
  await expect(page.locator('#edit-content')).toHaveValue('未保存の変更');
  await page.mouse.click(centerX, 1);
  await expect(dialog).toBeHidden();
  await expect(row).toBeFocused();
  await row.click();
  await expect(page.locator('#edit-content')).toHaveValue('元の記録');
  expect(await state(page)).toEqual(original);
});

test.describe('スマートフォンでの記録追加', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 730 } });

  /** @see ../docs/testing/perspectives/web/editor-test.md */
  // Case: TC-004
  test('history-dialog TC-004 背景をタップすると追加を取り消す', async ({ page }) => {
    await open(page, 'add-backdrop');
    const original = await state(page);
    await page.locator('#add').tap();
    await page.fill('#edit-content', '追加の下書き');
    await page.touchscreen.tap(160, 1);
    await expect(page.locator('#editor-dialog')).toBeHidden();
    await expect(page.locator('#add')).toBeFocused();
    expect(await state(page)).toEqual(original);
  });
});

/** @see ../docs/testing/perspectives/web/editor-test.md */
// Case: TC-004
test('history-dialog TC-004 終了済みの無名作業は時刻だけ直して再読できる', async ({ page }) => {
  const owner = 'unnamed-edit';
  await open(page, owner, at('02', '09:00'));
  await action(page, { kind: 'start', content: '' }, 'blank');
  await page.context().setExtraHTTPHeaders(headers(owner, at('02', '09:10')));
  await action(page, { kind: 'stop' });
  await refresh(page);
  await record(page, 'blank').click();
  await expect(page.locator('#edit-content')).toHaveValue('');
  await page.fill('#edit-start-time', '09:05');
  await save(page);
  await page.reload();
  await expect(record(page, 'blank')).toContainText('作業内容なし');
  await expect(page.locator('#total')).toHaveText('5分');
  expect((await state(page)).rows).toEqual([{ id: 'blank', kind: 'task', content: '', start: at('02', '09:05'), end: at('02', '09:10') }]);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-001
test('session-recovery TC-001 初回・取得失敗・壊れた状態', async ({ page }) => {
  await open(page, 'unavailable');
  await expect(page.locator('#no-records')).toBeVisible();
  await page.route('**/api/state', route => route.abort());
  await page.reload();
  await expect(page.locator('#message')).toContainText('記録を取得できません');
  await expect(page.locator('#history')).toBeHidden();
  await expect(page.locator('#start')).toBeDisabled();
  await page.unroute('**/api/state');
  await page.route('**/api/state', async route => {
    const response = await route.fetch();
    const json = await response.json();
    const active = { id: 'one', kind: 'task', content: '作業', start: morning, end: null };
    json.data.state = { ...json.data.state, rows: [active, { ...active, id: 'two' }], lastBoundary: morning };
    await route.fulfill({ response, json });
  });
  await page.click('#retry');
  await expect(page.locator('#message')).toContainText('不整合');
  await expect(page.locator('#history')).toBeHidden();
  await expect(page.locator('#start')).toBeDisabled();
});

async function exact(page: Page, cmd: Command) {
  return page.evaluate(async cmd => {
    const get = await fetch('/api/state');
    const account = get.headers.get('X-Switchlog-Account');
    if (!account) throw new Error('本人識別値がありません');
    const response = await fetch('/api/operations', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Switchlog-Account': account },
      body: JSON.stringify(cmd),
    });
    return { status: response.status, json: await response.json<{ error: string | null }>() };
  }, cmd);
}
/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-001
test('session-recovery TC-001 低速GETが次の定期取得をまたぐ', async ({ page }) => {
  await page.clock.install({ time: morning });
  await page.context().setExtraHTTPHeaders(headers('slow-first-read', morning));
  const first = Promise.withResolvers<void>(), following = Promise.withResolvers<void>();
  const firstBody = Promise.withResolvers<void>(), nextBody = Promise.withResolvers<void>();
  let reads = 0;
  await page.exposeFunction('waitForReadBody', () => {
    const initial = ++reads === 1;
    (initial ? firstBody : nextBody).resolve();
    return (initial ? first : following).promise;
  });
  await page.addInitScript(() => {
    const decode = Response.prototype.json;
    Response.prototype.json = async function () {
      const body = await decode.call(this);
      if (this.url.endsWith('/api/state')) {
        await window.waitForReadBody();
      }
      return body;
    };
  });
  try {
    await page.goto(origin);
    await firstBody.promise;
    await page.clock.fastForward(16_000);
    await nextBody.promise;
    first.resolve();
    await expect(page.locator('#phase')).toHaveText('未計測');
    await page.fill('#content', '入力可能');
    await expect(page.locator('#start')).toBeEnabled();
  } finally { first.resolve(); following.resolve(); }
});
/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
for (const firstOwner of ['旧本人', '新本人']) {
  test('session-recovery TC-002 初回取得は' + firstOwner + 'の応答が先着', async ({ page, request }) => {
    const order = firstOwner === '旧本人' ? 'old-first' : 'new-first';
    const first = { owner: 'initial-' + order, content: '最初に取得した作業' };
    const second = { owner: 'next-' + order, content: '切り替え先の作業' };
    const nextReached = Promise.withResolvers<void>(), nextRelease = Promise.withResolvers<void>();
    for (const { owner, content } of [first, second]) {
      const identity = headers(owner, morning);
      const get = await request.get(origin + '/api/state', { headers: identity });
      const saved = await request.post(origin + '/api/operations', {
        headers: { ...identity, Origin: origin, 'X-Switchlog-Account': get.headers()['x-switchlog-account'] },
        data: { opId: 'start', baseVersion: 0, action: { kind: 'start', content } },
      });
      expect(saved.status()).toBe(200);
    }
    const initial = await holdStateResponse(page, true);
    const reads: string[] = [];
    await page.route('**/api/state', async route => {
      const owner = route.request().headers()['x-test-owner'];
      reads.push(owner);
      if (owner === second.owner) {
        nextReached.resolve();
        await nextRelease.promise;
      }
      await route.continue();
    });
    try {
      await page.context().setExtraHTTPHeaders(headers(first.owner, morning));
      await page.goto(origin);
      await initial.reached;
      await page.context().setExtraHTTPHeaders(headers(second.owner, morning));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await nextReached.promise;
      if (firstOwner === '旧本人') {
        initial.release();
        await expect(page.locator('#active-content')).toHaveText(first.content);
        await page.fill('#content', '旧本人の下書き');
        nextRelease.resolve();
        await expect(page.locator('#active-content')).toHaveText(second.content);
        await expect(page.locator('#content')).toHaveValue('');
      } else {
        nextRelease.resolve();
        await expect(page.locator('#active-content')).toHaveText(second.content);
        await page.fill('#content', '新本人の下書き');
        initial.release();
        await initial.delivered;
        await expect(page.locator('#active-content')).toHaveText(second.content);
        await expect(page.locator('#content')).toHaveValue('新本人の下書き');
      }
      expect(reads).toEqual([first.owner, second.owner]);
    } finally { nextRelease.resolve(); initial.release(); }
  });
}
/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('session-recovery TC-002 本人切り替え後に旧GETが届く', async ({ page }) => {
  await open(page, 'before-switch');
  await action(page, { kind: 'start', content: '旧本人の作業' }, 'old');
  await refresh(page);
  await expect(page.locator('#active-content')).toHaveText('旧本人の作業');
  const held = await holdStateResponse(page);
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await held.reached;
    await page.context().setExtraHTTPHeaders(headers('after-switch', morning));
    await refresh(page);
    await expect(page.locator('#phase')).toHaveText('未計測');
    await page.fill('#content', '新本人の下書き');
    held.release();
    await held.delivered;
    await expect(page.locator('#phase')).toHaveText('未計測');
    await expect(page.locator('#content')).toHaveValue('新本人の下書き');
    await expect(page.locator('#active-content')).toBeHidden();
  } finally { held.release(); }
});
/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('session-recovery TC-002 照合期限が過ぎても最新の記録を表示し、古い操作を再送しない', async ({ page }) => {
  await open(page, 'expired-receipt');
  await action(page, { kind: 'start', content: 'サーバーに残る作業' });
  await page.evaluate(async () => {
    const response = await fetch('/api/state');
    localStorage.setItem('switchlog:pending:' + response.headers.get('X-Switchlog-Account') + ':old', '');
  });
  await page.route('**/api/operations/resolve', async route => {
    await route.fulfill({ status: 200,
      headers: { 'X-Switchlog-Account': route.request().headers()['x-switchlog-account'] },
      json: { success: true, data: { outcome: 'expired' }, error: null } });
  });
  const sent: Command[] = [];
  page.on('request', req => { if (req.url().endsWith('/api/operations')) sent.push(req.postDataJSON()); });
  await page.reload();
  await expect(page.locator('#message')).toContainText('操作結果は不明');
  await expect(page.locator('#active-content')).toHaveText('サーバーに残る作業');
  expect(await pendingKeys(page)).toEqual([]);
  expect(sent).toEqual([]);
  await timerClick(page, '#stop');
  expect(sent).toHaveLength(1);
  expect(sent[0].opId).toMatch(/^r1\./u);
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('session-recovery TC-002 入力上限の超過を表示し、同じ画面で修正して送信できる', async ({ page }) => {
  await open(page, 'oversize-draft');
  const draft = 'あ'.repeat(1025);
  await page.fill('#content', draft);
  await page.click('#start');
  await expect(page.locator('#message')).toContainText('入力が上限を超えています');
  await expect(page.locator('#content')).toHaveValue(draft);
  expect(await pendingKeys(page)).toEqual([]);
  expect((await state(page)).version).toBe(0);
  await page.fill('#content', '修正後');
  await timerClick(page, '#start');
  expect((await state(page)).rows[0].content).toBe('修正後');
});

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
for (const applied of [true, false]) {
  test('session-recovery TC-002 ブラウザ再起動・照合の応答喪失 ' + (applied ? '反映済み' : '未反映'), async ({ playwright, browser }, info) => {
    const owner = applied ? 'won' : 'lost';
    const name = 'ダミー候補';
    const profile = info.outputPath('profile');
    const launch = () => playwright.chromium.launchPersistentContext(profile, info.project.use.launchOptions);
    let context = await launch();
    const other = await browser.newContext();
    try {
      const page = await context.newPage();
      const second = await other.newPage();
      await open(page, owner);
      await open(second, owner);
      let command: Command | undefined, concurrentStatus: number | undefined;
      await page.route('**/api/operations', async route => {
        const intercepted: Command = route.request().postDataJSON();
        command = intercepted;
        if (applied) expect((await route.fetch()).status()).toBe(200);
        concurrentStatus = (await exact(second, { ...intercepted, opId: 'other-device' })).status;
        await route.abort();
      });
      let resolution: string | undefined;
      await page.route('**/api/operations/resolve', async route => {
        resolution = (await (await route.fetch()).json()).data.outcome;
        await route.abort();
      });
      await page.locator('#picker [data-mode="presets"]').click();
      await page.getByRole('button', { name: 'プリセットを編集' }).click();
      await page.fill('#presets-text', name);
      await page.click('#presets-save');
      await expect.poll(() => resolution).toBe(applied ? 'applied' : 'unapplied');
      expect(concurrentStatus).toBe(applied ? 409 : 200);
      await expect(page.locator('#presets-save')).toBeDisabled();
      const [key] = await pendingKeys(page);
      assert.ok(command);
      expect(key.endsWith(':' + command.opId)).toBe(true);
      expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('');
      await context.close();

      context = await launch();
      const reopened = await context.newPage();
      const probes: string[] = [];
      reopened.on('request', req => { if (req.url().endsWith('/resolve')) probes.push(req.postDataJSON().opId); });
      await open(reopened, 'other-' + owner);
      await expect(reopened.locator('#phase')).toHaveText('未計測');
      expect(await pendingKeys(reopened)).toEqual([key]);
      expect(probes).toEqual([]);
      await open(reopened, owner);
      await expect(reopened.locator('#message')).toContainText(applied ? '前回の操作は反映済み' : '前回の操作は未反映');
      expect(await pendingKeys(reopened)).toEqual([]);
      expect(probes).toEqual([command.opId]);
      const settled = await state(reopened);
      expect(settled.version).toBe(1);
      expect(settled.rows).toEqual([]);
      expect(settled.presets).toEqual([name]);
      const late = await exact(second, command);
      expect(late.status).toBe(applied ? 200 : 409);
      if (!applied) expect(late.json.error).toBe('operation_unapplied');
      expect((await state(second)).version).toBe(1);
    } finally { await context.close(); await other.close(); }
  });
}
/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
test('session-recovery TC-002 操作IDの保存失敗と本人切り替え後の古い応答', async ({ page }) => {
  await open(page, 'old-owner');
  const sent: Command[] = [];
  page.on('request', req => { if (req.url().endsWith('/api/operations')) sent.push(req.postDataJSON()); });
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException('端末保存失敗', 'QuotaExceededError'); };
  });
  await page.fill('#content', '端末に残さない入力');
  await page.click('#start');
  await expect(page.locator('#message')).toContainText('操作IDを保存できません');
  await expect(page.locator('#content')).toHaveValue('端末に残さない入力');
  expect(sent).toEqual([]);
  await page.reload();
  await expect(page.locator('#phase')).toHaveText('未計測');
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/operations', async route => {
    const response = await route.fetch();
    reached.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await page.fill('#content', '旧本人の作業');
  await page.click('#start');
  await reached.promise;
  await page.context().setExtraHTTPHeaders(headers('new-owner', morning));
  await refresh(page);
  await expect(page.locator('#content')).toHaveValue('');
  const [key] = await pendingKeys(page);
  expect(key).toBeTruthy();
  release.resolve();
  await page.evaluate(key => navigator.locks.request(key, () => {}), key);
  await expect(page.locator('#phase')).toHaveText('未計測');
  await expect(page.locator('#active-content')).toBeHidden();
  expect((await state(page)).rows).toEqual([]);
  expect(await pendingKeys(page)).toHaveLength(1);
});
/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-002
for (const endpoint of ['operations', 'resolve']) {
  for (const status of [401, 412]) {
    test('session-recovery TC-002 本人確認失敗 ' + endpoint + ' ' + status, async ({ page }) => {
      const owner = 'revoked-' + endpoint + '-' + status;
      await open(page, owner);
      await action(page, { kind: 'add', content: '旧本人の記録', start: morning - minute, end: morning }, 'private-row');
      await refresh(page);
      const account = await page.evaluate(async () => (await fetch('/api/state')).headers.get('X-Switchlog-Account'));
      await page.fill('#content', '旧本人の計測下書き');
      await record(page, 'private-row').click();
      await page.fill('#edit-content', '旧本人の編集下書き');

      const reloading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      let command: Command | undefined;
      const error = status === 401 ? 'unauthenticated' : 'account_changed';
      const rejected = { status, json: { success: false, error, data: null } };
      await page.route('**/api/operations', route => {
        command = route.request().postDataJSON();
        return endpoint === 'operations' ? route.fulfill(rejected) : route.abort();
      });
      await page.route('**/api/operations/resolve', route => route.fulfill(rejected));
      await page.route('**/api/state', async route => {
        reloading.resolve();
        await release.promise;
        await route.abort();
      });
      try {
        await page.click('#edit-save');
        await reloading.promise;
        // 次の本人を特定できるまで、元の記録が開いたままにならないことを確かめる。
        await expect(page.locator('#editor-dialog')).toBeHidden();
        await expect(page.locator('#edit-content')).toHaveValue('');
        await expect(page.locator('#content')).toHaveValue('');
        await expect(page.locator('#timeline li')).toHaveCount(0);
        assert.ok(command);
        const key = 'switchlog:pending:' + account + ':' + command.opId;
        expect(await pendingKeys(page)).toEqual([key]);
        const failed = page.waitForEvent('requestfailed', request => request.url().endsWith('/api/state'));
        release.resolve();
        await failed;
        await expect(page.locator('#message')).toContainText('記録を取得できません');
        await expect(page.locator('#start')).toBeDisabled();
        await expect(page.locator('#history')).toBeHidden();
        expect(await pendingKeys(page)).toEqual([key]);
      } finally { release.resolve(); }
    });
  }
}

/** @see ../docs/testing/perspectives/web/session-test.md */
// Case: TC-003
test('session-recovery TC-003 先着した別端末の編集と古い取得応答', async ({ page, browser }) => {
  const owner = 'concurrent-edit';
  await open(page, owner);
  const seed: Action = { kind: 'add', content: '元の作業', start: morning - minute, end: morning };
  await action(page, seed, 'target');
  await refresh(page);
  await record(page, 'target').click();
  await page.fill('#edit-content', '後着の下書き');
  const second = await browser.newContext();
  const held = await holdStateResponse(page);
  try {
    const peer = await second.newPage();
    await open(peer, owner);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await held.reached;
    await record(peer, 'target').click();
    await peer.fill('#edit-content', '先着した作業');
    await save(peer);
    await refresh(page);
    await expect(record(page, 'target')).toContainText('先着した作業');
    held.release();
    await held.delivered;
    await expect(record(page, 'target')).toContainText('先着した作業');
    const revisions: number[] = [];
    page.on('request', req => { if (req.url().endsWith('/api/operations')) revisions.push(req.postDataJSON().baseVersion); });
    for (let i = 0; i < 2; i++) {
      const replied = page.waitForResponse(r => r.url().endsWith('/api/operations'));
      await page.click('#edit-save');
      expect((await replied).status()).toBe(409);
      await expect(page.locator('#edit-notice')).toContainText('先に確定');
      await expect(page.locator('#edit-content')).toHaveValue('後着の下書き');
    }
    expect(revisions).toEqual([1, 1]);
    expect((await state(page)).rows.map(r => r.content)).toEqual(['先着した作業']);
  } finally { held.release(); await second.close(); }
});

for (const scenario of startupCases) {
  /** @see ../docs/testing/perspectives/scripts/assets-test.md */
  // Case: TC-003
  test('theme-first-frame TC-003 ' + scenario.name + 'で最初のタイトルと入力欄の配色を決める', async ({ page }) => {
    await firstFrame(page, scenario);
  });
}
