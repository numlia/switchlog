import type { Action, Interval, State } from '../time-tracking/domain/tracking.ts';
import type { Session, SessionSnapshot } from './session.ts';
import { BusinessError, recordLabel } from '../time-tracking/domain/content.ts';
import { workday } from '../time-tracking/domain/day.ts';
import { LinkedIntervalOrderError, linkedNeighbors, propose, stepTime } from '../time-tracking/domain/history.ts';

const JST_MS = 9 * 60 * 60 * 1000;
const EDGES = { start: '開始', end: '終了' };
type EditorChange = Extract<Action, { kind: 'add' | 'edit' }>;
type Selection = {
  account: string; state: State; row: Interval | null; previewId: string;
};
type EditorOptions = {
  session: Session;
  snapshot: () => SessionSnapshot;
  attachPicker: (container: HTMLElement, input: HTMLInputElement) => { render(): void; close(): void };
};

export function element<E extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): E {
  const found = root.querySelector<E>(selector);
  if (!found) throw new Error('画面の要素が見つかりません: ' + selector);
  return found;
}
const $ = element;

function jstFields(at: number) {
  const [date, fullTime] = new Date(at + JST_MS).toISOString().split('T');
  const time = fullTime.slice(0, 'HH:mm'.length);
  const exact = fullTime.replace(/Z$/u, '').replace(/\.000$/u, '').replace(/^(\d\d:\d\d):00$/u, '$1');
  return { date, time, exact, label: date + ' ' + exact };
}

function neighborRange(row: Interval) {
  if (row.end === null) throw new Error('連動先の終了時刻が見つかりません。');
  const start = jstFields(row.start);
  const end = jstFields(row.end);
  return start.date === end.date ? start.exact + '〜' + end.exact : start.label + '〜' + end.label;
}

function createEdge(name: keyof typeof EDGES, changed: () => void) {
  const label = EDGES[name];
  const field = element<HTMLFieldSetElement>('fieldset', $<HTMLTemplateElement>('#edge-template').content).cloneNode(true) as HTMLFieldSetElement;
  const date = element<HTMLInputElement>('[type=date]', field);
  const time = element<HTMLInputElement>('[type=time]', field);
  element('legend', field).textContent = label;
  date.id = 'edit-' + name + '-date';
  time.id = 'edit-' + name + '-time';
  date.setAttribute('aria-label', label + '日');
  time.setAttribute('aria-label', label + '時刻');
  const value = () => Date.parse(date.value + 'T' + time.value + ':00+09:00');
  let original: number | null | undefined;
  let dirty = false;

  function show(at: number | null | undefined, selectedDay = '') {
    const parts = at == null ? { date: selectedDay, time: '' } : jstFields(at);
    date.value = parts.date;
    time.value = parts.time;
  }

  function onChange() {
    dirty = true;
    changed();
  }

  field.addEventListener('input', onChange);
  for (const button of field.querySelectorAll('button')) {
    const direction = Number(button.dataset.direction);
    if (direction !== 1 && direction !== -1) throw new Error('時刻の調整方向が不正です。');
    button.setAttribute('aria-label', label + 'を' + (direction > 0 ? '次' : '前') + 'の5分目盛りへ');
    button.onclick = () => {
      const at = dirty ? value() : original;
      if (at == null || !Number.isFinite(at)) {
        (date.value ? time : date).focus();
        return;
      }
      try {
        show(stepTime(at, direction));
      } catch (error) {
        if (!(error instanceof BusinessError)) throw error;
        $('#edit-notice').textContent = error.message;
        return;
      }
      onChange();
    };
  }
  $('#editor-edges').append(field);
  return {
    reset(at: number | null | undefined, selectedDay: string, visible = true) {
      original = at;
      dirty = false;
      field.hidden = !visible;
      field.disabled = !visible;
      show(at, selectedDay);
    },
    read: () => dirty || original == null ? value() : original,
    changed: () => dirty,
  };
}

