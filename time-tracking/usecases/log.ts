import { assertState, CorruptStateError, transition } from '../domain/tracking.ts';
import type { Action, State } from '../domain/tracking.ts';
import { propose } from '../domain/history.ts';
import { forgetSuggestion } from '../domain/content.ts';

export interface Command { opId: string; baseVersion: number; action: Action }
export type Outcome = 'applied' | 'unapplied' | 'expired';
export type Receipt = { outcome: 'applied'; baseVersion: number; digest: string } | { outcome: 'unapplied' };
export interface Snapshot { state: State; receiptCursor: number }
export interface View extends Snapshot { serverNow: number }
export interface Store {
  ownerStatus(account: string, email: string | null): Promise<{ owner: string | null; pending: number }>;
  linkLegacyOwner(account: string, owner: string): Promise<void>;
  load(owner: string): Promise<Snapshot>;
  receipt(owner: string, opId: string): Promise<Receipt | null>;
  settle(owner: string, opId: string, registerOwner?: boolean): Promise<Outcome>;
  commit(owner: string, command: Command, next: State, registerOwner?: boolean): Promise<void>;
}

export class LogError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

// 保存先で操作IDまたは元版の取り合いを確認できた場合だけ、この例外を返す。
export class WriteConflictError extends Error {}

export class StorageError extends Error {
  readonly code = 'storage_unavailable';

  constructor(cause?: unknown) {
    super('記録の保存先を利用できません。', { cause });
  }
}

export async function commandDigest({ opId, baseVersion, action }: Pick<Command, 'opId' | 'baseVersion'> & { action: Record<string, unknown> }) {
  // 項目の順番だけが異なる再送は同一とし、プリセットの並び順は区別する。
  const fields = Object.keys(action).sort().map(key => [key, action[key]]);
  const bytes = new TextEncoder().encode(JSON.stringify([opId, baseVersion, fields]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function applyAction(state: State, { action, opId }: Command, at: number) {
  switch (action.kind) {
    case 'edit':
    case 'add':
    case 'deleteRecord':
      return propose(state, action, at, opId).state;
    case 'forgetSuggestion':
      return forgetSuggestion(state, action);
    default:
      return transition(state, action, at, opId);
  }
}

export function makeLog(store: Store, clock: () => number) {
  async function identify(account: string, email: string | null, approvedOwner?: string | null) {
    const { owner, pending } = await store.ownerStatus(account, email);
    if (approvedOwner && owner !== approvedOwner) {
      await store.linkLegacyOwner(account, approvedOwner);
      return { owner: approvedOwner, bound: true };
    }
    if (!owner && pending) throw new LogError('owner_verification_required');
    return { owner: owner ?? account, bound: owner !== null };
  }
  async function load(owner: string) {
    const snapshot = await store.load(owner);
    assertState(snapshot.state);
    return snapshot;
  }

  function serverTime() {
    const at = clock();
    if (!Number.isSafeInteger(at)) throw new Error('保存側の時計が不正です。');
    return at;
  }

  async function read(owner: string): Promise<View> {
    return { ...await load(owner), serverNow: serverTime() };
  }

  async function replay(owner: string, command: Command, receipt: Receipt) {
    if (receipt.outcome === 'unapplied') throw new LogError('operation_unapplied');
    if (receipt.outcome !== 'applied') throw new CorruptStateError();
    if (receipt.baseVersion !== command.baseVersion || receipt.digest !== await commandDigest(command)) {
      throw new LogError('operation_id_conflict');
    }
    const view = await read(owner);
    if (view.state.version <= receipt.baseVersion) throw new CorruptStateError();
    return view;
  }

  async function afterConflict(owner: string, command: Command, latestVersion?: number) {
    const receipt = await store.receipt(owner, command.opId);
    if (receipt !== null) return replay(owner, command, receipt);
    const version = latestVersion ?? (await load(owner)).state.version;
    if (version > command.baseVersion) throw new LogError('version_conflict');
    throw new StorageError();
  }

  async function execute(owner: string, command: Command, registerOwner = false): Promise<View> {
    const receipt = await store.receipt(owner, command.opId);
    if (receipt !== null) return replay(owner, command, receipt);
    const { state, receiptCursor } = await load(owner);
    if (command.baseVersion < state.version) return afterConflict(owner, command, state.version);
    if (command.baseVersion > state.version) throw new LogError('invalid_version');

    const at = serverTime();
    const draft = applyAction(state, command, at);
    const next = { ...draft, version: state.version + 1 };
    assertState(next);
    try {
      await store.commit(owner, command, next, registerOwner);
    } catch (error) {
      if (!(error instanceof WriteConflictError)) throw error;
      return afterConflict(owner, command);
    }
    return { state: next, receiptCursor: receiptCursor + 1, serverNow: at };
  }

  async function resolve(owner: string, opId: string, registerOwner = false): Promise<Outcome> {
    await load(owner);
    try {
      const outcome = await store.settle(owner, opId, registerOwner);
      if (outcome !== 'applied' && outcome !== 'unapplied') throw new CorruptStateError();
      return outcome;
    } catch (error) {
      if (error instanceof LogError && error.code === 'receipt_expired') return 'expired';
      throw error;
    }
  }

  return { identify, read, execute, resolve };
}
