import { recordLabel, tagsOf, visibleTags } from '../time-tracking/domain/content.ts';
import { DAY, FIRST_WORKDAY, workday, workdayStart, clockLabel, summarize, totalLabel, groupLabel, tagGroupKey } from '../time-tracking/domain/day.ts';
import type { Action, Interval, State } from '../time-tracking/domain/tracking.ts';
import { createSession } from './session.ts';
import type { SessionSnapshot } from './session.ts';
import { createEditor, element as $ } from './editor.ts';

type PickerMode = keyof typeof modes;
type Summary = ReturnType<typeof summarize>;
type LiveRow = Interval | undefined | null;
type InputDraft = ReturnType<typeof beginInput>;
type PendingInput = { account: string | null; opId: string; version: number; edited: boolean };
type PendingDraftChange = {
  opId: string; account: string; version: number; opened: InputDraft | null; restoreFocus?: () => void;
};
const SECOND = 1000;
const MINUTE = 60;
const REFRESH_MS = 15 * SECOND;
const HISTORY_ORDER_KEY = 'switchlog:history-order:';
const OLDEST_FIRST = 'asc';
const NEWEST_FIRST = 'desc';
const PRESET_SAVING = '保存中です。この編集ダイアログは閉じられます。';
// 変換確定のEnterをisComposingで判別できないブラウザーが送る値。
const IME_PROCESS_KEY_CODE = 229;
const dateHeading = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Tokyo',
});
const modes = { recent: '最近', tags: 'タグ', presets: 'プリセット' };
const runningPhases = { task: '計測中', interrupt: '割り込み中' };
const content = $<HTMLInputElement>('#content');
const main = $('main');
const paneReader = $('.pane-reader');
const modeSwitch = $('.mode-switch');
const paneMotion = matchMedia('(width < 700px) and (prefers-reduced-motion: no-preference)');
const PANE_TRAVEL_PX = 16;
const PANE_ENTER_MS = 170;
const historyOrder = $<HTMLSelectElement>('#history-order');
const historyOrderNotice = $('#history-order-notice');
const presetDialog = $<HTMLDialogElement>('#presets-dialog');
const presetText = $<HTMLTextAreaElement>('#presets-text');
const settingsDialog = $<HTMLDialogElement>('#settings-dialog');
const settingsButton = $('#settings-open');
const themeNotice = $('.dialog-status', settingsDialog);
const editingDialogs = '#editor-dialog[open], #presets-dialog[open]';
let snapshot: SessionSnapshot = { busy: false, pending: false, lastOpId: null, view: null, account: null, ready: false, healthy: false, identityPending: false, message: '読み込み中…' };
let selected: string | null = null;
let inputDraft: InputDraft | null = null;
let pendingInput: PendingInput | null = null;
let pendingDraftChange: PendingDraftChange | null = null;
let presetVersion: number | null = null;
let presetOpId: string | null = null;
let suspendedDialogs: HTMLDialogElement[] = [];
let previousDayKey: string | null = null;
let otherPaneScroll = 0;

function button(label: string, onClick: () => void) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.addEventListener('click', onClick);
  return element;
}

function openPresets() {
  if (!snapshot.ready || !snapshot.view) return;
  presetVersion = snapshot.view.state.version;
  presetOpId = null;
  presetText.disabled = false;
  presetText.value = snapshot.view.state.presets.join('\n');
  $('.dialog-status', presetDialog).textContent = '';
  presetDialog.showModal();
}

function forgetSuggestion(source: 'recent' | 'tags', value: string, account: string, version: number, restoreFocus: () => void) {
  if (!snapshot.ready || snapshot.account !== account) return;
  const opened = inputDraft;
  session.submit({ kind: 'forgetSuggestion', source, value }, version, opId => {
    pendingDraftChange = { opId, account, version, opened, restoreFocus };
    editor.markSuggestion(opId, version);
  });
}

