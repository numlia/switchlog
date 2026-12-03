import assert from 'node:assert/strict';
import { expect, test, type BrowserType, type Locator, type Page } from '@playwright/test';
import { action, at, headers, morning, open, origin, pendingKeys, record, refresh, state } from './browser-helpers.ts';

const themeKey = 'switchlog:theme';
const warning = '配色をこのブラウザーに保存できませんでした。';
const themeNames = { light: 'ライト', dark: 'ダーク' };
type Theme = keyof typeof themeNames;
const surfaces = {
  light: { page: 'rgb(243, 244, 239)', input: 'rgb(255, 255, 255)', timerText: 'rgb(255, 255, 255)' },
  dark: { page: 'rgb(23, 30, 40)', input: 'rgb(34, 42, 50)', timerText: 'rgb(164, 176, 184)' },
};
const gear = (page: Page) => page.getByRole('button', { name: '設定', exact: true });
const settings = (page: Page) => page.getByRole('dialog', { name: '設定' });
const radio = (page: Page, theme: Theme) => settings(page).getByRole('radio', { name: themeNames[theme] });

export const startupCases = [
  { name: '保存済みダーク', value: 'dark', fault: null, expected: 'dark' },
  { name: '保存済みライト', value: 'light', fault: null, expected: 'light' },
  { name: '未設定', value: null, fault: null, expected: 'light' },
  { name: '空文字', value: '', fault: null, expected: 'light' },
  { name: '不正値', value: 'DARK', fault: null, expected: 'light' },
  { name: '保存領域の取得拒否', value: 'dark', fault: 'storage', expected: 'light' },
  { name: '配色キーの読取拒否', value: 'dark', fault: 'read', expected: 'light' },
] as const;
type StartupCase = typeof startupCases[number];

declare global {
  interface Window {
    themeStorage: { reads: number; writes: string[]; removals: number; refuseDark: boolean; stored(): string | null };
    firstThemeFrame?: (string | null)[];
    pendingWrites: string[];
  }
}

// テストの照合だけは、読み取り拒否を注入する前の保存領域に戻って元の値を読む。
async function prepareStorage(page: Page, value: string | null, fault: StartupCase['fault'] = null) {
  await page.goto(origin + '/icons/switchlog.svg');
  if (value !== null) await page.evaluate(([key, value]) => localStorage.setItem(key, value), [themeKey, value] as const);
  await page.addInitScript(({ key, fault }) => {
    const storage = window.localStorage;
    const { getItem, setItem, removeItem } = Storage.prototype;
    const probe: Window['themeStorage'] = {
      reads: 0, writes: [], removals: 0, refuseDark: false, stored: () => getItem.call(storage, key),
    };
    window.themeStorage = probe;
    Storage.prototype.getItem = function (name) {
      if (name === key) {
        probe.reads++;
        if (fault === 'read') throw new DOMException('読取を拒否', 'SecurityError');
      }
      return getItem.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      if (name === key && probe.refuseDark && value === 'dark') throw new DOMException('書込を拒否', 'QuotaExceededError');
      setItem.call(this, name, value);
      if (name === key) probe.writes.push(value);
    };
    Storage.prototype.removeItem = function (name) {
      if (name === key) probe.removals++;
      removeItem.call(this, name);
    };
    if (fault === 'storage') Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('保存領域の取得を拒否', 'SecurityError'); },
    });
  }, { key: themeKey, fault });
}

async function expectColors(page: Page, theme: Theme, dialog?: Locator) {
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', theme);
  await expect(root).toHaveCSS('background-color', surfaces[theme].page);
  await expect(page.locator('#content')).toHaveCSS('background-color', surfaces[theme].input);
  await expect(page.locator('#elapsed')).toHaveCSS('color', surfaces[theme].timerText);
  for (const el of [root, page.locator('#content')]) await expect(el).toHaveCSS('color-scheme', theme);
  if (dialog) await expect(dialog).toHaveCSS('background-color', surfaces[theme].input);
}

