import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** @see ../docs/testing/perspectives/scripts/prototype-test.md */
// Case: TC-005
test('オフラインでボードの表示幅を切り替え、拡大した画面で割り込みと復帰ができる', async ({ page, context }) => {
  await context.setOffline(true);
  await page.setViewportSize({ width: 1500, height: 900 });
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('request', req => { if (/^https?:/u.test(req.url())) requests.push(req.url()); });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(resolve('docs/prototype/board.html')).href);
  const preview = page.locator('iframe[data-screen-href]');
  const widths: number[] = [];
  for (const frame of ['phone', 'desktop']) {
    await page.locator('button[data-board-frame="' + frame + '"]').click();
    await expect(preview.contentFrame().locator('body')).toHaveAttribute('data-frame', frame);
    widths.push(await preview.contentFrame().locator('.browser-shell').evaluate(shell => shell.clientWidth));
  }
  expect(widths[1]).toBeGreaterThan(widths[0]);
  await page.getByRole('link', { name: '拡大して操作' }).click();
  const screen = page.frameLocator('.zoom-pane');
  await expect(screen.locator('#title')).toHaveText('社内ハンズオン整理');
  await screen.locator('#toggle').click();
  await expect(screen.locator('#phase')).toHaveText('割り込み計測中');
  await screen.getByRole('button', { name: '社内ハンズオン整理に戻る' }).click();
  await expect(screen.locator('#phase')).toHaveText('計測中');
  await expect(screen.locator('#title')).toHaveText('社内ハンズオン整理');
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});
