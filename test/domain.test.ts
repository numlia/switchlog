import type { Action, Interval, State } from '../time-tracking/domain/tracking.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { tagsOf, remember, presetLines, normalizeContent, visibleTags, recordLabel, forgetSuggestion } from '../time-tracking/domain/content.ts';
import { emptyState, transition, assertState, BusinessError, CorruptStateError } from '../time-tracking/domain/tracking.ts';
import { DAY, workday, workdayStart, summarize, clockLabel, groupLabel, totalLabel } from '../time-tracking/domain/day.ts';
import { propose, stepTime } from '../time-tracking/domain/history.ts';

type Edit = Extract<Action, { kind: 'edit' }>;

const M = 60_000;
const day = '2026-12-01';
const at = (time: string) => Date.parse(day + 'T' + time + '+09:00');
const start = at('10:00');
const row = <End extends number | null>(id: string, content: string, start: number, end: End, kind: Interval['kind'] = 'task') => ({ id, kind, content, start, end });
const initial = emptyState();
const act = (s: State, action: Action, minutes: number, id: string = action.kind) => transition(s, action, start + minutes * M, id);
const working = act(initial, { kind: 'start', content: ' #設計 A　' }, 0);
const interrupted = act(working, { kind: 'interrupt' }, 20);
const returned = act(interrupted, { kind: 'return' }, 35);
const ended = act(returned, { kind: 'stop' }, 60);
const sum = (s: Pick<State, 'rows'>) => summarize(s.rows, day, start + DAY);

/** @see ../docs/testing/perspectives/time-tracking/domain/content-test.md */
// Case: TC-001
test('content TC-001 全文を保ちタグだけ取り出す', () => {
  for (const [content, tags] of [['連絡', []], ['#案件A #レビュー', ['#案件A', '#レビュー']],
    ['#案件A #レビュー 初稿', ['#案件A', '#レビュー']], ['', []]] as const) {
    assert.equal(normalizeContent('　' + content + ' ', true), content);
    assert.deepEqual(tagsOf(content), tags);
  }
});
/** @see ../docs/testing/perspectives/time-tracking/domain/content-test.md */
// Case: TC-002
test('content TC-002 初出順、全角空白、重複、表記差', () => {
  assert.deepEqual(tagsOf('#レビュー　#案件A #レビュー 修正版'), ['#レビュー', '#案件A']);
  assert.deepEqual(tagsOf('#案件A #レビュー #a #A #Ａ ＃案件 #'), ['#案件A', '#レビュー', '#a', '#A', '#Ａ']);
});
/** @see ../docs/testing/perspectives/time-tracking/domain/content-test.md */
// Case: TC-003
test('content TC-003 最近6件とプリセットの独立', () => {
  const recent = [...'ABCDEFGB'].reduce<string[]>(remember, []);
  assert.deepEqual(recent, [...'BGFEDC']);
  assert.deepEqual(remember(recent, '　'), recent);
  assert.deepEqual(presetLines([' A', '', 'D　', 'A']), ['A', 'D']);
});

