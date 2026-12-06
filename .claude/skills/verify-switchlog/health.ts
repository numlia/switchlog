import assert from 'node:assert/strict';
import { responseAccount, responseView } from '../../../test/api-helpers.ts';
import { origin } from '../../../test/local-worker.ts';

export default async function checkEmptyInstance(): Promise<void> {
  const response = await fetch(origin + '/api/state');
  assert.equal(response.status, 200);
  responseAccount(response);
  const { state } = responseView(await response.json());
  assert.equal(state.version, 0);
  assert.deepEqual(state.rows, []);
  console.log('健全性確認済み: 検証用D1の記録は0件です。');
}