/** 履歴を開いた時点の本人・版・区間を一緒に保持し、送信前の変更を表示する。 */
export function createEditor({ session, attachPicker, snapshot }: EditorOptions) {
  const dialog = $<HTMLDialogElement>('#editor-dialog');
  const content = $<HTMLInputElement>('#edit-content');
  const link = $<HTMLInputElement>('#edit-link');
  const confirmation = $('#delete-confirmation');
  const picker = attachPicker($('#edit-picker'), content);
  let draft: Selection | null = null;
  let saving = false;
  let pendingSave: { opId: string; focusId: string | null } | null = null;
  let suggestionOpId: string | null = null;
  let pressedBackdrop = false;

  const edges = { start: createEdge('start', preview), end: createEdge('end', preview) };

  function action(row: Interval | null): EditorChange {
    if (!row) return { kind: 'add', content: content.value, start: edges.start.read(), end: edges.end.read() };
    const change: Extract<Action, { kind: 'edit' }> = { kind: 'edit', id: row.id, content: content.value, link: link.checked };
    if (edges.start.changed()) change.start = edges.start.read();
    if (row.end !== null && edges.end.changed()) change.end = edges.end.read();
    return change;
  }

  function preview() {
    const list = $('#edit-preview');
    list.replaceChildren();
    list.hidden = true;
    $('#edit-error').textContent = '';
    const at = session.now();
    if (!draft || !snapshot().healthy || at === null) return null;
    const change = action(draft.row);
    try {
      const proposal = propose(draft.state, change, at, draft.previewId);
      for (const id of proposal.changed) {
        const before = draft.state.rows.find(row => row.id === id);
        if (!before || id === draft.row?.id) continue;
        const after = proposal.state.rows.find(row => row.id === id);
        if (!after) throw new Error('連動先の記録が見つかりません。');
        const name = before.start === after.start ? 'end' : 'start';
        const from = before[name];
        const to = after[name];
        if (from === null || to === null) throw new Error('連動先の時刻が不正です。');
        const item = document.createElement('li');
        item.textContent = recordLabel(before) + 'の' + EDGES[name] + '　'
          + jstFields(from).label + ' → ' + jstFields(to).label;
        list.append(item);
      }
      list.hidden = !list.childElementCount;
      return change;
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
      $('#edit-error').textContent = error instanceof LinkedIntervalOrderError
        ? error.message + 'この記録だけを移すには、チェックを外してください。'
        : error.message;
      return null;
    }
  }

  function clear() {
    draft = null;
    saving = false;
    pendingSave = null;
    suggestionOpId = null;
    content.value = '';
    picker.close();
    link.checked = false;
    for (const edge of Object.values(edges)) edge.reset(null, '');
    for (const selector of ['#editor-original', '#edit-preview', '#edit-error', '#edit-notice', '#delete-content']) $(selector).textContent = '';
    if (dialog.open) dialog.close();
  }

  function finish(id?: string | null, cancelledAdd = false) {
    clear();
    const row = id && document.querySelector<HTMLElement>('#timeline .record[data-id="' + CSS.escape(id) + '"]');
    (row || (cancelledAdd ? $('#add') : $('#history'))).focus();
  }

  function showConfirmation(confirming: boolean) {
    const row = draft?.row;
    confirmation.hidden = !confirming;
    $<HTMLFieldSetElement>('#editor-fields').hidden = confirming;
    $<HTMLButtonElement>('#edit-delete').hidden = confirming || row?.end == null;
    $<HTMLButtonElement>('#edit-save').textContent = confirming ? '削除する' : '保存';
    $('#editor-heading').textContent = confirming ? 'この記録を削除しますか？' : row ? '記録を編集' : '記録を追加';
    if (confirming && row && row.end !== null) {
      $('#delete-content').textContent = recordLabel(row);
      $('#delete-days').hidden = workday(row.start) === workday(row.end - 1);
    }
  }

  function open(id: string | null, day: string) {
    const { view, ready, account } = snapshot();
    if (!ready || !view || !account || dialog.open) return;
    const state = view.state;
    const row = id === null ? null : state.rows.find(item => item.id === id) ?? null;
    if (id !== null && !row) return;
    const neighbors = row && linkedNeighbors(state.rows, row);
    draft = { account, state, row, previewId: crypto.randomUUID() };
    showConfirmation(false);
    $('#editor-original').textContent = row ? jstFields(row.start).label + ' 〜 '
      + (row.end === null ? '計測中' : jstFields(row.end).label) : '';
    content.value = row?.content ?? '';
    edges.start.reset(row?.start, day);
    edges.end.reset(row?.end, day, row?.end !== null);
    const targets = [];
    if (neighbors?.before) targets.push('前の記録（' + neighborRange(neighbors.before) + '）の終了');
    if (neighbors?.after) targets.push('次の記録（' + neighborRange(neighbors.after) + '）の開始');
    link.checked = targets.length > 0;
    $('#link-description').textContent = link.checked ? targets.join('と') + 'も一緒に変更する' : '';
    $('#link-label').hidden = !link.checked;
    $('#edit-error').textContent = '';
    $('#edit-preview').hidden = true;
    $('#edit-notice').textContent = '';
    dialog.showModal();
    update(snapshot(), false);
  }

  function update(next: SessionSnapshot, showMessage = true) {
    if (!draft) return;
    if (next.account !== draft.account) { clear(); return; }
    if (pendingSave && next.healthy && (next.ready || next.lastOpId === pendingSave.opId)) {
      if (next.lastOpId === pendingSave.opId) { finish(pendingSave.focusId); return; }
      pendingSave = null;
    }
    $<HTMLFieldSetElement>('#editor-fields').disabled = saving || pendingSave !== null;
    $<HTMLButtonElement>('#edit-save').disabled = saving || !next.ready;
    $<HTMLButtonElement>('#edit-delete').disabled = saving || !next.ready;
    $<HTMLButtonElement>('#edit-cancel').disabled = saving;
    const retry = $<HTMLButtonElement>('#edit-retry');
    retry.hidden = next.healthy && !next.pending;
    retry.disabled = saving || next.busy;
    retry.textContent = next.pending ? '再照合' : '再取得';
    if (showMessage) $('#edit-notice').textContent = next.message;
    picker.render();
  }

  async function save() {
    if (!draft || !snapshot().ready || saving) return;
    const deleting = !confirmation.hidden;
    const change: Action | null = deleting && draft.row ? { kind: 'deleteRecord', id: draft.row.id } : preview();
    if (!change) return;
    const opened = draft;
    saving = true;
    update(snapshot(), false);
    try {
      await session.submit(change, opened.state.version, opId => {
        pendingSave = { opId, focusId: deleting ? null : opened.row?.id ?? opId };
      });
    } finally {
      if (draft === opened) {
        saving = false;
        update(snapshot());
      }
    }
  }

  function cancel() {
    if (!draft || saving) return;
    if (confirmation.hidden) finish(draft.row?.id, !draft.row);
    else {
      showConfirmation(false);
      $<HTMLButtonElement>('#edit-delete').focus();
    }
  }

  function onBackdrop(event: MouseEvent) {
    if (event.target !== dialog) return false;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }

  content.addEventListener('input', preview);
  link.addEventListener('change', preview);
  dialog.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
  dialog.addEventListener('pointerdown', event => {
    pressedBackdrop = event.isPrimary && event.button === 0 && onBackdrop(event);
  });
  dialog.addEventListener('pointercancel', () => { pressedBackdrop = false; });
  dialog.addEventListener('click', event => {
    if (pressedBackdrop && onBackdrop(event)) cancel();
    pressedBackdrop = false;
  });
  $<HTMLButtonElement>('#edit-delete').onclick = () => {
    if (draft?.row?.end == null || saving || !snapshot().ready) return;
    showConfirmation(true);
    $<HTMLButtonElement>('#edit-cancel').focus();
  };
  $<HTMLButtonElement>('#edit-save').onclick = save;
  $<HTMLButtonElement>('#edit-cancel').onclick = cancel;
  $<HTMLButtonElement>('#edit-retry').onclick = () => session.retry();
  function markSuggestion(opId: string, version: number) {
    suggestionOpId = draft?.state.version === version ? opId : null;
  }

  function settleSuggestion(opId: string, state: State | null) {
    if (suggestionOpId !== opId) return;
    suggestionOpId = null;
    if (state && draft) draft = { ...draft, state };
  }

  return { open, update, markSuggestion, settleSuggestion, get hasDraft() { return draft !== null; } };
}