function settleDraftChange(next: SessionSnapshot) {
  if (!pendingDraftChange || !next.healthy || !next.view || (!next.ready && next.lastOpId !== pendingDraftChange.opId)) return;
  const { opId, account, version, opened, restoreFocus } = pendingDraftChange;
  pendingDraftChange = null;
  const state = next.view.state;
  const applied = next.account === account && next.lastOpId === opId;
  const contiguous = applied && state.version === version + 1;
  if (contiguous && opened?.version === version && inputDraft === opened) {
    inputDraft = { ...opened, version: state.version };
  }
  if (!restoreFocus) return;
  editor.settleSuggestion(opId, contiguous ? state : null);
  if (applied && document.activeElement?.matches('body, #retry, #edit-retry')) restoreFocus();
}

/** 入力欄と候補操作を結び、現在の本人の確定済み候補だけを表示する。 */
export function attachPicker(container: HTMLElement, input: HTMLInputElement) {
  const tabs = document.createElement('div');
  tabs.className = 'picker-tabs';
  const choices = document.createElement('div');
  choices.className = 'choices';
  container.append(tabs, choices);
  const editPresets = button('プリセットを編集', openPresets);
  let mode: PickerMode | null = null;

  function choice(value: string, source: PickerMode, account: string, version: number) {
    const select = button(value, () => {
      if (source === 'tags') {
        if (!tagsOf(input.value).includes(value)) input.value += (input.value && !/\s$/u.test(input.value) ? ' ' : '') + value;
      } else input.value = value;
      mode = null;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      render();
      input.focus();
    });
    if (source === 'presets') return select;
    const pair = document.createElement('span');
    pair.className = 'suggestion';
    const remove = button('×', () => {
      if (!snapshot.ready) return;
      const following = pair.nextElementSibling?.firstElementChild?.textContent;
      const restoreFocus = () => {
        if (mode !== source) return;
        const next = Array.from(choices.querySelectorAll<HTMLButtonElement>('.suggestion button:first-child'))
          .find(item => item.textContent === following);
        (next ?? tabs.querySelector<HTMLButtonElement>('[aria-expanded=true]'))?.focus();
      };
      restoreFocus();
      forgetSuggestion(source, value, account, version, restoreFocus);
    });
    remove.setAttribute('aria-label', value + 'を' + modes[source] + 'から削除');
    remove.disabled = !snapshot.ready;
    pair.append(select, remove);
    return pair;
  }

  function render() {
    const state = snapshot.view?.state;
    const source = mode;
    const account = snapshot.account;
    choices.hidden = !source || !state || !account || !snapshot.healthy;
    for (const tab of tabs.querySelectorAll('button')) {
      tab.disabled = !snapshot.healthy;
      tab.setAttribute('aria-expanded', String(mode === tab.dataset.mode));
    }
    if (choices.hidden || !state || !source || !account) {
      choices.replaceChildren();
      return;
    }
    const focused = choices.contains(document.activeElement) ? document.activeElement : null;
    const values = source === 'tags' ? visibleTags(state.rows, state.hiddenTags) : state[source];
    const items: Node[] = values.map(value => choice(value, source, account, state.version));
    if (!items.length) items.push(document.createTextNode('候補はありません'));
    if (mode === 'presets') items.push(editPresets);
    choices.replaceChildren(...items);
    if (focused) {
      const same = Array.from(choices.querySelectorAll('button')).find(item => !item.disabled
        && item.textContent === focused.textContent && item.getAttribute('aria-label') === focused.getAttribute('aria-label'));
      (same ?? tabs.querySelector<HTMLButtonElement>('[aria-expanded=true]'))?.focus();
    }
  }
  for (const key of Object.keys(modes) as PickerMode[]) {
    const label = modes[key];
    const tab = button(label, () => { mode = mode === key ? null : key; render(); });
    tab.dataset.mode = key;
    tabs.append(tab);
  }
  render();
  return { render, close() { mode = null; render(); } };
}

const picker = attachPicker($('#picker'), content);