/** @see ../docs/testing/perspectives/time-tracking/domain/tracking-test.md */
// Case: TC-004
test('tracking TC-004 通常20分、割り込み15分、復帰25分', () => {
  const presets = act(interrupted, { kind: 'presets', lines: ['X'] }, 30);
  assert.deepEqual(presets.resume, { content: '#設計 A', elapsed: 20 * M });
  assert.deepEqual(presets.rows, interrupted.rows);
  assert.deepEqual(presets.recent, ['#設計 A']);
  assert.equal(returned.carry, 20 * M);
  assert.deepEqual(ended.rows.map(r => ((r.end ?? assert.fail()) - r.start) / M), [20, 15, 25]);
  assert.equal(ended.resume, null);
  assert.equal(ended.carry, 0);
  assert.deepEqual(sum(ended).groups, [{ tags: ['#設計'], ms: 45 * M }, { tags: [], ms: 15 * M }]);
});
/** @see ../docs/testing/perspectives/time-tracking/domain/tracking-test.md */
// Case: TC-005
test('tracking TC-005 無効操作、同時刻終了、タグ違いの切り替え', () => {
  for (const [s, action] of [[initial, { kind: 'return' }], [working, { kind: 'switch', content: ' #設計 A ' }],
    [working, { kind: 'switch', content: '　' }], [interrupted, { kind: 'interrupt' }], [interrupted, { kind: 'switch', content: '別' }]] as const) {
    const before = structuredClone(s);
    assert.throws(() => act(s, action, 30), BusinessError);
    assert.deepEqual(s, before);
  }
  const zero = act(working, { kind: 'stop' }, 0);
  assert.deepEqual(zero.rows, []);
  assert.equal(zero.lastBoundary, start);
  assert.throws(() => act(working, { kind: 'switch', content: '#相談 A' }, 0, working.rows[0].id),
    { code: 'business_rule', message: '区間の識別子が無効です。' });
  assert.equal(act(working, { kind: 'switch', content: '#相談 A' }, 1).rows.length, 2);
  const stop = act(interrupted, { kind: 'stop' }, 30);
  assert.equal(stop.resume, null);
  assert.ok(stop.rows.every(r => r.end !== null));
});
/** @see ../docs/testing/perspectives/time-tracking/domain/tracking-test.md */
// Case: TC-006
test('tracking TC-006 不正な復元と逆行', () => {
  const active = working.rows[0];
  assert.doesNotThrow(() => assertState({ ...working, rows: [{ ...active, content: '' }] }));
  assert.doesNotThrow(() => assertState({ ...interrupted, resume: { ...interrupted.resume, content: '' } }));
  for (const s of [{ ...working, rows: [active, { ...active, id: 'b' }] },
    { ...ended, rows: [...ended.rows, row('b', '重複', start, start + M)] },
    { ...working, rows: [{ ...active, content: '　' }] },
    { ...working, rows: [{ ...active, start: 1.5 }] }, { ...interrupted, resume: null },
    { ...interrupted, resume: { ...interrupted.resume, content: '　' } }]) {
    assert.throws(() => assertState(s), CorruptStateError);
  }
  assert.throws(() => act(returned, { kind: 'stop' }, 34), BusinessError);
  assert.equal(returned.lastBoundary, start + 35 * M);
});

