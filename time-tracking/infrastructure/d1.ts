import { z } from 'zod';
import { commandSchema, identifier } from '../contracts/command.ts';
import type { Interval, State } from '../domain/tracking.ts';
import type { Command, Receipt, Store } from '../usecases/log.ts';
import { assertState, CorruptStateError, emptyState } from '../domain/tracking.ts';
import { commandDigest, LogError, StorageError, WriteConflictError } from '../usecases/log.ts';

const MAX_RECEIPTS = 1024;
const legacyCommand = commandSchema(identifier, z.string(), z.array(z.string()));
const RECEIPT_CURSOR = 'COALESCE((SELECT retired FROM receipt_archive WHERE owner = ?1), 0) + count(*)';
const HAS_OWNER_DATA = `EXISTS (SELECT 1 FROM tracking_state WHERE owner = ?2)
  OR EXISTS (SELECT 1 FROM operations WHERE owner = ?2)
  OR EXISTS (SELECT 1 FROM receipt_archive WHERE owner = ?2)
  OR EXISTS (SELECT 1 FROM intervals WHERE owner = ?2)`;
const RETENTION_SECONDS = 30 * 24 * 60 * 60;
const cutoff = () => Math.floor(Date.now() / 1000) - RETENTION_SECONDS;
const RECEIPT = `SELECT o.outcome, o.base_version, o.command, o.recorded_at, COALESCE(a.retired, 0) AS retired
  FROM (SELECT ?1 AS owner, ?2 AS op_id) q
  LEFT JOIN operations o ON o.owner = q.owner AND o.op_id = q.op_id
  LEFT JOIN receipt_archive a ON a.owner = q.owner`;
// 古い順に連続した範囲を退役させるため、残った適用済みの版の欠番を引き続き検出できる。
const RETIRED_ROWS = `owner = ?1 AND rowid <= max(
  COALESCE((SELECT max(rowid) FROM operations WHERE owner = ?1 AND recorded_at BETWEEN 1 AND ?2), 0),
  COALESCE((SELECT rowid FROM operations WHERE owner = ?1 ORDER BY rowid DESC LIMIT 1 OFFSET ?3), 0))`;
const TRACKING_ACTIONS = new Set(['start', 'switch', 'interrupt', 'return', 'stop']);
const INSERT_INTERVAL = 'INSERT INTO intervals (owner, id, kind, content, start, end) VALUES (?, ?, ?, ?, ?, ?)';
// 範囲外の新規IDではSELECTがNULLを返し、NOT NULL制約で区間変更も一緒に取り消す。
const VALIDATED_CURSOR = `(SELECT ?3 FROM (SELECT COALESCE((SELECT retired FROM receipt_archive WHERE owner = ?1), 0) AS retired)
  WHERE EXISTS (SELECT 1 FROM operations WHERE owner = ?1 AND op_id = ?2)
     OR ?3 BETWEEN retired AND retired + (SELECT count(*) FROM operations WHERE owner = ?1))`;
const SAVE_META = `INSERT INTO tracking_state (owner, version, presets, recent, hidden_tags, resume, carry, last_boundary)
  VALUES (?, CASE WHEN COALESCE((SELECT version FROM tracking_state WHERE owner = ?), 0) = ? THEN ? ELSE -1 END,
          ?, ?, ?, ?, ?, ?)
  ON CONFLICT(owner) DO UPDATE SET version = excluded.version, presets = excluded.presets,
  recent = excluded.recent, hidden_tags = excluded.hidden_tags, resume = excluded.resume,
  carry = excluded.carry, last_boundary = excluded.last_boundary`;

interface ReceiptRow {
  outcome: string | null;
  base_version: number | null;
  command: string | null;
  recorded_at: number | null;
  retired: number;
}

const versionStats = z.object({
  cursor: z.int(), retired_applied: z.int(), retained: z.int(),
  count: z.int(), first: z.int().nullable(), last: z.int().nullable(), oldest: z.int().nonnegative().nullable(),
});

function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') throw new CorruptStateError();
  try {
    return JSON.parse(raw);
  } catch {
    throw new CorruptStateError();
  }
}