function visibleDay(at: number) {
  return selected ?? workday(at);
}

function elapsedText(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / SECOND));
  return [Math.floor(seconds / (MINUTE * MINUTE)), Math.floor(seconds / MINUTE) % MINUTE, seconds % MINUTE]
    .map(part => String(part).padStart(2, '0')).join(':');
}

function drawTimer(active: LiveRow, state: State | null | undefined, at: number | null) {
  const interrupted = active?.kind === 'interrupt';
  const phase = !state ? '取得待ち' : active ? runningPhases[active.kind] : '未計測';
  $('.timer-card').dataset.phase = active?.kind ?? '';
  $('#phase').textContent = phase;
  $('#live-phase').textContent = active ? phase : '';
  $('#live-phase').hidden = !active;
  $('#active-content').textContent = active?.content || '';
  $('#active-content').hidden = !active?.content;
  $('#elapsed').textContent = state && at !== null ? elapsedText(active ? state.carry + at - active.start : 0) : '--:--:--';
  $('#composer').hidden = interrupted;
  content.disabled = !state;
  $('#start').hidden = Boolean(active);
  $<HTMLButtonElement>('#commit-content').hidden = !active || interrupted;
  $<HTMLButtonElement>('#commit-content').textContent = active?.content ? '切り替え' : '内容を保存';
  $<HTMLButtonElement>('#commit-content').disabled = !snapshot.ready || !content.value.trim() || content.value.trim() === active?.content;
  $('#interrupt').hidden = !active || interrupted;
  $('#resume').hidden = !interrupted;
  $('#resume').textContent = interrupted ? (state?.resume?.content || '元の作業') + 'に戻る' : '';
  $('#stop').hidden = !active;
  for (const id of ['#start', '#interrupt', '#resume', '#stop', '#add', '#presets-save']) $<HTMLButtonElement>(id).disabled = !snapshot.ready;
}

function drawRows<T>(list: HTMLElement, template: HTMLTemplateElement, rows: T[], keyOf: (row: T) => string,
    render: (li: HTMLLIElement, row: T, key: string) => void) {
  const prior = new Map(Array.from(list.querySelectorAll<HTMLLIElement>(':scope > li'), li => [li.dataset.id, li]));
  for (const [index, row] of rows.entries()) {
    const key = keyOf(row);
    const li = prior.get(key) ?? ($<HTMLLIElement>('li', template.content).cloneNode(true) as HTMLLIElement);
    li.dataset.id = key;
    render(li, row, key);
    if (list.children[index] !== li) list.insertBefore(li, list.children[index] ?? null);
    prior.delete(key);
  }
  for (const li of prior.values()) li.remove();
}

function drawRowPhase(li: HTMLLIElement, kind?: Interval['kind']) {
  if (li.dataset.phase === kind) return;
  if (kind) li.dataset.phase = kind;
  else delete li.dataset.phase;
  $('.row-phase', li).textContent = kind ? runningPhases[kind] : '';
}

function drawTimeline(timeline: Summary['timeline'], day: string, live: LiveRow) {
  drawRows($('#timeline'), $<HTMLTemplateElement>('#record-row'), timeline, row => row.id, (li, row) => {
    $('.record', li).dataset.id = row.id;
    $('.times', li).textContent = clockLabel(row.start, day) + ' – ' + clockLabel(row.end, day);
    $('.entry', li).textContent = recordLabel(row);
    drawRowPhase(li, row.id === live?.id ? live.kind : undefined);
  });
  $('#no-records').hidden = timeline.length !== 0;
}

function drawGroups(groups: Summary['groups'], total: number, live: LiveRow) {
  const label = totalLabel(total);
  $('#total').textContent = label;
  $('#mobile-total').textContent = label;
  $('#no-groups').hidden = groups.length !== 0;
  const liveKey = live && tagGroupKey(tagsOf(live.content));
  drawRows($('#groups'), $<HTMLTemplateElement>('#group-row'), groups, group => tagGroupKey(group.tags), (li, group, key) => {
    $('.tags', li).textContent = group.tags.join(' ') || 'タグなし';
    $('strong', li).textContent = groupLabel(group.ms);
    drawRowPhase(li, live && key === liveKey ? live.kind : undefined);
  });
}

