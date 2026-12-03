(() => {
  const BASE = '社内ハンズオン整理';
  const TICK_MS = 1000;
  const MAX_NAME_LENGTH = 80;
  const INTERRUPTION_TITLE = '割り込み作業';
  const KIND_TASK = 'task';
  const KIND_INTERRUPT = 'interrupt';

  const seed = globalThis.DayReview.example();
  const origin = performance.now();
  const nowMs = () => seed.now + Math.floor(performance.now() - origin);
  let presets = ['A案件', 'B案件', 'C案件'];
  let recents = ['レビュー', '問い合わせ'];
  let records = seed.records, segmentStart = seed.activeStart, pausedTaskMs = 0, taskName = BASE;
  let editId: number | null = null;
  let interrupted = false;
  let nextRecordId = 1;

  const $ = (id: string) => document.getElementById(id);
  const demo = document.querySelector('.timer-demo');
  const phase = $('phase'), title = $('title'), elapsed = $('elapsed'), hint = $('hint');
  const toggle = $('toggle'), naming = $('naming'), nameInput = document.querySelector<HTMLInputElement>('input#name');
  const interruptPicker = $('interrupt-picker'), notice = $('notice');
  const switchDetails = document.querySelector<HTMLDetailsElement>('details#switch-details'), newTaskInput = document.querySelector<HTMLInputElement>('input#new-task');
  const switchTyped = $('switch-typed'), taskPicker = $('task-picker');
  const presetNames = document.querySelector<HTMLTextAreaElement>('textarea#preset-names'), savePresets = $('save-presets'), settingsStatus = $('settings-status');
  const recordEditor = $('record-editor'), editorTitle = $('editor-title'), editName = document.querySelector<HTMLInputElement>('input#edit-name');
  const editPicker = $('edit-picker'), applyEdit = $('apply-edit'), cancelEdit = $('cancel-edit');
  const namingDetails = naming?.querySelector<HTMLDetailsElement>('details.naming-details');
  if (!demo || !phase || !title || !elapsed || !hint || !toggle || !naming || !namingDetails || !nameInput
    || !interruptPicker || !notice || !switchDetails || !newTaskInput || !switchTyped || !taskPicker
    || !presetNames || !savePresets || !settingsStatus || !recordEditor || !editorTitle || !editName
    || !editPicker || !applyEdit || !cancelEdit) return;

  const cleanName = (value: string) => value.trim().slice(0, MAX_NAME_LENGTH);
  const remember = (value: string) => {
    const name = value.trim();
    if (name) recents = [name, ...recents.filter((item) => item !== name)].slice(0, 6);
  };
  const formatDuration = (ms: number) => {
    const totalSeconds = Math.floor(ms / 1000);
    return `${String(Math.floor(totalSeconds / 3600)).padStart(2, '0')}:${String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
  };
  const parsePresetNames = (text: string) => {
    const seen = new Set<string>(), names: string[] = [];
    text.split(/\r?\n/).forEach((line) => {
      const name = cleanName(line);
      if (name && !seen.has(name)) { seen.add(name); names.push(name); }
    });
    return names;
  };
  const currentSegment = (): LiveSegment => ({
    id: 'live',
    name: interrupted ? cleanName(nameInput.value) : taskName,
    kind: interrupted ? KIND_INTERRUPT : KIND_TASK,
    start: segmentStart,
    end: null
  });
  function closeSegment(now: number) {
    const seg = currentSegment();
    if (now > seg.start) records = [...records, { ...seg, id: nextRecordId++, end: now }];
    segmentStart = now;
  }

  const makePicker = (onPick: (name: string) => void) => {
    const wrapper = document.createElement('div');
    wrapper.className = 'picker';
    const appendGroup = (label: string, names: string[]) => {
      const group = document.createElement('div');
      group.className = 'picker-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', label);
      const subhead = document.createElement('p');
      subhead.className = 'picker-subhead';
      subhead.textContent = label;
      const chips = document.createElement('div');
      chips.className = 'chips';
      group.append(subhead, chips);
      if (!names.length) {
        const empty = document.createElement('p');
        empty.className = 'picker-empty';
        empty.textContent = '候補はありません';
        chips.appendChild(empty);
      }
      names.forEach((name) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'picker-chip';
        chip.textContent = name;
        chip.addEventListener('click', () => onPick(name));
        chips.appendChild(chip);
      });
      wrapper.appendChild(group);
    };
    appendGroup('プリセット', presets);
    appendGroup('最近使った名前', recents);
    return wrapper;
  };
  const renderPicker = (target: HTMLElement, onPick: (name: string) => void) => {
    target.textContent = '';
    target.appendChild(makePicker(onPick));
  };
  const pickInterruptionName = (name: string) => {
    nameInput.value = cleanName(name);
    updateInterruptionTitle();
  };
  const renderTaskPicker = () => renderPicker(taskPicker, switchTask);
  const renderInterruptPicker = () => renderPicker(interruptPicker, pickInterruptionName);
  const renderEditPicker = () => renderPicker(editPicker, (name) => { editName.value = cleanName(name); });
  const refreshPickers = () => {
    renderTaskPicker();
    if (interrupted) renderInterruptPicker();
    if (editId !== null) renderEditPicker();
  };

  const timerMs = (now: number) => (interrupted ? 0 : pausedTaskMs) + now - segmentStart;
  const renderTick = (now = nowMs()) => {
    elapsed.textContent = formatDuration(timerMs(now));
  };
  const updateInterruptionTitle = () => {
    if (interrupted) title.textContent = cleanName(nameInput.value) || INTERRUPTION_TITLE;
  };
  const renderCurrentLabels = () => {
    if (interrupted) {
      phase.textContent = '割り込み計測中';
      hint.textContent = '';
      toggle.textContent = `${taskName}に戻る`;
      updateInterruptionTitle();
    } else {
      phase.textContent = '計測中';
      title.textContent = taskName;
      hint.textContent = '';
      toggle.textContent = '割り込み';
    }
  };
  const renderReport = () => globalThis.DayReport?.render?.();
  const setInterrupted = (next: boolean) => {
    interrupted = next;
    demo.classList.toggle('is-interrupted', interrupted);
    naming.hidden = !interrupted;
    switchDetails.hidden = interrupted;
    if (interrupted) renderInterruptPicker();
    renderCurrentLabels();
  };

  const openRecordEditor = (id: number) => {
    const record = records.find((item) => item.id === id);
    if (!record) return;
    editId = id;
    editorTitle.textContent = `記録名を編集（${formatDuration(record.end - record.start)}）`;
    editName.value = record.name;
    renderEditPicker();
    recordEditor.hidden = false;
    editName.focus();
  };

  const switchTask = (value: string) => {
    const nextName = cleanName(value);
    if (!nextName || interrupted) return;
    if (nextName === taskName) {
      notice.textContent = '現在の作業です。';
      return;
    }
    const now = nowMs();
    closeSegment(now);
    pausedTaskMs = 0;
    taskName = nextName;
    remember(nextName);
    switchDetails.open = false;
    newTaskInput.value = '';
    renderCurrentLabels();
    refreshPickers();
    renderTick(now);
    renderReport();
    notice.textContent = '作業を切り替えました。';
  };

  toggle.addEventListener('click', () => {
    const now = nowMs();
    if (!interrupted) {
      pausedTaskMs += now - segmentStart;
      closeSegment(now);
      nameInput.value = '';
      switchDetails.open = false;
      namingDetails.open = false;
      setInterrupted(true);
      notice.textContent = '割り込みを計測中です。';
    } else {
      const interruptionName = cleanName(nameInput.value);
      closeSegment(now);
      remember(interruptionName);
      setInterrupted(false);
      refreshPickers();
      notice.textContent = '元の作業へ戻りました。';
    }
    renderTick(now);
    renderReport();
  });
  switchTyped.addEventListener('click', () => switchTask(newTaskInput.value));
  newTaskInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      switchTask(newTaskInput.value);
    }
  });
  nameInput.addEventListener('input', () => {
    updateInterruptionTitle();
    renderReport();
  });
  savePresets.addEventListener('click', () => {
    presets = parsePresetNames(presetNames.value);
    presetNames.value = presets.join('\n');
    settingsStatus.textContent = 'プリセットを更新しました。';
    refreshPickers();
  });
  applyEdit.addEventListener('click', () => {
    if (editId === null) return;
    const nextName = cleanName(editName.value);
    records = records.map((record) => record.id === editId ? { ...record, name: nextName } : record);
    remember(nextName);
    editId = null;
    recordEditor.hidden = true;
    refreshPickers();
    renderReport();
    notice.textContent = '記録名を変更しました。';
  });
  cancelEdit.addEventListener('click', () => {
    editId = null;
    recordEditor.hidden = true;
  });

  globalThis.InterruptDemo = {
    snapshot: () => ({ records, currentSegment: currentSegment(), now: nowMs(), taskName, interrupted }),
    openEditor: openRecordEditor
  };

  presetNames.value = presets.join('\n');
  renderCurrentLabels();
  renderTaskPicker();
  window.setInterval(() => {
    renderTick();
    renderReport();
  }, TICK_MS);
  renderTick();
})();