// 新しいIDの先頭は発行時に端末が見た控えの通算件数。移行前のUUIDは0として扱う。
function issuedCursor(opId: string) {
  const match = /^r([0-9]+)\./u.exec(opId);
  const cursor = match ? Number(match[1]) : 0;
  if (!Number.isSafeInteger(cursor)) throw new LogError('invalid_receipt_cursor');
  return cursor;
}

function retire(db: D1DatabaseSession, owner: string) {
  const parameters = [owner, cutoff(), MAX_RECEIPTS];
  return [
    db.prepare(`INSERT INTO receipt_archive (owner, retired, applied)
      SELECT ?1, count(*), count(base_version) FROM operations WHERE ${RETIRED_ROWS} HAVING count(*) > 0
      ON CONFLICT(owner) DO UPDATE SET retired = retired + excluded.retired, applied = applied + excluded.applied`).bind(...parameters),
    db.prepare(`DELETE FROM operations WHERE ${RETIRED_ROWS}`).bind(...parameters),
  ];
}

async function receiptOf(row: ReceiptRow | undefined, opId: string): Promise<Receipt | null> {
  if (!row) throw new CorruptStateError();
  if (row.outcome === null) {
    if (issuedCursor(opId) < row.retired) throw new LogError('receipt_expired');
    return null;
  }
  if (row.recorded_at === null || !Number.isSafeInteger(row.recorded_at) || row.recorded_at < 0) throw new CorruptStateError();
  if (row.recorded_at > 0 && row.recorded_at <= cutoff()) throw new LogError('receipt_expired');
  if (row.outcome === 'unapplied' && row.command === null && row.base_version === null) {
    return { outcome: 'unapplied' };
  }
  if (row.outcome !== 'applied' || row.base_version === null || !Number.isSafeInteger(row.base_version) || row.base_version < 0) {
    throw new CorruptStateError();
  }
  const command = parseJson(row.command);
  if (typeof command === 'string' && /^[0-9a-f]{64}$/u.test(command)) {
    return { outcome: 'applied', baseVersion: row.base_version, digest: command };
  }
  // 移行前の控えも、同じ規則で再送と照合する。
  const parsed = legacyCommand.safeParse(command);
  if (!parsed.success || parsed.data.opId !== opId || parsed.data.baseVersion !== row.base_version) {
    throw new CorruptStateError();
  }
  return { outcome: 'applied', baseVersion: row.base_version, digest: await commandDigest(parsed.data) };
}

function fromDatabase(meta: Record<string, unknown> | undefined, rows: Record<string, unknown>[], versions: z.infer<typeof versionStats>): State {
  const retired = versions.cursor - versions.retained;
  if (!Number.isSafeInteger(versions.cursor) || !Number.isSafeInteger(versions.retired_applied)
      || versions.retired_applied < 0 || versions.retired_applied > retired) throw new CorruptStateError();
  if (!meta) {
    if (rows.length || versions.count || versions.retired_applied) throw new CorruptStateError();
    return emptyState();
  }
  if (meta.version !== versions.retired_applied + versions.count
      || (versions.count > 0 && (versions.first !== versions.retired_applied || versions.last !== meta.version - 1))) {
    throw new CorruptStateError();
  }
  const state = {
    rows, version: meta.version, carry: meta.carry, lastBoundary: meta.last_boundary,
    presets: parseJson(meta.presets), recent: parseJson(meta.recent), hiddenTags: parseJson(meta.hidden_tags),
    resume: meta.resume === null ? null : parseJson(meta.resume),
  };
  assertState(state);
  return state;
}

interface WriteContext { owner: string; opId: string; committing?: boolean }