export async function firstFrame(page: Page, scenario: StartupCase) {
  const { expected, value, fault } = scenario;
  await page.emulateMedia({ colorScheme: expected === 'dark' ? 'light' : 'dark' });
  await prepareStorage(page, value, fault);
  await page.addInitScript(() => {
    function observeTitle() {
      if (!document.querySelector('h1')?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
        requestAnimationFrame(observeTitle);
        return;
      }
      const root = getComputedStyle(document.documentElement);
      const form = document.querySelector('#content');
      const input = form && getComputedStyle(form);
      window.firstThemeFrame = [root.backgroundColor, input?.backgroundColor ?? null, root.colorScheme, input?.colorScheme ?? null];
    }
    requestAnimationFrame(observeTitle);
  });
  const gate = Promise.withResolvers<void>();
  await page.route('**/app.mjs', async route => { await gate.promise; await route.continue(); });
  const requested = page.waitForRequest('**/app.mjs');
  try {
    await page.goto(origin, { waitUntil: 'commit' });
    await requested;
    await page.waitForFunction(() => !!window.firstThemeFrame);
    expect(await page.evaluate(() => window.firstThemeFrame)).toEqual([
      surfaces[expected].page, surfaces[expected].input, expected, expected,
    ]);
  } finally { gate.resolve(); }
  if (fault !== 'storage') {
    await expect(page.locator('#phase')).toHaveText('未計測');
    await expectColors(page, expected);
  }
  expect(await page.evaluate(() => [window.themeStorage.writes, window.themeStorage.removals, window.themeStorage.stored()]))
    .toEqual([[], 0, value]);
}

async function openSettings(page: Page, current: Theme) {
  await gear(page).click();
  await expect(radio(page, current)).toBeChecked();
  await expect(radio(page, current)).toBeFocused();
}

export async function dialog(page: Page) {
  await page.emulateMedia({ colorScheme: 'dark' });
  await prepareStorage(page, null);
  await open(page, 'theme-dialog');
  await openSettings(page, 'light');
  await expect(settings(page).getByRole('group', { name: '配色' }).getByRole('radio')).toHaveCount(2);
  await page.mouse.click(1, 1);
  await expect(settings(page)).toBeVisible();
  expect(await page.evaluate(() => [window.themeStorage.reads, window.themeStorage.writes])).toEqual([1, []]);
  await radio(page, 'dark').check();
  await expectColors(page, 'dark', settings(page));
  await settings(page).getByRole('button', { name: '閉じる' }).click();
  await expect(gear(page)).toBeFocused();
  expect(await page.evaluate(() => [window.themeStorage.stored(), window.themeStorage.reads, window.themeStorage.writes]))
    .toEqual(['dark', 1, ['dark']]);
  await page.reload();
  await openSettings(page, 'dark');
  await page.keyboard.press('ArrowLeft');
  await expect(radio(page, 'light')).toBeChecked();
  await expectColors(page, 'light', settings(page));
  await page.keyboard.press('Escape');
  await expect(gear(page)).toBeFocused();
  expect(await page.evaluate(() => [window.themeStorage.stored(), window.themeStorage.writes])).toEqual(['light', ['light']]);
  await page.reload();
  await openSettings(page, 'light');
}

export async function tracking(page: Page) {
  await page.setViewportSize({ width: 320, height: 800 });
  await open(page, 'theme-tracking');
  for (const [start, end, content] of [['09:00', '09:05', '一件目'], ['10:00', '10:05', '二件目']]) {
    await action(page, { kind: 'add', start: at('01', start), end: at('01', end), content });
  }
  await action(page, { kind: 'start', content: '進行中' }, 'active-task');
  await refresh(page);
  await page.locator('#content').fill('下書き');
  await page.locator('#prev').click();
  await page.selectOption('#history-order', 'desc');
  await page.getByRole('button', { name: '集計へ' }).click();
  const capture = async () => ({
    state: await state(page), entries: await page.locator('#timeline .entry').allTextContents(),
    draft: await page.locator('#content').inputValue(), day: await page.locator('#day').inputValue(),
    order: await page.locator('#history-order').inputValue(), pane: await page.locator('main').getAttribute('data-pane'),
    pending: await pendingKeys(page),
  });
  const before = await capture();
  expect(before).toMatchObject({ entries: ['二件目', '一件目'], draft: '下書き', day: '2026-12-01', order: 'desc', pane: 'summary' });
  expect(before.state.rows).toContainEqual(expect.objectContaining({ id: 'active-task', start: morning, end: null }));
  const posts: string[] = [];
  page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.evaluate(() => {
    window.pendingWrites = [];
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('switchlog:pending:')) window.pendingWrites.push(key);
      save.call(this, key, value);
    };
  });
  await openSettings(page, 'light');
  await radio(page, 'dark').check();
  await page.keyboard.press('Escape');
  expect(await capture()).toEqual(before);
  expect(posts).toEqual([]);
  expect(await page.evaluate(() => window.pendingWrites)).toEqual([]);
}