function draw() {
  const state = snapshot.healthy ? snapshot.view?.state : null;
  const at = session.now();
  const active = state?.rows.find(row => row.end === null);
  drawTimer(active, state, at);
  modeSwitch.hidden = !state;
  $('.day-controls').hidden = !state;
  $('.day-section').hidden = !state;
  if (!state || at === null) return;
  const day = visibleDay(at);
  const today = workday(at);
  $('#day-heading').textContent = dateHeading.format(workdayStart(day));
  $<HTMLInputElement>('#day').value = day;
  $<HTMLInputElement>('#day').max = today;
  $<HTMLInputElement>('#day').min = FIRST_WORKDAY;
  $<HTMLButtonElement>('#prev').disabled = day <= FIRST_WORKDAY;
  $<HTMLButtonElement>('#next').disabled = day >= today;
  $('#today').hidden = day === today;
  // 終了済みの日には同じ行を毎秒描き直さず、フォーカスと選択を維持する。
  const tick = active && day === today ? Math.floor(at / SECOND) : '';
  const key = [snapshot.account, state.version, day, tick, historyOrder.value].join('/');
  if (key !== previousDayKey) {
    const result = summarize(state.rows, day, at);
    const live = day === today ? active : null;
    drawTimeline(historyOrder.value === NEWEST_FIRST ? result.timeline.toReversed() : result.timeline, day, live);
    drawGroups(result.groups, result.total, live);
    previousDayKey = key;
  }
}

function chooseDay(day: string) {
  const at = session.now();
  if (at === null) return;
  const today = workday(at);
  selected = day >= today ? null : day < FIRST_WORKDAY ? FIRST_WORKDAY : day;
  paneReader.scrollTop = 0;
  otherPaneScroll = 0;
  draw();
}

function restoreHistoryOrder(account: string | null) {
  historyOrderNotice.textContent = '';
  try {
    const stored = account && localStorage.getItem(HISTORY_ORDER_KEY + account);
    historyOrder.value = stored === NEWEST_FIRST ? NEWEST_FIRST : OLDEST_FIRST;
  } catch {
    historyOrder.value = OLDEST_FIRST;
  }
}

historyOrder.onchange = () => {
  if (!snapshot.account) return;
  try {
    localStorage.setItem(HISTORY_ORDER_KEY + snapshot.account, historyOrder.value);
    historyOrderNotice.textContent = '';
  } catch {
    historyOrderNotice.textContent = '記録の並び順をこのブラウザに保存できませんでした。';
  }
  draw();
};

settingsButton.onclick = () => {
  const dark = document.documentElement.dataset.theme === 'dark';
  const selected = $<HTMLInputElement>(dark ? '[value="dark"]' : '[value="light"]', settingsDialog);
  selected.checked = true;
  settingsDialog.showModal();
  selected.focus();
};

settingsDialog.onchange = event => {
  const option = event.target;
  if (!(option instanceof HTMLInputElement) || (option.value !== 'light' && option.value !== 'dark')) return;
  const root = document.documentElement;
  root.dataset.theme = option.value;
  try {
    const key = root.dataset.themeKey;
    if (!key) throw new Error('配色の保存キーがありません。');
    localStorage.setItem(key, option.value);
    themeNotice.textContent = '';
  } catch {
    themeNotice.textContent = '配色をこのブラウザーに保存できませんでした。';
  }
};

function restoreEditingDialogs() {
  if (settingsDialog.open || snapshot.identityPending) return;
  for (const dialog of suspendedDialogs) {
    // 設定中に同じ本人の保存が確定した場合、その編集は再表示しない。
    const hasDraft = dialog === presetDialog ? presetVersion !== null : editor.hasDraft;
    if (hasDraft) dialog.showModal();
  }
  suspendedDialogs = [];
}