/** @see ../docs/testing/perspectives/time-tracking/domain/day-test.md */
// Case: TC-001
test('day TC-001 05時境界と深夜の表示', () => {
  const morning = workdayStart(day);
  assert.equal(morning, at('05:00'));
  assert.equal(workday(morning - 1), '2026-11-30');
  assert.equal(workday(morning), day);
  const cross = row('a', '作業', morning - 10 * M, morning + 10 * M);
  for (const d of ['2026-11-30', day]) assert.equal(summarize([cross], d, morning + DAY).total, 10 * M);
  assert.equal(cross.start, morning - 10 * M);
  assert.equal(summarize([cross], day, morning + 8 * M).total, 10 * M);
  assert.equal(summarize([{ ...cross, end: null }], day, morning + 8 * M).total, 8 * M);
  const ancient = row('old', '作業', Number.MIN_SAFE_INTEGER, morning);
  assert.throws(() => assertState({ ...initial, rows: [ancient] }), CorruptStateError);
  assert.throws(() => propose(initial, { ...ancient, kind: 'add' }, morning, 'old'), BusinessError);
  assert.equal(clockLabel(morning + DAY, day), '29:00');
  assert.equal(clockLabel(at('00:30') + DAY, day), '24:30');
  assert.equal(summarize([row('a', '深夜', at('23:40'), at('01:10') + DAY)], day, morning + DAY).total, 90 * M);
  assert.deepEqual(summarize([row('b', '翌日', morning + DAY, null)], day, morning + 2 * DAY).timeline, []);
});
/** @see ../docs/testing/perspectives/time-tracking/domain/day-test.md */
// Case: TC-002
test('day TC-002 タグ集合ごとの移動とラベル更新', () => {
  const rows = [row('b', '#案件B #レビュー 初稿', start + 30 * M, start + 45 * M),
    row('a2', '#レビュー #案件A 修正版', start + 20 * M, start + 30 * M),
    row('a1', '#案件A #レビュー 初稿', start, start + 20 * M)];
  let s: State = { ...initial, rows };
  assert.deepEqual(sum(s).groups, [{ tags: ['#案件A', '#レビュー'], ms: 30 * M }, { tags: ['#案件B', '#レビュー'], ms: 15 * M }]);
  s = propose(s, { kind: 'edit', id: 'a2', content: '#レビュー #案件B 修正版', link: true }, start + DAY, 'e').state;
  assert.deepEqual(sum(s).groups, [{ tags: ['#レビュー', '#案件B'], ms: 25 * M }, { tags: ['#案件A', '#レビュー'], ms: 20 * M }]);
  const renamed = propose(s, { kind: 'edit', id: 'a1', content: '#案件A #レビュー 再読', link: true }, start + DAY, 'f').state;
  assert.deepEqual(sum(renamed).groups, sum(s).groups);
  assert.equal(sum(renamed).total, 45 * M);
  assert.equal(renamed.recent[0], '#案件A #レビュー 再読');
  const distinct = ['連絡', '#タグなし', '#開発 #相談', '#開発＋相談'];
  const equalLengths = distinct.map((c, i) => row(String(i), c, start + i * M, start + i * M + 999));
  assert.deepEqual(sum({ rows: equalLengths.toReversed() }).groups.map(g => g.tags), [[], ['#タグなし'], ['#開発', '#相談'], ['#開発＋相談']]);
  const combinations = [['#開発 #相談 #案件A', 30], ['#開発 #相談 #案件B', 15], ['#開発 #案件A', 5], ['#開発 #相談', 7], ['連絡', 3]] as const;
  const segments = combinations.map(([content, minutes], i) => row(String(i), content, start + i * 30 * M, start + (i * 30 + minutes) * M));
  const result = sum({ rows: segments });
  assert.equal(result.total, 60 * M);
  assert.deepEqual(result.groups.map(g => g.ms / M), [30, 15, 7, 5, 3]);
});
/** @see ../docs/testing/perspectives/time-tracking/domain/day-test.md */
// Case: TC-003
test('day TC-003 合算後の秒表示と計測中を含む全体', () => {
  for (const [ms, label] of [[40_000, '1分20秒'], [600, '1秒']] as const) {
    const group = sum({ rows: [row('a', '#x', start, start + ms), row('b', '#x #x', start + M, start + M + ms)] }).groups[0];
    assert.equal(group.ms, ms * 2);
    assert.equal(groupLabel(group.ms), label);
  }
  for (const [ms, total, group] of [
    [0, '0分', '0秒'], [999, '1分未満', '1秒未満'], [M - 1, '1分未満', '59秒'],
    [M, '1分', '1分'], [60 * M - 1, '59分', '59分59秒'], [60 * M, '1時間', '1時間'],
    [60 * M + 1_999, '1時間', '1時間1秒'], [90 * M + 10_000, '1時間30分', '1時間30分10秒'],
    [100 * M, '1時間40分', '1時間40分'], [180 * M, '3時間', '3時間'],
  ] as const) {
    assert.equal(totalLabel(ms), total);
    assert.equal(groupLabel(ms), group);
  }
  assert.deepEqual(summarize([row('a', '現在', start, null)], day, start).groups, []);
  assert.equal(totalLabel(summarize([row('a', '過去', start, start + 360 * M), row('b', '現在', start + 360 * M, null)], day, start + 380 * M).total), '6時間20分');
});

const history = { ...initial, rows: [row('interrupt', '', at('10:20'), at('10:35'), 'interrupt'),
  row('design', '#設計', at('10:35'), at('11:00'))] };
