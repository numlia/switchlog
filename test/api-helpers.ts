import assert from 'node:assert/strict';
import { z } from 'zod';
import { assertState } from '../time-tracking/domain/tracking.ts';
import type { View } from '../time-tracking/usecases/log.ts';

export function responseView(body: unknown): View {
  const { data } = z.object({
    success: z.literal(true), error: z.null(),
    data: z.object({ state: z.unknown(), receiptCursor: z.int(), serverNow: z.int() }),
  }).parse(body);
  const { state } = data;
  assertState(state);
  return { state, receiptCursor: data.receiptCursor, serverNow: data.serverNow };
}

export function responseAccount(response: { headers: { get(name: string): string | null } }) {
  const account = response.headers.get('X-Switchlog-Account');
  assert.ok(account);
  return account;
}