async function batch<T = Record<string, unknown>>(db: D1DatabaseSession, statements: D1PreparedStatement[],
  write?: WriteContext): Promise<D1Result<T>[]> {
  try {
    return await db.batch<T>(statements);
  } catch (error) {
    const cause = error instanceof Error ? [error.message, error.cause instanceof Error ? error.cause.message : ''].join(' ') : '';
    if (cause.includes('UNIQUE constraint failed: site_owners.')) throw new LogError('owner_binding_conflict');
    if (write && cause.includes('NOT NULL constraint failed: operations.issued_cursor')) {
      const [archive] = await batch<{ retired: number }>(db, [db.prepare('SELECT retired FROM receipt_archive WHERE owner = ?').bind(write.owner)]);
      throw new LogError(issuedCursor(write.opId) < (archive.results[0]?.retired ?? 0) ? 'receipt_expired' : 'invalid_receipt_cursor');
    }
    if (write?.committing && /UNIQUE constraint failed: operations\.owner, operations\.(op_id|base_version)\b|CHECK constraint failed: valid_version\b/.test(cause)) {
      throw new WriteConflictError();
    }
    throw new StorageError(error);
  }
}

function intervalChanges(db: D1DatabaseSession, owner: string, { action, opId }: Command, next: State) {
  const bind = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).bind(owner, ...values);
  const insert = (row: Interval) => bind(INSERT_INTERVAL, row.id, row.kind, row.content, row.start, row.end);
  if (TRACKING_ACTIONS.has(action.kind)) {
    const at = next.lastBoundary;
    const close = [
      bind('DELETE FROM intervals WHERE owner = ? AND end IS NULL AND start = ?', at),
      db.prepare('UPDATE intervals SET end = ? WHERE owner = ? AND end IS NULL').bind(at, owner),
    ];
    const active = next.rows.find(row => row.end === null);
    return active ? [...close, insert(active)] : close;
  }
  if (action.kind === 'add') {
    const added = next.rows.find(row => row.id === opId);
    if (!added) throw new CorruptStateError();
    return [insert(added)];
  }
  if (action.kind === 'deleteRecord') {
    return [bind('DELETE FROM intervals WHERE owner = ? AND id = ? AND end IS NOT NULL', action.id)];
  }
  if (action.kind !== 'edit') return [];

  const target = next.rows.find(row => row.id === action.id);
  if (!target) throw new CorruptStateError();
  const linked = (row: Interval) => row.end !== null && action.link && (
    (action.start !== undefined && row.end === target.start)
    || (action.end !== undefined && row.start === target.end)
  );
  // 新しい境目に接する行のうち、実際に値が変わるものだけを更新する。
  return next.rows.filter(row => row.id === target.id || linked(row)).map(row =>
    db.prepare(`UPDATE intervals SET content = ?1, start = ?2, end = ?3
      WHERE owner = ?4 AND id = ?5 AND (content != ?1 OR start != ?2 OR end IS NOT ?3)`)
      .bind(row.content, row.start, row.end, owner, row.id));
}

