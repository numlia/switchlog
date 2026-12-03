import { BusinessError, normalizeContent, presetLines, reactivateTags, RECENT_LIMIT, remember, tagsOf } from './content.ts';
import { validTime } from './day.ts';

export { BusinessError };

export interface Interval {
  id: string;
  kind: 'task' | 'interrupt';
  content: string;
  start: number;
  end: number | null;
}

export interface Resume {
  content: string;
  elapsed: number;
}

export interface State {
  version: number;
  rows: Interval[];
  presets: string[];
  recent: string[];
  hiddenTags: string[];
  resume: Resume | null;
  carry: number;
  lastBoundary: number | null;
}

export type Action =
  | { kind: 'start' | 'switch'; content: string }
  | { kind: 'interrupt' | 'return' | 'stop' }
  | { kind: 'presets'; lines: string[] }
  | { kind: 'edit'; id: string; content: string; start?: number; end?: number; link: boolean }
  | { kind: 'add'; content: string; start: number; end: number }
  | { kind: 'deleteRecord'; id: string }
  | { kind: 'forgetSuggestion'; source: 'recent' | 'tags'; value: string };

type Segment = Pick<State, 'resume' | 'carry'> & Partial<Pick<State, 'recent' | 'hiddenTags'>>
  & { kind: Interval['kind'] | null; content: string };

export class CorruptStateError extends Error {
  readonly code = 'corrupt_state';

  constructor(message = '保存された記録に不整合があります。') {
    super(message);
    this.name = 'CorruptStateError';
  }
}

export function emptyState(): State {
  return { version: 0, rows: [], presets: [], recent: [], hiddenTags: [], resume: null, carry: 0, lastBoundary: null };
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const validCount = (value: unknown): value is number => integer(value) && value >= 0;
const validText = (value: unknown): value is string => typeof value === 'string' && value === value.trim();
export const validIdentifier = (value: unknown): value is string => validText(value) && value.length > 0;
const validList = (list: unknown): list is string[] => Array.isArray(list) && list.every(value => validText(value) && value.length > 0)
  && new Set(list).size === list.length;

function validRow(row: unknown): row is Interval {
  return record(row) && validIdentifier(row.id)
    && (row.kind === 'task' || row.kind === 'interrupt') && validText(row.content)
    && validTime(row.start) && (row.end === null || (validTime(row.end) && row.end > row.start));
}

export function assertState(state: unknown): asserts state is State {
  if (!record(state) || !validCount(state.version) || !validCount(state.carry) || !Array.isArray(state.rows)
      || (state.lastBoundary !== null && !validTime(state.lastBoundary))
      || !validList(state.presets) || !validList(state.recent) || state.recent.length > RECENT_LIMIT
      || !validList(state.hiddenTags) || !state.hiddenTags.every(tag => tagsOf(tag)[0] === tag)) {
    throw new CorruptStateError();
  }
  if (!state.rows.every(validRow)) throw new CorruptStateError();
  const ordered = [...state.rows].sort((a, b) => a.start - b.start);
  const ids = new Set<string>();
  let previousEnd = -Infinity;
  for (const row of ordered) {
    if (ids.has(row.id) || row.start < previousEnd) throw new CorruptStateError();
    ids.add(row.id);
    previousEnd = row.end ?? Infinity;
  }
  const active = ordered.find(row => row.end === null);
  if (active && (state.lastBoundary === null || active.start > state.lastBoundary)) throw new CorruptStateError();
  if (active?.kind !== 'task' && state.carry !== 0) throw new CorruptStateError();
  if (active?.kind === 'interrupt') {
    if (!record(state.resume) || !validText(state.resume.content) || !validCount(state.resume.elapsed)) {
      throw new CorruptStateError();
    }
  } else if (state.resume !== null) {
    throw new CorruptStateError();
  }
}

export function assertNewIntervalId(rows: Interval[], id: string) {
  if (!validIdentifier(id) || rows.some(row => row.id === id)) {
    throw new BusinessError('区間の識別子が無効です。');
  }
}

function endCurrent(rows: Interval[], active: Interval | undefined, at: number) {
  if (!active) return rows;
  if (active.start === at) return rows.filter(row => row.id !== active.id);
  return rows.map(row => row.id === active.id ? { ...row, end: at } : row);
}

function nextSegment(state: State, action: Action, active: Interval | undefined, at: number): Segment {
  const invalid = () => new BusinessError('現在の計測状態ではこの操作を実行できません。');
  switch (action?.kind) {
    case 'start':
    case 'switch': {
      if (action.kind === 'start' ? active : active?.kind !== 'task') throw invalid();
      const content = normalizeContent(action.content, action.kind === 'start');
      if (active?.content === content) throw new BusinessError('別の作業内容を入力してください。');
      return { kind: 'task', content, resume: null, carry: 0, recent: remember(state.recent, content),
        hiddenTags: reactivateTags(state.hiddenTags, '', content) };
    }
    case 'interrupt': {
      if (active?.kind !== 'task') throw invalid();
      const resume = { content: active.content, elapsed: state.carry + (at - active.start) };
      return { kind: 'interrupt', content: '', resume, carry: 0 };
    }
    case 'return':
      if (active?.kind !== 'interrupt' || state.resume === null) throw invalid();
      return { kind: 'task', content: state.resume.content, resume: null, carry: state.resume.elapsed };
    case 'stop':
      if (!active) throw invalid();
      return { kind: null, content: '', resume: null, carry: 0 };
    default:
      throw invalid();
  }
}

export function transition(state: State, action: Action, at: number, id: string): State {
  assertState(state);
  if (!validTime(at)) throw new BusinessError('計測時刻を確定できません。');
  if (action?.kind === 'presets') return { ...state, presets: presetLines(action.lines) };
  if (state.lastBoundary !== null && at < state.lastBoundary) {
    throw new BusinessError('直前の計測時刻より前の操作は記録できません。');
  }
  const active = state.rows.find(row => row.end === null);
  const { kind, content, resume, carry, recent = state.recent, hiddenTags = state.hiddenTags }
    = nextSegment(state, action, active, at);
  const closed = endCurrent(state.rows, active, at);
  if (kind) {
    if (closed.some(row => row.end !== null && row.end > at)) throw new BusinessError('この時刻には既に記録があります。');
    assertNewIntervalId(state.rows, id);
  }
  const rows = kind ? [...closed, { id, kind, content, start: at, end: null }] : closed;
  const result = { ...state, rows, resume, carry, recent, hiddenTags, lastBoundary: at };
  assertState(result);
  return result;
}