const revise = (s: State, patch: Partial<Edit>) => propose(s, { kind: 'edit', id: 'interrupt', link: true, content: '', ...patch }, start + DAY, 'edit');
const moved = revise(history, { end: at('10:40') });
const gap = revise(moved.state, { end: at('10:35'), link: false }).state;
/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-005
test('history TC-005 接する隣の境目の連動', () => {
  assert.deepEqual(moved.changed.toSorted(), ['design', 'interrupt']);
  assert.deepEqual(moved.state.rows.map(r => (r.end ?? assert.fail()) - r.start), [20 * M, 20 * M]);
  assert.equal(sum(moved.state).total, 40 * M);
  assert.equal(history.rows[1].start, at('10:35'));
});
/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-006
test('history TC-006 空白を作って手動追加', () => {
  assert.equal(sum(gap).total, 35 * M);
  const added = propose(gap, { kind: 'add', content: '連絡', start: at('10:35'), end: at('10:40') }, start + DAY, 'manual');
  assert.deepEqual(added.changed, ['manual']);
  assert.equal(sum(added.state).total, 40 * M);
  assert.deepEqual(added.state.recent, ['連絡']);
});
/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-007
test('history TC-007 不正な範囲、空欄と稼働中の端', () => {
  for (const [s, patch] of [[history, { end: at('11:00') }], [history, { end: at('10:40'), link: false }],
    [history, { end: at('10:20') }], [history, { end: start + 2 * DAY }], [history, { id: 'design', content: '　' }],
    [working, { id: 'start', content: '　' }], [working, { id: 'start', content: '#設計', end: start + M }],
    [working, { id: 'start', content: '#設計', start: start + 2 * DAY }],
    [interrupted, { start: at('10:19') }]] as const) {
    const before = structuredClone(s);
    assert.throws(() => revise(s, patch), BusinessError);
    assert.deepEqual(s, before);
  }
  assert.throws(() => propose(gap, { kind: 'add', content: '　', start: at('10:35'), end: at('10:40') }, start + DAY, 'blank'), BusinessError);
  for (const id of ['design', '　']) {
    assert.throws(() => propose(gap, { kind: 'add', content: '連絡', start: at('10:35'), end: at('10:40') }, start + DAY, id),
      { code: 'business_rule', message: '区間の識別子が無効です。' });
  }
  const named = revise(interrupted, { id: 'interrupt', content: '電話' }).state;
  const cleared = revise(named, { id: 'interrupt', content: '' }).state;
  assert.deepEqual(cleared.resume, interrupted.resume);
  assert.equal(cleared.rows.at(-1)?.content, '');
});
/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-007
test('history TC-007 計測中の開始を直し、実績と操作の時刻を保つ', () => {
  const earlier = revise(working, { id: 'start', content: '#設計 A', start: at('04:55') }).state;
  assert.equal(earlier.rows[0].end, null);
  assert.equal(summarize(earlier.rows, '2026-11-30', start).total, 5 * M);
  assert.equal(summarize(earlier.rows, day, start).total, 5 * 60 * M);
  assert.throws(() => act(earlier, { kind: 'stop' }, -1), BusinessError);
  assert.equal(act(earlier, { kind: 'stop' }, 1).rows[0].end, at('10:01'));

  const later = revise(interrupted, { start: at('10:23') }).state;
  assert.deepEqual(later.rows[0], interrupted.rows[0]);
  assert.deepEqual(later.resume, interrupted.resume);
  assert.throws(() => act(later, { kind: 'return' }, 22), BusinessError);
  const back = act(later, { kind: 'return' }, 35);
  const adjusted = revise(back, { id: 'return', content: '#設計 A', start: at('10:40') }).state;
  assert.equal(adjusted.carry, 20 * M);
  assert.equal(adjusted.carry + at('10:50') - (adjusted.rows.at(-1)?.start ?? assert.fail()), 30 * M);
  assert.equal(sum(act(adjusted, { kind: 'stop' }, 50)).total, 42 * M);
});
/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-008
test('history TC-008 5分目盛りと変更しない端の精度', () => {
  for (const [from, direction, to, offset = 0] of [['17:26', 1, '17:30'], ['17:26', -1, '17:25'],
    ['17:30', 1, '17:35'], ['17:30', -1, '17:25'], ['23:58', 1, '00:00', DAY], ['04:58', 1, '05:00']] as const) {
    assert.equal(stepTime(at(from), direction), at(to) + offset);
  }
  const fine = { ...initial, rows: [row('x', '確認', start + 174, start + 40_174)], recent: ['前', '確認'] };
  const renamed = revise(fine, { id: 'x', content: '再読' }).state;
  assert.deepEqual(renamed.rows[0], { ...fine.rows[0], content: '再読' });
  assert.equal(renamed.recent[0], '再読');
  assert.deepEqual(revise(renamed, { id: 'x', content: '再読', end: start + M }).state.recent, renamed.recent);
});

const forget = (state: State, source: 'recent' | 'tags', value: string) => forgetSuggestion(state, { kind: 'forgetSuggestion', source, value });
const remove = (state: State, id: string) => propose(state, { kind: 'deleteRecord', id }, start + DAY, 'delete');