export async function width(page: Page) {
  const owner = 'theme-width';
  await page.setViewportSize({ width: 320, height: 800 });
  await open(page, owner);
  await action(page, { kind: 'start', content: '計測' });
  await refresh(page);
  for (const phase of ['計測中', '割り込み中']) {
    if (phase === '割り込み中') {
      await page.context().setExtraHTTPHeaders(headers(owner, at('02', '10:05')));
      await action(page, { kind: 'interrupt' });
      await refresh(page);
    }
    for (const width of [320, 699]) {
      await page.setViewportSize({ width, height: 800 });
      const day = await page.locator('.day-controls').boundingBox();
      await page.getByRole('button', { name: '集計へ' }).click();
      const status = page.locator('#live-phase');
      await expect(status).toBeVisible();
      await expect(status).toHaveText(phase);
      const label = await status.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().toJSON() as DOMRect;
      });
      const mode = await page.getByRole('button', { name: '計測へ' }).boundingBox();
      const gearBox = await gear(page).boundingBox();
      const phaseBox = await status.boundingBox();
      assert(mode && gearBox && phaseBox);
      expect(label.left).toBeGreaterThanOrEqual(phaseBox.x - 1);
      expect(label.right).toBeLessThanOrEqual(phaseBox.x + phaseBox.width + 1);
      expect(label.right <= mode.x || label.top >= mode.y + mode.height).toBe(true);
      expect(mode.x + mode.width).toBeLessThanOrEqual(gearBox.x);
      expect(gearBox.x + gearBox.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await page.locator('.day-controls').boundingBox()).toEqual(day);
      await openSettings(page, 'light');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '計測へ' }).click();
      await expect(page.locator('#timer')).toBeVisible();
    }
  }
  await page.setViewportSize({ width: 700, height: 800 });
  await expect(page.locator('#history')).toBeVisible();
  await expect(page.locator('#summary')).toBeVisible();
  await expect(page.locator('.mode-switch')).toBeHidden();
  const header = await page.locator('.mast-inner').boundingBox(), right = await gear(page).boundingBox();
  assert(header && right);
  expect(right.x + right.width).toBeCloseTo(header.x + header.width);
  await openSettings(page, 'light');
}

export async function profile(chromium: BrowserType, path: string, separate: Page) {
  const owner = 'theme-profile';
  let context = await chromium.launchPersistentContext(path);
  try {
    const first = await context.newPage();
    await open(first, owner);
    await openSettings(first, 'light');
    await radio(first, 'dark').check();
    await context.close();
    context = await chromium.launchPersistentContext(path);
    const reopened = await context.newPage();
    for (const account of [owner, 'theme-other-person']) {
      await open(reopened, account);
      await openSettings(reopened, 'dark');
      await expectColors(reopened, 'dark', settings(reopened));
      await reopened.keyboard.press('Escape');
    }
    await open(separate, owner);
    await openSettings(separate, 'light');
    await expectColors(separate, 'light', settings(separate));
  } finally { await context.close(); }
}

export async function identity(page: Page, changed: boolean) {
  const owner = 'theme-identity-' + changed;
  await open(page, owner);
  await action(page, { kind: 'add', start: at('02', '09:00'), end: at('02', '09:05'), content: '旧履歴' }, 'original');
  await refresh(page);
  await expect(record(page, 'original')).toBeVisible();
  await page.locator('#content').fill('旧下書き');
  await openSettings(page, 'light');
  await radio(page, 'dark').check();
  await page.route('**/api/state', route => route.abort());
  await refresh(page);
  await expect(page.locator('main')).toHaveAttribute('data-identity-pending', '');
  await expect(record(page, 'original')).toBeHidden();
  await expect(radio(page, 'dark')).toBeChecked();
  await radio(page, 'light').check();
  await radio(page, 'dark').check();
  if (changed) await page.context().setExtraHTTPHeaders(headers('theme-new-person', morning));
  await page.unroute('**/api/state');
  await refresh(page);
  await expect(page.locator('main')).not.toHaveAttribute('data-identity-pending', '');
  await expect(radio(page, 'dark')).toBeFocused();
  await expectColors(page, 'dark', settings(page));
  await page.keyboard.press('Escape');
  await expect(page.locator('#content')).toHaveValue(changed ? '' : '旧下書き');
  await expect(record(page, 'original')).toHaveCount(changed ? 0 : 1);
}