export function makeStore(binding: D1Database): Store {
  // 読み取りごとに新規セッションを開始し、別端末が直前に確定した控えをプライマリから読む。
  const primary = () => binding.withSession('first-primary');

  const ownerQuery = (db: D1DatabaseSession, account: string) => db.prepare('SELECT owner FROM site_owners WHERE account = ?').bind(account);

  async function ownerStatus(account: string, email: string | null) {
    const db = primary();
    const [stored] = await batch<{ owner: string | null; pending: number }>(db, [db.prepare(`SELECT
      (SELECT owner FROM site_owners WHERE account = ?1) AS owner,
      ?2 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM site_owners WHERE owner = ?2)
        AND (${HAS_OWNER_DATA}) AS pending`).bind(account, email)]);
    return stored.results[0];
  }

  async function linkLegacyOwner(account: string, owner: string) {
    const db = primary();
    // 初回の書き込みと手動承認が競合しても、確定した対応を付け替えない。
    const [, stored] = await batch(db, [
      db.prepare(`INSERT INTO site_owners (account, owner) SELECT ?1, ?2
        WHERE ${HAS_OWNER_DATA}
        ON CONFLICT DO NOTHING`).bind(account, owner),
      ownerQuery(db, account),
    ]);
    if (stored.results[0]?.owner !== owner) throw new LogError('owner_binding_conflict');
  }

  async function load(owner: string) {
    const db = primary();
    const statements = [
      'SELECT * FROM tracking_state WHERE owner = ?',
      'SELECT id, kind, content, start, end FROM intervals WHERE owner = ? ORDER BY start',
      `SELECT count(base_version) AS count, min(base_version) AS first, max(base_version) AS last,
          count(*) AS retained, min(recorded_at) AS oldest,
          COALESCE((SELECT applied FROM receipt_archive WHERE owner = ?1), 0) AS retired_applied,
          ${RECEIPT_CURSOR} AS cursor
       FROM operations WHERE owner = ?1`,
    ];
    const [meta, rows, versions] = await batch(db, statements.map(sql => db.prepare(sql).bind(owner)));
    const parsed = versionStats.safeParse(versions.results[0]);
    if (!parsed.success) throw new CorruptStateError();
    const stats = parsed.data;
    const state = fromDatabase(meta.results[0], rows.results, stats);
    if (stats.retained > MAX_RECEIPTS || (stats.oldest !== null && stats.oldest <= cutoff())) {
      const cleanup = retire(db, owner);
      if (stats.oldest === 0) {
        // 件数の整理後に残った旧控えだけ、初回利用から保持期間を数える。
        cleanup.push(db.prepare('UPDATE operations SET recorded_at = unixepoch() WHERE owner = ? AND recorded_at = 0').bind(owner));
      }
      await batch(db, cleanup);
    }
    return { state, receiptCursor: stats.cursor };
  }

  async function receipt(owner: string, opId: string) {
    const db = primary();
    const [result] = await batch<ReceiptRow>(db, [db.prepare(RECEIPT).bind(owner, opId)]);
    return receiptOf(result.results[0], opId);
  }

  function registerNewOwner(db: D1DatabaseSession, owner: string) {
    // 承認済みの旧所有者との競合は一意制約で検出し、操作全体を取り消す。
    return db.prepare(`INSERT INTO site_owners (account, owner) SELECT ?1, ?1
      WHERE NOT EXISTS (SELECT 1 FROM site_owners WHERE account = ?1 AND owner = ?1)`).bind(owner);
  }

  async function settle(owner: string, opId: string, registerOwner = false) {
    const db = primary();
    const [, result] = await batch<ReceiptRow>(db, [
      db.prepare(`INSERT INTO operations (owner, op_id, outcome, recorded_at, issued_cursor) VALUES (?1, ?2, 'unapplied', unixepoch(), ${VALIDATED_CURSOR})
        ON CONFLICT(owner, op_id) DO NOTHING`).bind(owner, opId, issuedCursor(opId)),
      db.prepare(RECEIPT).bind(owner, opId),
      ...(registerOwner ? [registerNewOwner(db, owner)] : []),
      ...retire(db, owner),
    ], { owner, opId });
    const settled = await receiptOf(result.results[0], opId);
    if (!settled) throw new CorruptStateError();
    return settled.outcome;
  }

  async function commit(owner: string, command: Command, next: State, registerOwner = false) {
    const db = primary();
    const results = await batch(db, [
      ...(registerOwner ? [registerNewOwner(db, owner)] : []),
      db.prepare(`INSERT INTO operations (owner, op_id, outcome, base_version, command, recorded_at, issued_cursor)
        VALUES (?1, ?2, 'applied', ?4, ?5, unixepoch(), ${VALIDATED_CURSOR})`).bind(owner, command.opId,
        issuedCursor(command.opId), command.baseVersion, JSON.stringify(await commandDigest(command))),
      ...intervalChanges(db, owner, command, next),
      db.prepare(SAVE_META).bind(owner, owner, command.baseVersion, next.version, JSON.stringify(next.presets),
        JSON.stringify(next.recent), JSON.stringify(next.hiddenTags), next.resume === null ? null : JSON.stringify(next.resume),
        next.carry, next.lastBoundary),
      ...retire(db, owner),
      db.prepare(`SELECT ${RECEIPT_CURSOR} AS cursor FROM operations WHERE owner = ?1`).bind(owner),
    ], { owner, opId: command.opId, committing: true });
    const cursor = results.at(-1)?.results[0]?.cursor;
    if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 1) throw new CorruptStateError();
    return cursor;
  }
  return { ownerStatus, linkLegacyOwner, load, receipt, settle, commit };
}
