import { assertState, CorruptStateError } from '../time-tracking/domain/tracking.ts';
import type { Action } from '../time-tracking/domain/tracking.ts';
import type { Command, Outcome, View } from '../time-tracking/usecases/log.ts';
import { LAST_TIME, validTime } from '../time-tracking/domain/day.ts';

export interface SessionSnapshot {
  account: string | null;
  view: View | null;
  ready: boolean;
  busy: boolean;
  healthy: boolean;
  identityPending: boolean;
  pending: boolean;
  message: string;
  lastOpId: string | null;
}

export type Session = ReturnType<typeof createSession>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const API = '/api/operations';
const ACCOUNT = 'X-Switchlog-Account';
const HTTP_UNAUTHORIZED = 401;
const HTTP_PRECONDITION_FAILED = 412;
const SERVER_ERROR = 500;
class IdentityUnavailable extends Error {}
class PendingKeysUnavailable extends Error {}
const KEY_PREFIX = 'switchlog:pending:';
const VALID_ACCOUNT = /^[0-9a-f]{64}$/u;
const UNKNOWN = '送信結果を確認できません。照合が済むまで変更を保留します。';
const READ_ERROR = '記録を取得できません。接続を確認して再取得してください。';
const DEVICE_ERROR = 'この端末に操作IDを保存できません。入力は保持しています。';
const KEY_READ_ERROR = 'この端末に保存した操作IDを読み取れません。ブラウザーの保存設定を確認して再照合してください。';
const CONFLICT = '別の操作が先に確定しました。今回の変更は未反映です。';
const CLEANUP_ERROR = 'この端末から確認済みの操作IDを消去できません。再照合してください。';
const NOT_SENT = '今回の変更は送信していません。';
const EXPIRED = '照合期限を過ぎたため、前回の操作結果は不明です。最新の履歴を確認してください。';
const INPUT_TOO_LARGE = '入力が上限を超えています。作業内容は1,024文字、プリセットは64行までです。長い場合は全体を短くしてください。';

function receiptMessage(outcomes: ReadonlySet<Outcome>) {
  if (!outcomes.size) return '';
  if (outcomes.size === 1) {
    if (outcomes.has('expired')) return EXPIRED;
    return outcomes.has('applied') ? '前回の操作は反映済みです。' : '前回の操作は未反映です。';
  }
  const labels = { applied: '反映済み', unapplied: '未反映', expired: '照合期限切れ（結果不明）' };
  return '以前の操作の照合結果は「' + Array.from(outcomes, outcome => labels[outcome]).join('」「') + '」です。最新の履歴を確認してください。';
}

class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function requiresIdentityCheck(responseOrError: unknown) {
  return isRecord(responseOrError)
    && (responseOrError.status === HTTP_UNAUTHORIZED || responseOrError.status === HTTP_PRECONDITION_FAILED);
}

async function accountResponse(path: string, options: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetch(path, { ...options, cache: 'no-store' });
  } catch (error) {
    if (path === '/api/state') throw new IdentityUnavailable();
    throw error;
  }
  if (requiresIdentityCheck(response)) throw new ApiError(response.status, 'account_changed');
  if (!VALID_ACCOUNT.test(response.headers.get(ACCOUNT) ?? '')) {
    if (response.status >= SERVER_ERROR) throw new IdentityUnavailable();
    throw new ApiError(HTTP_PRECONDITION_FAILED, 'account_changed');
  }
  return response;
}

async function responseData(response: Response): Promise<unknown> {
  const json: unknown = await response.json();
  if (!response.ok || !isRecord(json) || json.success !== true || json.error !== null) {
    throw new ApiError(response.status, isRecord(json) && typeof json.error === 'string' ? json.error : 'invalid_response');
  }
  return json.data;
}

async function post(path: string, account: string, body: Command | Pick<Command, 'opId'>) {
  const response = await accountResponse(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', [ACCOUNT]: account },
    body: JSON.stringify(body),
  });
  if (response.headers.get(ACCOUNT) !== account) {
    throw new ApiError(HTTP_PRECONDITION_FAILED, 'account_changed');
  }
  return responseData(response);
}

function keyId(key: string) {
  return key.slice(key.lastIndexOf(':') + 1);
}