export async function suspendedEditor(page: Page, kind: 'editor' | 'presets', outcome: 'draft' | 'saved' | 'conflict') {
  await open(page, 'theme-suspended-' + kind + '-' + outcome);
  const editor = page.locator('#' + kind + '-dialog');
  const input = page.locator(kind === 'editor' ? '#edit-content' : '#presets-text');
  if (kind === 'editor') {
    await page.locator('#add').click();
    await page.fill('#edit-start-time', '09:00');
    await page.fill('#edit-end-time', '09:05');
  } else {
    await page.getByRole('button', { name: 'プリセット', exact: true }).click();
    await page.getByRole('button', { name: 'プリセットを編集' }).click();
  }
  await input.fill('編集中の内容');
  if (outcome === 'conflict') await action(page, { kind: 'presets', lines: ['別端末が先に保存した内容'] });
  const entered = Promise.withResolvers<number>(), release = Promise.withResolvers<void>();
  if (outcome !== 'draft') await page.route('**/api/operations', async route => {
    const response = await route.fetch();
    entered.resolve(response.status());
    await release.promise;
    await route.fulfill({ response });
  });
  try {
    if (outcome !== 'draft') {
      await editor.getByRole('button', { name: '保存', exact: true }).click();
      expect(await entered.promise).toBe(outcome === 'conflict' ? 409 : 200);
    }
    await page.route('**/api/state', route => route.abort());
    await refresh(page);
    await expect(editor).toBeHidden();
    await openSettings(page, 'light');
    await page.unroute('**/api/state');
    await refresh(page);
    await expect(page.locator('main')).not.toHaveAttribute('data-identity-pending', '');
    await expect(editor).toBeHidden();
  } finally { release.resolve(); }
  if (outcome !== 'draft') await expect.poll(() => pendingKeys(page)).toEqual([]);
  if (outcome === 'conflict') await expect(page.locator('#message')).toContainText('未反映');
  await expect(radio(page, 'light')).toBeFocused();
  await page.keyboard.press('Escape');
  if (outcome === 'saved') {
    await expect(gear(page)).toBeFocused();
    await expect(editor).toBeHidden();
    const persisted = await state(page);
    expect(kind === 'editor' ? persisted.rows.map(row => row.content) : persisted.presets).toContain('編集中の内容');
  } else {
    await expect(editor).toBeVisible();
    if (outcome === 'conflict') {
      expect(await editor.getByRole('status').textContent()).toContain('未反映');
      await expect(input).toBeEditable();
    }
    await expect(input).toHaveValue('編集中の内容');
  }
}

export async function readFailure(page: Page, scenario: StartupCase) {
  await prepareStorage(page, scenario.value, scenario.fault);
  await page.goto(origin);
  await page.reload();
  await openSettings(page, 'light');
  await expect(settings(page).getByRole('status')).toBeEmpty();
  expect(await page.evaluate(() => [window.themeStorage.writes, window.themeStorage.removals, window.themeStorage.stored()]))
    .toEqual([[], 0, scenario.value]);
}