$('#settings-close').onclick = () => settingsDialog.close();
settingsDialog.onclose = () => {
  if (settingsDialog.open) return;
  settingsButton.focus();
  restoreEditingDialogs();
};

function resetDrafts() {
  setPane('history');
  paneReader.scrollTop = 0;
  otherPaneScroll = 0;
  content.value = '';
  inputDraft = null;
  pendingInput = null;
  pendingDraftChange = null;
  presetVersion = null;
  presetOpId = null;
  presetText.value = '';
  suspendedDialogs = [];
  for (const dialog of main.querySelectorAll<HTMLDialogElement>(editingDialogs)) dialog.close();
  selected = null;
  previousDayKey = null;
  $('#timeline').replaceChildren();
  $('#groups').replaceChildren();
  picker.close();
}

const session = createSession(next => {
  const accountChanged = next.account !== snapshot.account;
  const wasSuspended = snapshot.identityPending;
  snapshot = next;
  if (accountChanged) {
    resetDrafts();
    restoreHistoryOrder(next.account);
  }
  main.toggleAttribute('data-identity-pending', next.identityPending);
  if (next.identityPending && !wasSuspended && !suspendedDialogs.length) {
    suspendedDialogs = Array.from(main.querySelectorAll<HTMLDialogElement>(editingDialogs));
    for (const dialog of suspendedDialogs.toReversed()) dialog.close();
  } else if (wasSuspended && !next.identityPending) {
    restoreEditingDialogs();
  }
  settleInput(next);
  settleDraftChange(next);
  $('#notice').hidden = !next.message;
  $('#message').textContent = next.message;
  $('#retry').hidden = next.healthy && !next.pending;
  $('#retry').textContent = next.pending ? '再照合' : '再取得';
  if (presetOpId && next.healthy && (next.ready || next.lastOpId === presetOpId)) {
    if (next.lastOpId === presetOpId) {
      presetVersion = null;
      if (presetDialog.open) presetDialog.close();
    }
    presetText.disabled = false;
    presetOpId = null;
  }
  if (presetDialog.open || suspendedDialogs.includes(presetDialog)) {
    $('.dialog-status', presetDialog).textContent = next.message || (presetOpId ? PRESET_SAVING : '');
  }
  $<HTMLButtonElement>('#presets-cancel').textContent = presetOpId ? '閉じる' : 'キャンセル';
  picker.render();
  draw();
  editor.update(next);
});

const editor = createEditor({ session, attachPicker, snapshot: () => snapshot });
$('#timeline').addEventListener('click', event => {
  const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.record') : null;
  const at = session.now();
  if (row?.dataset.id && at !== null) editor.open(row.dataset.id, visibleDay(at));
});
$('#add').onclick = () => {
  const at = session.now();
  if (at !== null) editor.open(null, visibleDay(at));
};

function beginInput(state: State) {
  const active = state.rows.find(row => row.end === null);
  const action = !active ? { kind: 'start' } as const
    : active.content ? { kind: 'switch' } as const : { kind: 'edit', id: active.id, link: false } as const;
  return { version: state.version, action };
}

content.addEventListener('input', () => {
  if (pendingInput) pendingInput = { ...pendingInput, edited: true };
  inputDraft = content.value && snapshot.view ? inputDraft ?? beginInput(snapshot.view.state) : null;
  draw();
});

function settleInput(next: SessionSnapshot) {
  if (!pendingInput || !next.healthy || !next.view || (!next.ready && next.lastOpId !== pendingInput.opId)) return;
  const { account, opId, version, edited } = pendingInput;
  pendingInput = null;
  if (next.account !== account || next.lastOpId !== opId) return;
  if (edited) {
    if (inputDraft && next.view.state.version === version + 1) inputDraft = beginInput(next.view.state);
    return;
  }
  content.value = '';
  inputDraft = null;
  picker.close();
}