export function createSession(notify: (snapshot: SessionSnapshot) => void) {
  let account: string | null = null;
  let epoch = 0;
  let readSeq = 0;
  let lastRead = 0;
  let lastHeader = 0;
  let view: View | null = null;
  let anchor = 0;
  let healthy = false;
  let identityPending = false;
  let busy = false;
  let pending = false;
  let message = '読み込み中…';
  let submissionNotice = '';
  const receiptOutcomes = new Set<Outcome>();
  const confirmedKeys = new Map<string, Outcome>();
  let lastOpId: string | null = null;
  let ownUnresolvedKey: string | null = null;

  const ready = () => healthy && !busy && !pending && !!view;
  const now = () => view ? Math.min(LAST_TIME, view.serverNow + Math.floor(performance.now() - anchor)) : null;
  const publish = () => notify({ account, view, ready: ready(), busy, pending, healthy, identityPending, lastOpId,
    message: submissionNotice + receiptMessage(receiptOutcomes) + (message || (identityPending ? READ_ERROR : '')) });

  function pendingKeys() {
    const prefix = KEY_PREFIX + account + ':';
    let stored: string[];
    try {
      stored = Object.keys(localStorage).filter(key => key.startsWith(prefix));
    } catch (cause) {
      throw new PendingKeysUnavailable(KEY_READ_ERROR, { cause });
    }
    // 別タブが共有キーを消した場合も、この画面の下書きには本人の操作控えで成否を確かめる。
    const keys = new Set([...stored, ...confirmedKeys.keys()]);
    if (ownUnresolvedKey) {
      keys.delete(ownUnresolvedKey);
      keys.add(ownUnresolvedKey);
    }
    return [...keys];
  }

  function clearKey(key: string) {
    try {
      localStorage.removeItem(key);
      confirmedKeys.delete(key);
      if (ownUnresolvedKey === key) ownUnresolvedKey = null;
    } catch {
      pending = true;
      message += ' ' + CLEANUP_ERROR;
    }
  }

  function switchAccount(identity: string | null) {
    if (account === identity) return;
    account = identity;
    submissionNotice = '';
    receiptOutcomes.clear();
    confirmedKeys.clear();
    epoch++;
    view = null;
    busy = false;
    pending = false;
    healthy = false;
    message = '';
    lastOpId = null;
    ownUnresolvedKey = null;
  }

  function accept(data: unknown) {
    if (!isRecord(data)) throw new CorruptStateError();
    const { state, serverNow, receiptCursor = 0 } = data;
    assertState(state);
    if (!validTime(serverNow)
        || typeof receiptCursor !== 'number' || !Number.isSafeInteger(receiptCursor) || receiptCursor < 0) {
      throw new CorruptStateError();
    }
    if (!view || state.version > view.state.version
        || (state.version === view.state.version && serverNow >= view.serverNow)) {
      view = { state, serverNow, receiptCursor: Math.max(receiptCursor, view?.receiptCursor ?? 0) };
      anchor = performance.now();
    }
  }

  function readFailure(error: unknown) {
    healthy = false;
    if (error instanceof IdentityUnavailable) {
      identityPending = true;
      message = READ_ERROR;
    } else if (requiresIdentityCheck(error)) {
      identityPending = false;
      switchAccount(null);
      message = '本人情報を確認できません。サインインして再取得してください。';
    } else if (error instanceof ApiError && (error.code === 'owner_verification_required' || error.code === 'owner_binding_conflict')) {
      view = null;
      message = '記録の引き継ぎには本人確認が必要です。サイト管理者に連絡してください。';
    } else if (isRecord(error) && error.code === 'corrupt_state') {
      view = null;
      message = '記録に不整合があります。表示と更新を停止しました。';
    } else {
      message = READ_ERROR;
    }
    publish();
  }

  async function read() {
    const seq = ++readSeq;
    try {
      const response = await accountResponse('/api/state');
      const identity = response.headers.get(ACCOUNT);
      if (seq <= lastRead) return false;
      if (seq < lastHeader && (identity !== account || !response.ok)) return false;
      lastHeader = Math.max(lastHeader, seq);
      // 初回だけは同じ本人の後続本文を待たず、先に読み終えた状態を表示する。
      if (view || (account !== null && identity !== account) || !response.ok) lastRead = seq - 1;
      if (identity !== account) {
        switchAccount(identity);
        publish();
      }
      const data = await responseData(response);
      if (seq <= lastRead || identity !== account) return false;
      accept(data);
      lastRead = seq;
      identityPending = false;
      if (!healthy) message = '';
      healthy = true;
      return true;
    } catch (error) {
      if (seq < lastRead || seq < lastHeader) return false;
      lastRead = seq;
      readFailure(error);
      return false;
    }
  }

  async function identifyAgain(error: unknown) {
    // 本人の再取得に時間がかかっても、旧本人の記録や入力はこの時点で閉じる。
    lastRead = ++readSeq;
    readFailure(error);
    if (!await read()) return;
    try {
      pending = pendingKeys().length > 0;
      if (pending) message = UNKNOWN;
    } catch {
      pending = true;
      message = KEY_READ_ERROR;
    }
    publish();
  }

  async function lookupOutcome(key: string, owner: string, generation: number): Promise<Outcome | null> {
    const confirmed = confirmedKeys.get(key);
    if (confirmed) return confirmed;
    try {
      if (ownUnresolvedKey !== key && localStorage.getItem(key) === null) return null;
    } catch (cause) {
      throw new PendingKeysUnavailable(KEY_READ_ERROR, { cause });
    }
    const result = await post(API + '/resolve', owner, { opId: keyId(key) });
    if (generation !== epoch) return null;
    const outcome = isRecord(result) ? result.outcome : undefined;
    if (outcome !== 'applied' && outcome !== 'unapplied' && outcome !== 'expired') throw new Error('invalid_outcome');
    confirmedKeys.set(key, outcome);
    return outcome;
  }

  // 照合後の通信断では、控えを引き直さず、本人の最新状態の取得から再開する。
  async function resolveKey(key: string, owner: string, generation: number) {
    return navigator.locks.request(key, async () => {
      if (generation !== epoch) return;
      const outcome = await lookupOutcome(key, owner, generation);
      if (!outcome || generation !== epoch) return;
      receiptOutcomes.add(outcome);
      if (!await read() || epoch !== generation) return;
      if (outcome === 'applied') lastOpId = keyId(key);
      message = '';
      clearKey(key);
    });
  }

  async function recover() {
    if (busy || !view || !healthy || !account) return;
    const generation = epoch;
    const owner = account;
    try {
      const keys = pendingKeys();
      if (message === KEY_READ_ERROR) message = '';
      pending = keys.length > 0;
      if (!pending) return;
      busy = true;
      publish();
      for (const key of keys) {
        if (generation !== epoch) return;
        await resolveKey(key, owner, generation);
      }
      if (generation !== epoch) return;
      pending = pendingKeys().length > 0;
    } catch (error) {
      if (generation === epoch) {
        pending = true;
        if (requiresIdentityCheck(error) || error instanceof IdentityUnavailable) await identifyAgain(error);
        else if (isRecord(error) && error.code === 'corrupt_state') readFailure(error);
        else message = error instanceof PendingKeysUnavailable ? KEY_READ_ERROR : UNKNOWN;
      }
    } finally {
      if (epoch === generation) busy = false;
      publish();
    }
  }

  async function refresh() {
    if (!await read()) return;
    await recover();
    publish();
  }

  async function transmit(key: string, action: Action, baseVersion: number, generation: number, owner: string) {
    return navigator.locks.request(key, async () => {
      if (epoch !== generation) return false;
      localStorage.setItem(key, '');
      try {
        const data = await post(API, owner, { opId: keyId(key), baseVersion, action });
        if (epoch !== generation) return false;
        accept(data);
      } catch (error) {
        if (epoch !== generation) return false;
        if (error instanceof ApiError && [400, 409, 413, 422].includes(error.status)) {
          submissionNotice = error.code === 'input_too_large' ? INPUT_TOO_LARGE : error.status === 409
            ? CONFLICT : '変更を保存できません。入力内容を確認してください。';
          clearKey(key);
          if (error.status === 409) await read();
        } else {
          ownUnresolvedKey = key;
          pending = true;
          message = UNKNOWN;
          if (isRecord(error) && error.code === 'corrupt_state') readFailure(error);
          if (requiresIdentityCheck(error) || error instanceof IdentityUnavailable) await identifyAgain(error);
        }
        return false;
      }
      lastOpId = keyId(key);
      confirmedKeys.set(key, 'applied');
      message = '保存しました。';
      clearKey(key);
      if (!pending) message = '';
      return true;
    });
  }

  async function submit(action: Action, baseVersion: number, onIssued?: (id: string) => void) {
    if (!ready() || !view || !account) return false;
    const generation = epoch;
    busy = true;
    submissionNotice = '';
    receiptOutcomes.clear();
    message = '';
    publish();
    let opId: string | undefined;
    try {
      pending = pendingKeys().length > 0;
      if (pending) submissionNotice = '別の操作を確認したため、' + NOT_SENT;
      else {
        opId = 'r' + view.receiptCursor + '.' + crypto.randomUUID();
        onIssued?.(opId);
        if (await transmit(KEY_PREFIX + account + ':' + opId, action, baseVersion, generation, account)) return true;
      }
    } catch (error) {
      if (epoch === generation) {
        pending = error instanceof PendingKeysUnavailable;
        submissionNotice = NOT_SENT + '入力を確認して、もう一度操作してください。';
        message = pending ? KEY_READ_ERROR : DEVICE_ERROR;
      }
    } finally {
      if (epoch === generation) busy = false;
      publish();
    }
    if (epoch === generation && pending && healthy) {
      await recover();
      if (epoch === generation && opId === undefined && healthy && !pending) {
        await read();
        publish();
      }
      return epoch === generation && lastOpId === opId;
    }
    return false;
  }

  async function retry() {
    await refresh();
    return ready();
  }

  return { refresh, submit, retry, now };
}
