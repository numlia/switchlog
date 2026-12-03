import { responseView } from './api-helpers.ts';
import type { Page, Locator } from '@playwright/test';
import type { State, Action } from '../time-tracking/domain/tracking.ts';
import type { View, Command } from '../time-tracking/usecases/log.ts';
import { expect } from '@playwright/test';

declare global {
  interface Window {
    waitForStateRelease(): Promise<void>;
    finishStateDelivery(): Promise<void>;
  }
}

export const origin = 'http://127.0.0.1:4173';
export const minute = 60_000;
export const at = (day: string, time: string) => Date.parse('2026-12-' + day + 'T' + time + '+09:00');
export const morning = at('02', '10:00');
export const headers = (owner: string, now: number) => ({ 'x-test-owner': owner, 'x-test-at': String(now) });

export async function open(page: Page, owner: string, now = morning) {
  await page.context().setExtraHTTPHeaders(headers(owner, now));
  await page.goto(origin);
  await expect(page.locator('#phase')).toHaveText(/未計測|計測中|割り込み中/u);
}
export async function state(page: Page): Promise<State> {
  return responseView(await page.evaluate(async () => (await fetch('/api/state')).json())).state;
}
export async function action(page: Page, action: Action, opId: string = crypto.randomUUID()): Promise<View> {
  const body = await page.evaluate(async ({ action, opId }) => {
    const get = await fetch('/api/state');
    const { data: { state } } = await get.json<{ data: { state: Pick<State, 'version'> } }>();
    const account = get.headers.get('X-Switchlog-Account');
    if (!account) throw new Error('本人識別値がありません');
    const response = await fetch('/api/operations', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Switchlog-Account': account },
      body: JSON.stringify({ opId, action, baseVersion: state.version }),
    });
    if (!response.ok) throw new Error(JSON.stringify(await response.json()));
    return response.json();
  }, { action, opId });
  return responseView(body);
}
export async function refresh(page: Page) {
  const issued = page.waitForRequest(request => request.url().endsWith('/api/state'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await (await issued).response();
}

export async function holdStateResponse(page: Page, onNavigation = false) {
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  await page.exposeFunction('waitForStateRelease', () => {
    reached.resolve();
    return release.promise;
  });
  await page.exposeFunction('finishStateDelivery', () => delivered.resolve());
  function install() {
    const fetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      if (args[0] !== '/api/state') return fetch(...args);
      window.fetch = fetch;
      const response = await fetch(...args);
      const data = await response.json();
      response.json = async () => data;
      await window.waitForStateRelease();
      // 本文は読み取り済み。次のタスクでは、この応答を採用・破棄する Promise の継続が完了している。
      setTimeout(() => window.finishStateDelivery(), 0);
      return response;
    };
  }
  if (onNavigation) await page.addInitScript(install);
  else await page.evaluate(install);
  return { reached: reached.promise, release: () => release.resolve(), delivered: delivered.promise };
}
export const record = (page: Page, id: string) => page.locator('.record[data-id="' + id + '"]');
export async function save(page: Page) {
  await page.locator('#edit-save').click();
  await expect(page.locator('#editor-dialog')).toBeHidden();
}
export async function submit(page: Page, control: Locator, status = 200): Promise<Command> {
  const received = page.waitForResponse(response => response.url().endsWith('/api/operations'));
  await control.click();
  const response = await received;
  expect(response.status()).toBe(status);
  return response.request().postDataJSON();
}
export async function timerClick(page: Page, selector: string) {
  await submit(page, page.locator(selector));
}
export const pendingKeys = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('switchlog:pending:')));
