(() => {
  const timelineList = document.getElementById('timeline-list');
  const rankedList = document.getElementById('ranked-list');
  const totalValue = document.getElementById('total-value');
  const dayBand = document.getElementById('day-band');
  const dayDate = document.getElementById('day-date');
  const activeIndicator = document.getElementById('active-indicator');
  if (!timelineList || !rankedList || !totalValue || !dayBand || !dayDate || !activeIndicator) return;

  let timelineSignature = '';
  let bandSignature = '';

  const seedColors = new Map([['A案件', 0], ['社内ハンズオン整理', 1], ['レビュー', 2], ['問い合わせ', 3], ['未分類', 4]]);
  const colorIndex = (name: string) => {
    const seed = seedColors.get(name);
    if (seed !== undefined) return seed;
    let hash = 0;
    for (const char of name) hash = (hash + char.codePointAt(0)!) % 5;
    return hash;
  };
  const minutesText = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    if (ms > 0 && minutes === 0) return '1分未満';
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return hours ? `${hours}時間${rest ? `${rest}分` : ''}` : `${rest}分`;
  };
  const durationText = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    if (ms > 0 && minutes === 0) return '1分未満';
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  };
  const dateText = (epoch: number) => {
    const date = new Date(epoch);
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  };

  const setView = (view: string) => {
    document.querySelector('.day-app')?.setAttribute('data-view', view);
    document.querySelectorAll<HTMLElement>('[data-view-button]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.viewButton === view));
    });
  };
  document.querySelectorAll<HTMLElement>('[data-view-button]').forEach((button) => {
    button.addEventListener('click', () => {
      const view = button.dataset.viewButton;
      if (view) setView(view);
    });
  });

  timelineList.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>('[data-edit-id]');
    if (button) globalThis.InterruptDemo?.openEditor?.(Number(button.dataset.editId));
  });

  const renderTimeline = (rows: ReportRow[], day: DayWindow) => {
    const signature = JSON.stringify(rows.map((row) => [row.id, row.name, row.start, row.running ? null : row.end, row.kind]));
    if (signature !== timelineSignature) {
      timelineSignature = signature;
      timelineList.textContent = '';
      if (!rows.length) {
        const empty = document.createElement('li');
        empty.className = 'record-empty';
        empty.textContent = 'この日の記録はまだありません';
        timelineList.appendChild(empty);
      }
      rows.forEach((row) => {
        const item = document.createElement('li');
        item.className = `timeline-row activity-${colorIndex(row.name)}`;
        if (row.running) item.dataset.live = '1';
        const time = document.createElement('span');
        time.className = 'timeline-time';
        const name = document.createElement('strong');
        name.className = 'timeline-name';
        name.textContent = row.name;
        const duration = document.createElement('span');
        duration.className = 'timeline-duration';
        item.append(time, name, duration);
        if (row.kind === 'interrupt' && !row.running) {
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.className = 'small-button record-edit';
          edit.dataset.editId = String(row.id);
          edit.textContent = '名前を編集';
          item.appendChild(edit);
        }
        timelineList.appendChild(item);
      });
    }
    rows.forEach((row, index) => {
      const item = timelineList.children[index];
      if (!item || item.classList.contains('record-empty')) return;
      const end = row.running ? null : row.end;
      item.querySelector('.timeline-time')!.textContent = `${globalThis.DayReview.clockLabel(row.start, day.start)} — ${end ? globalThis.DayReview.clockLabel(end, day.start) : '計測中'}`;
      item.querySelector('.timeline-duration')!.textContent = durationText(row.duration);
    });
  };

  const renderBand = (rows: ReportRow[], day: DayWindow) => {
    const signature = rows.map((row) => `${row.id}:${row.name}:${row.start}:${row.end}:${row.duration}`).join('|');
    if (signature === bandSignature) return;
    bandSignature = signature;
    dayBand.textContent = '';
    const scale = document.createElement('div');
    scale.className = 'band-scale';
    [5, 12, 18, 24, 29].forEach((hour) => {
      const label = document.createElement('span');
      label.style.left = `${((hour - 5) / 24) * 100}%`;
      label.textContent = String(hour).padStart(2, '0');
      scale.appendChild(label);
    });
    const track = document.createElement('div');
    track.className = 'band-track';
    rows.forEach((row) => {
      const segment = document.createElement('span');
      segment.className = `band-segment activity-${colorIndex(row.name)}`;
      segment.style.left = `${((row.start - day.start) / (day.end - day.start)) * 100}%`;
      segment.style.width = `${(row.duration / (day.end - day.start)) * 100}%`;
      segment.title = row.name;
      track.appendChild(segment);
    });
    dayBand.append(track, scale);
  };

  const render = () => {
    const api = globalThis.InterruptDemo;
    if (!api) return;
    const state = api.snapshot();
    const summary = globalThis.DayReview.summarize([...state.records, state.currentSegment], state.now);
    dayDate.textContent = dateText(summary.day.start);
    activeIndicator.textContent = `計測中：${state.currentSegment.name || '未分類'}`;
    const minutes = Math.floor(summary.total / 60000);
    totalValue.innerHTML = '';
    const hourSpan = document.createElement('span');
    hourSpan.className = 'total-number';
    hourSpan.textContent = String(Math.floor(minutes / 60));
    const hourUnit = document.createElement('span');
    hourUnit.className = 'total-unit';
    hourUnit.textContent = '時間';
    const minuteSpan = document.createElement('span');
    minuteSpan.className = 'total-number';
    minuteSpan.textContent = String(minutes % 60);
    const minuteUnit = document.createElement('span');
    minuteUnit.className = 'total-unit';
    minuteUnit.textContent = '分';
    totalValue.append(hourSpan, hourUnit, minuteSpan, minuteUnit);

    renderTimeline(summary.rows, summary.day);
    renderBand(summary.rows, summary.day);
    rankedList.textContent = '';
    const max = summary.ranked[0]?.duration || 1;
    summary.ranked.forEach((row) => {
      const item = document.createElement('li');
      item.className = `rank-row activity-${colorIndex(row.name)}`;
      const name = document.createElement('span');
      name.className = 'rank-name';
      name.textContent = row.name;
      const bar = document.createElement('span');
      bar.className = 'rank-bar';
      const fill = document.createElement('span');
      fill.style.width = `${(row.duration / max) * 100}%`;
      bar.appendChild(fill);
      const value = document.createElement('span');
      value.className = 'rank-value';
      value.textContent = minutesText(row.duration);
      item.append(name, bar, value);
      rankedList.appendChild(item);
    });
    if (!summary.ranked.length) {
      const empty = document.createElement('li');
      empty.className = 'record-empty';
      empty.textContent = '集計する記録はまだありません';
      rankedList.appendChild(empty);
    }
  };

  globalThis.DayReport = { render, setView };
  render();
})();