/** @see ../docs/testing/perspectives/time-tracking/domain/content-test.md */
// Case: TC-004
test('content TC-004 同名の最近・タグ・プリセットのうち指定した候補だけを消す', () => {
  const state = { ...initial, rows: [row('old', '過去', start - M, start), row('a', '#設計', start, start + M)],
    recent: ['#設計'], presets: ['#設計'] };
  const recent = forget(state, 'recent', ' #設計　');
  assert.deepEqual(recent, { ...state, recent: [] });
  assert.deepEqual(visibleTags(recent.rows, recent.hiddenTags), ['#設計']);
  const hidden = forget(state, 'tags', '#設計');
  assert.deepEqual(hidden, { ...state, hiddenTags: ['#設計'] });
  assert.deepEqual(visibleTags(hidden.rows, hidden.hiddenTags), []);
  assert.deepEqual(sum(hidden), sum(state));
  assert.throws(() => forget(hidden, 'tags', '#設計'), BusinessError);
  assert.throws(() => forget(recent, 'recent', '#設計'), BusinessError);
});

/** @see ../docs/testing/perspectives/time-tracking/domain/content-test.md */
// Case: TC-005
test('content TC-005 再利用した全文と新たに加えたタグだけが候補に戻る', () => {
  const value = '#A #a #Ａ 初稿';
  const began = act(initial, { kind: 'start', content: value }, 0);
  const hidden = forget(forget(began, 'recent', value), 'tags', '#A');
  const pause = act(hidden, { kind: 'interrupt' }, 4);
  const resumed = act(pause, { kind: 'return' }, 6);
  assert.deepEqual(visibleTags(resumed.rows, resumed.hiddenTags), ['#a', '#Ａ']);
  assert.deepEqual(resumed.recent, []);
  const timed = revise(resumed, { id: 'start', content: value, start: start + M, link: false }).state;
  assert.deepEqual(timed.recent, []);
  assert.deepEqual(timed.hiddenTags, ['#A']);
  const relabeled = revise(timed, { id: 'start', content: '#A #a 再読' }).state;
  assert.deepEqual(relabeled.hiddenTags, ['#A']);
  const switched = act(relabeled, { kind: 'switch', content: '#A 再使用' }, 9);
  assert.deepEqual(switched.hiddenTags, []);
  const stopped = act(forget(switched, 'tags', '#A'), { kind: 'stop' }, 10);
  const added = propose(stopped, { kind: 'add', start: start - M, end: start, content: value }, start + DAY, 'new').state;
  assert.deepEqual(added.hiddenTags, []);
  assert.equal(added.recent[0], value);
  const labeled = revise(forget(added, 'tags', '#Ａ'), { id: 'start', content: '#A #Ａ' }).state;
  assert.deepEqual(labeled.hiddenTags, []);
  const started = act(forget(labeled, 'tags', '#Ａ'), { kind: 'start', content: value }, 12, 'again');
  assert.deepEqual(started.hiddenTags, []);
  assert.equal(started.recent[0], value);
  const only = { ...initial, rows: [row('only', '#唯一', start, start + M)], recent: ['#唯一'] };
  const erased = remove(only, 'only').state;
  assert.deepEqual(visibleTags(erased.rows, erased.hiddenTags), []);
  assert.deepEqual(erased.recent, only.recent);
});

/** @see ../docs/testing/perspectives/time-tracking/domain/content-test.md */
// Case: TC-006
test('content TC-006 空の通常作業と割り込みの表示名を区別する', () => {
  for (const [kind, content, label] of [['task', '#設計 原稿', '#設計 原稿'], ['task', '', '作業内容なし'], ['interrupt', '', '割り込み']] as const) {
    const item = row('id', content, start, start + M, kind);
    assert.equal(recordLabel(item), label);
    assert.equal(item.content, content);
    if (!content) assert.deepEqual(tagsOf(item.content), []);
  }
});

/** @see ../docs/testing/perspectives/time-tracking/domain/tracking-test.md */
// Case: TC-007
test('tracking TC-007 無名4分・割り込み2分・復帰3分の経過と日計', () => {
  for (const content of ['', '　 ']) {
    const began = act(initial, { kind: 'start', content }, 0);
    const pause = act(began, { kind: 'interrupt' }, 4);
    assert.deepEqual(pause.resume, { content: '', elapsed: 4 * M });
    const resumed = act(JSON.parse(JSON.stringify(pause)), { kind: 'return' }, 6);
    const now = start + 9 * M;
    assert.equal(resumed.carry + now - (resumed.rows.at(-1)?.start ?? assert.fail()), 7 * M);
    assert.deepEqual(resumed.rows, [row('start', '', start, at('10:04')), row('interrupt', '', at('10:04'), at('10:06'), 'interrupt'),
      row('return', '', at('10:06'), null)]);
    assert.deepEqual(resumed.recent, []);
    assert.deepEqual(summarize(resumed.rows, day, now).groups, [{ tags: [], ms: 9 * M }]);
    assert.equal(summarize(resumed.rows, day, now).total, 9 * M);
  }
});