function commitContent(event: MouseEvent) {
  const button = event.currentTarget;
  if (!snapshot.ready || !snapshot.view || !(button instanceof HTMLButtonElement) || button.disabled || button.hidden) return;
  const opened = inputDraft;
  const { version, action } = opened ?? beginInput(snapshot.view.state);
  const value = content.value;
  const account = snapshot.account;
  session.submit({ ...action, content: value }, version, opId => {
    pendingInput = { account, opId, version, edited: false };
  });
}
$('#start').addEventListener('click', commitContent);
$<HTMLButtonElement>('#commit-content').addEventListener('click', commitContent);
content.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE) return;
  event.preventDefault();
  // ボタンと同じ判定を通すため、無効・非表示の状態では送信しない。
  $<HTMLButtonElement>($('#start').hidden ? '#commit-content' : '#start').click();
});
for (const [id, kind] of [['#interrupt', 'interrupt'], ['#resume', 'return'], ['#stop', 'stop']] as const) {
  $(id).addEventListener('click', () => {
    const { account, view } = snapshot;
    if (!view || !account) return;
    const opened = inputDraft;
    const version = view.state.version;
    session.submit({ kind }, version, opId => {
      if (kind !== 'stop' && opened?.action.kind === 'switch' && opened.version === version) {
        pendingDraftChange = { opId, account, version, opened };
      }
    });
  });
}
$('#presets-cancel').onclick = () => presetDialog.close();
$('#presets-save').onclick = () => {
  if (presetVersion === null) return;
  const action: Action = { kind: 'presets', lines: presetText.value.split(/\r?\n/u) };
  session.submit(action, presetVersion, id => {
    presetOpId = id;
    presetText.disabled = true;
    $<HTMLButtonElement>('#presets-cancel').textContent = '閉じる';
    $('.dialog-status', presetDialog).textContent = PRESET_SAVING;
  });
};
$('#retry').onclick = () => session.retry();
for (const [id, offset] of [['#prev', -DAY], ['#next', DAY]] as const) {
  $(id).onclick = () => {
    const at = session.now();
    if (at !== null) chooseDay(workday(workdayStart(visibleDay(at)) + offset));
  };
}
$('#today').onclick = () => {
  const at = session.now();
  if (at !== null) chooseDay(workday(at));
};
$<HTMLInputElement>('#day').onchange = event => { if (event.target instanceof HTMLInputElement && event.target.value && event.target.validity.valid) chooseDay(event.target.value); };
function setPane(destination: 'history' | 'summary') {
  main.dataset.pane = destination;
  const summary = destination === 'summary';
  modeSwitch.dataset.tab = summary ? 'history' : 'summary';
  $('#mode-label').textContent = summary ? '計測へ' : '集計へ';
}
modeSwitch.onclick = () => {
  const destination = modeSwitch.dataset.tab === 'history' ? 'history' : 'summary';
  const previousScroll = paneReader.scrollTop;
  setPane(destination);
  paneReader.scrollTop = otherPaneScroll;
  otherPaneScroll = previousScroll;
  modeSwitch.focus({ preventScroll: true });
  if (!paneMotion.matches) return;
  const travel = destination === 'summary' ? PANE_TRAVEL_PX : -PANE_TRAVEL_PX;
  const metric = destination === 'summary' ? $('.summary-metric') : $('#timer');
  for (const element of [metric, paneReader]) {
    element.animate([{ opacity: .2, transform: `translateX(${travel}px)` }, { opacity: 1, transform: 'none' }],
      { duration: PANE_ENTER_MS, easing: 'ease-out' });
  }
};
window.addEventListener('focus', () => session.refresh());
document.addEventListener('visibilitychange', () => { if (!document.hidden) session.refresh(); });
setInterval(() => { if (!document.hidden) session.refresh(); }, REFRESH_MS);
setInterval(() => { if (!document.hidden) draw(); }, SECOND);
session.refresh();
