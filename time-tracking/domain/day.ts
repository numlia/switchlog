import type { Interval } from './tracking.ts';
import { tagsOf } from './content.ts';

const SECOND = 1000;
const PER_MINUTE = 60;
const PER_HOUR = 60;
const MINUTE = PER_MINUTE * SECOND;
const HOUR = PER_HOUR * MINUTE;
export const DAY = 24 * HOUR;
const JST_OFFSET = 9 * HOUR;
const START_HOUR = 5;
const DAY_OFFSET = JST_OFFSET - START_HOUR * HOUR;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

// 日付欄と作業日の両方に西暦4桁で表示できる日本時間の範囲。
export const FIRST_WORKDAY = '0001-01-01';
const FIRST_TIME = Date.parse(FIRST_WORKDAY + 'T05:00:00+09:00');
export const LAST_TIME = Date.parse('9999-12-31T23:59:59.999+09:00');
export function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= FIRST_TIME && value <= LAST_TIME;
}

export function workday(at: number) {
  return new Date(at + DAY_OFFSET).toISOString().split('T')[0];
}

export function workdayStart(day: string) {
  const start = Date.parse(day + 'T00:00:00Z') - DAY_OFFSET;
  if (!ISO_DATE.test(day) || !Number.isFinite(start) || workday(start) !== day) {
    throw new RangeError('有効な作業日を指定してください。');
  }
  return start;
}

export function clockLabel(at: number, day: string) {
  const minutes = Math.floor((at - workdayStart(day)) / MINUTE);
  const hour = START_HOUR + Math.floor(minutes / PER_HOUR);
  return [hour, minutes % PER_HOUR].map(part => String(part).padStart(2, '0')).join(':');
}

function durationLabel(ms: number, unitMs: number, unit: string, unitsPerMajor: number, majorUnit: string) {
  if (ms > 0 && ms < unitMs) return `1${unit}未満`;
  const count = Math.floor(ms / unitMs);
  if (count < unitsPerMajor) return `${count}${unit}`;
  const major = `${Math.floor(count / unitsPerMajor)}${majorUnit}`;
  const remainder = count % unitsPerMajor;
  return remainder ? `${major}${remainder}${unit}` : major;
}

export function totalLabel(ms: number) {
  return durationLabel(ms, MINUTE, '分', PER_HOUR, '時間');
}

export function groupLabel(ms: number): string {
  if (ms >= HOUR) {
    const seconds = Math.floor((ms % MINUTE) / SECOND);
    return totalLabel(ms) + (seconds ? `${seconds}秒` : '');
  }
  return durationLabel(ms, SECOND, '秒', PER_MINUTE, '分');
}

export function tagGroupKey(tags: string[]) {
  return JSON.stringify([...tags].sort());
}

export function summarize(rows: Interval[], day: string, now: number) {
  const startOfDay = workdayStart(day);
  const endOfDay = startOfDay + DAY;
  const timeline = [];
  for (const row of rows) {
    const start = Math.max(row.start, startOfDay);
    const end = Math.min(row.end ?? now, endOfDay);
    if (end > start) timeline.push({ ...row, start, end });
  }
  timeline.sort((a, b) => a.start - b.start);

  const sums = new Map<string, { tags: string[]; ms: number }>();
  let total = 0;
  for (const row of timeline) {
    const tags = tagsOf(row.content);
    const key = tagGroupKey(tags);
    const group = sums.get(key);
    const duration = row.end - row.start;
    sums.set(key, { tags: group?.tags ?? tags, ms: (group?.ms ?? 0) + duration });
    total += duration;
  }
  // Mapの挿入順は最初の区間順。安定ソートで同時間の並びを保つ。
  const groups = [...sums.values()].sort((a, b) => b.ms - a.ms);
  return { timeline, groups, total };
}