/** @see ../docs/testing/perspectives/time-tracking/domain/tracking-test.md */
// Case: TC-008
test('tracking TC-008 除外タグは重複のない正規化済みのタグ配列を受け入れる', () => {
  for (const hiddenTags of [[], ['#A', '#a', '#Ａ']]) assert.doesNotThrow(() => assertState({ ...initial, hiddenTags }));
  const { hiddenTags: omitted, ...legacy } = initial;
  assert.throws(() => assertState(legacy), CorruptStateError);
  for (const hiddenTags of [null, '#A', [0], [''], ['　'], ['A'], ['#'], ['#A '], ['#A','#A'], ['#A 作業'], ['#A #B']] as const) {
    assert.throws(() => assertState({ ...initial, hiddenTags }), CorruptStateError);
  }
});

/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-009
test('history TC-009 初回命名は現在の区間だけに作用し、終了済みの無名作業は時刻だけ直せる', () => {
  const began = act(initial, { kind: 'start', content: '' }, 0);
  const edit = (state: State, id: string, now: number) => propose(state, { kind: 'edit', id, content: '#設計 初稿', link: false }, now, 'name');
  const named = edit(began, 'start', at('10:05'));
  assert.deepEqual(named.changed, ['start']);
  assert.deepEqual(named.state.rows, [row('start', '#設計 初稿', start, null)]);
  assert.deepEqual(named.state.recent, ['#設計 初稿']);
  assert.equal(summarize(named.state.rows, day, at('10:05')).total, 5 * M);
  const pause = act(began, { kind: 'interrupt' }, 4);
  const resumed = act(pause, { kind: 'return' }, 6);
  const renamed = edit(resumed, 'return', at('10:09'));
  assert.deepEqual(renamed, { changed: ['return'], state: { ...resumed, recent: ['#設計 初稿'],
    rows: [resumed.rows[0], resumed.rows[1], { ...resumed.rows[2], content: '#設計 初稿' }] } });
  const moved = revise(resumed, { id: 'start', content: '', start: start + M, link: false }).state;
  assert.deepEqual(moved.rows[0], { ...resumed.rows[0], start: start + M });
  assert.deepEqual(moved.recent, []);
});

/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-010
test('history TC-010 終了済みの1件だけを削除し、日別時間・隣の時刻・退避状態を保つ', () => {
  const ten = row('ten', '最初', start, at('10:10'));
  const twenty = row('twenty', '次', ten.end, at('10:30'));
  const before = { ...initial, rows: [ten, twenty], presets: ['案'], recent: ['次'], hiddenTags: ['#抑止'] };
  const after = remove(before, 'ten');
  assert.equal(sum(before).total, 30 * M);
  assert.deepEqual(after, { state: { ...before, rows: [twenty] }, changed: ['ten'] });
  assert.equal(sum(after.state).total, 20 * M);
  const cross = { ...initial, rows: [row('cross', '', at('04:55'), at('05:05'))] };
  const erased = remove(cross, 'cross').state;
  for (const date of ['2026-11-30', day]) {
    assert.equal(summarize(cross.rows, date, start).total, 5 * M);
    assert.equal(summarize(erased.rows, date, start).total, 0);
  }
  const removed = remove(interrupted, 'start').state;
  assert.deepEqual(removed, { ...interrupted, rows: [interrupted.rows[1]] });
  const restored = act(removed, { kind: 'return' }, 35);
  assert.equal(restored.carry, 20 * M);
  assert.equal(restored.rows.at(-1)?.content, '#設計 A');
  assert.deepEqual(remove({ ...initial, rows: [row('zero', '', -1, 0)] }, 'zero').state.rows, []);
});

/** @see ../docs/testing/perspectives/time-tracking/domain/history-test.md */
// Case: TC-011
test('history TC-011 過去日の表示が閉じていても元の計測中区間と不在の区間は削除できない', () => {
  const before = structuredClone(working);
  const [display] = summarize(working.rows, day, start + DAY).timeline;
  assert.equal(display.end, workdayStart(day) + DAY);
  for (const id of [display.id, 'missing']) assert.throws(() => remove(working, id), BusinessError);
  assert.deepEqual(working, before);
});