async function refuseWrite(page: Page) {
  await prepareStorage(page, 'light');
  await open(page, 'theme-write');
  await page.evaluate(() => { window.themeStorage.refuseDark = true; });
  await openSettings(page, 'light');
  await radio(page, 'dark').check();
  await expectColors(page, 'dark', settings(page));
  await expect(settings(page).getByRole('status')).toHaveText(warning);
  await page.mouse.click(1, 1);
  await expect(settings(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await openSettings(page, 'dark');
  await refresh(page);
  await expect(settings(page).getByRole('status')).toHaveText(warning);
  expect(await page.evaluate(() => [window.themeStorage.stored(), window.themeStorage.writes])).toEqual(['light', []]);
}

export async function writeReload(page: Page) {
  await refuseWrite(page);
  await page.reload();
  await openSettings(page, 'light');
  await expectColors(page, 'light', settings(page));
  await expect(settings(page).getByRole('status')).toBeEmpty();
}

export async function writeRecover(page: Page) {
  await refuseWrite(page);
  await page.evaluate(() => { window.themeStorage.refuseDark = false; });
  await radio(page, 'light').check();
  await expectColors(page, 'light', settings(page));
  await expect(settings(page).getByRole('status')).toBeEmpty();
  expect(await page.evaluate(() => [window.themeStorage.stored(), window.themeStorage.writes])).toEqual(['light', ['light']]);
}

const contrastMinimum = 4.5;
type ContrastSample = { state: string; selector: string; foreground: string; background: number[]; ratio: number };

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map(channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

// 文字だけを隠して撮影すると、透明な面や進行中の行のグラデーションも合成後の色で測れる。
async function measure(page: Page, state: string, selectors: string[]) {
  const samples: ContrastSample[] = [];
  for (const selector of selectors) {
    const el = page.locator(selector).first();
    await expect(el).toBeVisible();
    const foreground = await el.evaluate(node => getComputedStyle(node).color);
    const screenshot = await el.screenshot({
      animations: 'disabled',
      style: '*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; }',
    });
    const { ink, background } = await page.evaluate(async ({ png, foreground }) => {
      const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const counts = new Map<string, number>();
      const inset = 2;
      for (let y = inset; y < canvas.height - inset; y++) {
        for (let x = inset; x < canvas.width - inset; x++) {
          const offset = (y * canvas.width + x) * 4;
          const rgb = data.subarray(offset, offset + 3).join(',');
          counts.set(rgb, (counts.get(rgb) ?? 0) + 1);
        }
      }
      const [background] = [...counts].sort((a, b) => b[1] - a[1])[0];
      ctx.fillStyle = 'rgb(' + background + ')';
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = foreground;
      ctx.fillRect(0, 0, 1, 1);
      return { ink: Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)), background: background.split(',').map(Number) };
    }, { png: screenshot.toString('base64'), foreground });
    const [low, high] = [luminance(ink), luminance(background)].sort((a, b) => a - b);
    const ratio = (high + 0.05) / (low + 0.05);
    expect(ratio, state + ' ' + selector + ' ' + foreground + ' / ' + background).toBeGreaterThanOrEqual(contrastMinimum);
    samples.push({ state, selector, foreground, background, ratio });
  }
  return samples;
}

async function tabFrom(page: Page, from: string, to: string, outline = to) {
  await page.locator(from).focus();
  await page.keyboard.press('Tab');
  await expect(page.locator(to)).toBeFocused();
  await expect(page.locator(outline)).toHaveCSS('outline-style', 'solid');
}

async function measureSettings(page: Page, theme: Theme) {
  await openSettings(page, 'light');
  // ライトを試す場合も、実際にダークから戻った画面を確かめる。
  await radio(page, theme === 'dark' ? 'light' : 'dark').check();
  await page.evaluate(key => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key || name.startsWith('switchlog:history-order:')) throw new DOMException('保存を拒否', 'QuotaExceededError');
      save.call(this, name, value);
    };
  }, themeKey);
  await radio(page, theme).check();
  await expectColors(page, theme, settings(page));
  await expect(settings(page).getByRole('status')).toHaveText(warning);
  await tabFrom(page, 'input[name=theme]:checked', '#settings-close');
  await page.keyboard.press('Shift+Tab');
  await expect(radio(page, theme)).toBeFocused();
  await expect(radio(page, theme)).toHaveCSS('outline-style', 'solid');
  const result = await measure(page, '設定の保存失敗', ['#settings-heading', '.theme-options label:has(:checked)', '.theme-options label:not(:has(:checked))', '#settings-dialog .dialog-status', '#settings-close']);
  await page.keyboard.press('Escape');
  return result;
}

