import type { Action, Interval, State } from './tracking.ts';

export const RECENT_LIMIT = 6;

export class BusinessError extends Error {
  readonly code = 'business_rule';

  constructor(message: string) {
    super(message);
    this.name = 'BusinessError';
  }
}

export function normalizeContent(content: string, allowEmpty = false) {
  if (typeof content !== 'string') throw new BusinessError('作業内容を文字列で入力してください。');
  const trimmed = content.trim();
  if (!allowEmpty && !trimmed) throw new BusinessError('作業内容を入力してください。');
  return trimmed;
}

export function recordLabel(row: Pick<Interval, 'kind' | 'content'>) {
  return row.content || (row.kind === 'interrupt' ? '割り込み' : '作業内容なし');
}

export function tagsOf(content: string) {
  const words = normalizeContent(content, true).split(/\s+/u);
  return [...new Set(words.filter(word => word.startsWith('#') && word.length > 1))];
}

export function visibleTags(rows: Pick<Interval, 'content'>[], hiddenTags: string[]) {
  const used = new Set(rows.flatMap(row => tagsOf(row.content)));
  const hidden = new Set(hiddenTags);
  return [...used].filter(tag => !hidden.has(tag));
}

export function reactivateTags(hiddenTags: string[], before: string, after: string) {
  const previous = new Set(tagsOf(before));
  const added = new Set(tagsOf(after).filter(tag => !previous.has(tag)));
  return hiddenTags.filter(tag => !added.has(tag));
}

export function forgetSuggestion(state: State, action: Extract<Action, { kind: 'forgetSuggestion' }>): State {
  const value = normalizeContent(action.value);
  if (action.source === 'recent' && state.recent.includes(value)) {
    return { ...state, recent: state.recent.filter(entry => entry !== value) };
  }
  if (action.source === 'tags' && visibleTags(state.rows, state.hiddenTags).includes(value)) {
    return { ...state, hiddenTags: [...state.hiddenTags, value] };
  }
  throw new BusinessError('削除する候補が見つかりません。');
}

export function remember(recent: string[], content: string) {
  const entry = normalizeContent(content, true);
  if (!entry) return recent;
  return [entry, ...recent.filter(previous => previous !== entry)].slice(0, RECENT_LIMIT);
}

export function presetLines(lines: string[]) {
  if (!Array.isArray(lines)) throw new BusinessError('プリセットを行ごとに入力してください。');
  const entries = lines.map(line => normalizeContent(line, true));
  return [...new Set(entries.filter(Boolean))];
}
