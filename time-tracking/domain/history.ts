import type { Action, Interval, State } from './tracking.ts';
import { BusinessError, normalizeContent, reactivateTags, remember } from './content.ts';
import { assertNewIntervalId, assertState, CorruptStateError } from './tracking.ts';

import { validTime } from './day.ts';

export type HistoryAction = Extract<Action, { kind: 'edit' | 'add' | 'deleteRecord' }>;

const STEP_MS = 5 * 60 * 1000;

export function stepTime(at: number, direction: 1 | -1) {
  if (!validTime(at) || (direction !== 1 && direction !== -1)) {
    throw new BusinessError('5分送りの時刻と方向を確認してください。');
  }
  const grid = direction === 1 ? Math.floor(at / STEP_MS) : Math.ceil(at / STEP_MS);
  const result = (grid + direction) * STEP_MS;
  if (!validTime(result)) throw new BusinessError('指定できる時刻の範囲を超えています。');
  return result;
}

export function linkedNeighbors(rows: Interval[], target: Interval) {
  if (target.end === null) return { before: null, after: null };
  return {
    before: rows.find(row => row.end === target.start) ?? null,
    after: rows.find(row => row.end !== null && row.start === target.end) ?? null
  };
}

export class LinkedIntervalOrderError extends BusinessError {}

function checkSpan(start: number, end: number | null, at: number, neighbor?: 'before' | 'after') {
  if (!validTime(start) || end === null || !validTime(end)) {
    throw new BusinessError('開始と終了の時刻を確認してください。');
  }
  if (end <= start) {
    if (neighbor === 'before') {
      const order = end === start ? 'と同じ時刻' : 'より前';
      throw new LinkedIntervalOrderError('前の記録の終了が開始' + order + 'になります。');
    }
    if (neighbor === 'after') {
      const order = start === end ? 'と同じ時刻' : 'より後';
      throw new LinkedIntervalOrderError('次の記録の開始が終了' + order + 'になります。');
    }
    throw new BusinessError('終了は開始より後の時刻にしてください。');
  }
  if (end > at) throw new BusinessError('未来の時刻は記録できません。');
}

function editRows(rows: Interval[], target: Interval, action: Extract<Action, { kind: 'edit' }>, at: number, content: string) {
  const start = action.start === undefined ? target.start : action.start;
  const end = action.end === undefined ? target.end : action.end;
  if (target.end === null) {
    if (action.end !== undefined) throw new BusinessError('計測中の終了時刻は変更できません。');
    if (action.start !== undefined) {
      if (!validTime(start)) throw new BusinessError('開始時刻を確認してください。');
      if (start > at) throw new BusinessError('未来の時刻は記録できません。');
    }
  } else {
    checkSpan(start, end, at);
  }
  const neighbors = action.link ? linkedNeighbors(rows, target) : { before: null, after: null };
  return rows.map(row => {
    if (row === target && (start !== row.start || end !== row.end || content !== row.content)) {
      return { ...row, start, end, content };
    }
    if (row === neighbors.before && row.end !== start) {
      checkSpan(row.start, start, at, 'before');
      return { ...row, end: start };
    }
    if (row === neighbors.after && end !== null && row.start !== end) {
      checkSpan(end, row.end, at, 'after');
      return { ...row, start: end };
    }
    return row;
  });
}

export function propose(state: State, action: HistoryAction, at: number, id: string): { state: State; changed: string[] } {
  assertState(state);
  if (!validTime(at)) throw new BusinessError('現在時刻を確認できません。');
  if (action?.kind === 'deleteRecord') {
    const target = state.rows.find(row => row.id === action.id);
    if (!target) throw new BusinessError('削除する記録が見つかりません。');
    if (target.end === null) throw new BusinessError('計測中の記録は削除できません。');
    return { state: { ...state, rows: state.rows.filter(row => row !== target) }, changed: [target.id] };
  }
  let rows: Interval[];
  let recent = state.recent;
  let hiddenTags = state.hiddenTags;
  let lastBoundary = state.lastBoundary;
  if (action?.kind === 'edit') {
    const target = state.rows.find(row => row.id === action.id);
    if (!target) throw new BusinessError('編集する記録が見つかりません。');
    const content = normalizeContent(action.content, target.kind === 'interrupt' || target.content === '');
    rows = editRows(state.rows, target, action, at, content);
    if (target.end === null && action.start !== undefined) {
      // 開始を早めても、すでに受理した計測操作より前でタイマーを終了させない。
      lastBoundary = Math.max(lastBoundary ?? action.start, action.start);
    }
    if (content !== target.content) {
      recent = remember(recent, content);
      hiddenTags = reactivateTags(hiddenTags, target.content, content);
    }
  } else if (action?.kind === 'add') {
    assertNewIntervalId(state.rows, id);
    const content = normalizeContent(action.content);
    checkSpan(action.start, action.end, at);
    rows = [...state.rows, { id, kind: 'task', content, start: action.start, end: action.end }];
    recent = remember(recent, content);
    hiddenTags = reactivateTags(hiddenTags, '', content);
  } else {
    throw new BusinessError('履歴の編集・追加・削除を指定してください。');
  }
  const next = { ...state, rows, recent, hiddenTags, lastBoundary };
  try {
    // 元状態・区間の長さ・識別子は検証済み。移動先と他の記録との重なりを調べる。
    assertState(next);
  } catch (error) {
    if (error instanceof CorruptStateError) throw new BusinessError('他の記録と時刻が重なっています。');
    throw error;
  }
  return { state: next, changed: rows.filter((row, index) => row !== state.rows[index]).map(row => row.id) };
}