async function measureEditor(page: Page, theme: Theme) {
  await record(page, 'first').click();
  await expect(page.locator('#editor-dialog')).toHaveCSS('background-color', surfaces[theme].input);
  await page.getByRole('button', { name: '終了を次の5分目盛りへ' }).click();
  await expect(page.locator('#edit-preview')).toBeVisible();
  const editing = await measure(page, '記録の編集', ['#editor-heading', '#edit-content', '#editor-original', '#edit-end-date', '#edit-end-time', '#edit-preview li', '#edit-save', '#edit-delete']);
  await action(page, { kind: 'presets', lines: ['先に確定した変更'] });
  await page.locator('#edit-save').click();
  await expect(page.locator('#edit-notice')).toContainText('未反映');
  const conflict = await measure(page, '記録編集の競合', ['#edit-notice']);
  await page.locator('#edit-start-time').fill('11:00');
  await expect(page.locator('#edit-error')).not.toBeEmpty();
  const invalid = await measure(page, '時刻の入力エラー', ['#edit-error']);
  await page.locator('#edit-delete').click();
  await expect(page.locator('#delete-content')).toContainText('最初の作業');
  await tabFrom(page, '#edit-cancel', '#edit-save');
  const deletion = await measure(page, '削除確認', ['#delete-content', '#edit-save', '#edit-cancel']);
  await page.keyboard.press('Escape');
  if (await page.locator('#editor-dialog').isVisible()) await page.keyboard.press('Escape');
  await page.locator('#picker [data-mode=presets]').click();
  await page.locator('#picker').getByRole('button', { name: 'プリセットを編集' }).click();
  await expect(page.locator('#presets-dialog')).toHaveCSS('background-color', surfaces[theme].input);
  await page.locator('#presets-text').fill('週次の振り返り');
  await tabFrom(page, '#presets-text', '#presets-cancel');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#presets-text')).toHaveCSS('outline-style', 'solid');
  const presets = await measure(page, 'プリセット編集', ['#presets-heading', '#presets-dialog label', '#presets-text', '#presets-save']);
  await action(page, { kind: 'presets', lines: ['別端末のプリセット'] });
  await page.locator('#presets-save').click();
  await expect(page.locator('#presets-dialog .dialog-status')).toContainText('未反映');
  const presetConflict = await measure(page, 'プリセット編集の競合', ['#presets-dialog .dialog-status']);
  await page.keyboard.press('Escape');
  return [...editing, ...conflict, ...invalid, ...deletion, ...presets, ...presetConflict];
}

export async function surfaceColors(page: Page, width: number, theme: Theme) {
  const owner = 'theme-surfaces-' + width + '-' + theme;
  await page.setViewportSize({ width, height: 840 });
  await open(page, owner, at('02', '09:30'));
  await action(page, { kind: 'start', content: '最初の作業 #企画' }, 'first');
  await page.context().setExtraHTTPHeaders(headers(owner, at('02', '09:45')));
  await action(page, { kind: 'switch', content: '次の作業 #準備' }, 'second');
  await page.context().setExtraHTTPHeaders(headers(owner, at('02', '09:55')));
  await action(page, { kind: 'switch', content: '現在の作業 #設計' }, 'current');
  await page.context().setExtraHTTPHeaders(headers(owner, morning));
  await refresh(page);
  await expect(record(page, 'first')).toBeVisible();
  const samples = await measureSettings(page, theme);
  await page.selectOption('#history-order', 'desc');
  await expect(page.locator('#history-order-notice')).toContainText('保存できません');
  await page.locator('#content').fill('次の作業 #試験');
  await page.locator('#picker [data-mode=recent]').click();
  samples.push(...await measure(page, '計測・候補・履歴', [
    '#settings-open', '#active-content', '#phase', '#elapsed', '#stop', '#interrupt', '#content',
    '#picker .choices button', '#picker [aria-expanded=true]', '#picker [aria-expanded=false]', '#history-order', '#history-order-notice',
    '#timeline [data-phase] .row-phase', '#timeline [data-phase] .times', '#timeline [data-phase] .entry', '#timeline li:not([data-phase]) .entry',
  ]));
  await record(page, 'first').hover();
  samples.push(...await measure(page, '記録のホバー', ['.record[data-id=first] .entry', '.record[data-id=first] .times']));
  await tabFrom(page, '#prev', '#day', '.day-choice');
  samples.push(...await measureEditor(page, theme));
  if (width < 700) await page.getByRole('button', { name: '集計へ' }).click();
  samples.push(...await measure(page, '計測中の集計', ['#groups [data-phase] .row-phase', '#groups [data-phase] .tags']));
  await action(page, { kind: 'interrupt' });
  await refresh(page);
  await expect(page.locator('#groups [data-phase] .row-phase')).toHaveText('割り込み中');
  samples.push(...await measure(page, '割り込み中の集計', ['#groups [data-phase] .row-phase', '#groups [data-phase] .tags']));
  if (width < 700) await page.getByRole('button', { name: '計測へ' }).click();
  samples.push(...await measure(page, '割り込み中の記録', ['#timeline [data-phase] .row-phase', '#resume']));
  await page.route('**/api/state', r => r.abort());
  await refresh(page);
  await expect(page.locator('#message')).toContainText('再取得');
  samples.push(...await measure(page, '通信障害', ['#message', '#retry']));
  await test.info().attach('画面のコントラスト', {
    contentType: 'application/json', body: Buffer.from(JSON.stringify({ width, theme, samples }, null, 2)),
  });
}
