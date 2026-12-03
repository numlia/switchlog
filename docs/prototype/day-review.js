// docs/prototype/src/day-review.ts から生成。再生成には pnpm run build:prototype を使う。
(() => {
  const START_HOUR = 5;
  const HOURS_PER_DAY = 24;
  function dayWindow(now) {
    const start = new Date(now);
    if (start.getHours() < START_HOUR) start.setDate(start.getDate() - 1);
    start.setHours(START_HOUR, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start: +start, end: +end };
  }
  function clockLabel(timestamp, dayStart) {
    const date = new Date(timestamp);
    const midnight = new Date(dayStart);
    midnight.setDate(midnight.getDate() + 1);
    midnight.setHours(0, 0, 0, 0);
    const hour = date.getHours() + (timestamp >= +midnight ? HOURS_PER_DAY : 0);
    return `${String(hour).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  function summarize(records, now) {
    const day = dayWindow(now);
    const rows = [];
    const sums = /* @__PURE__ */ new Map();
    let total = 0;
    for (const record of records) {
      const start = Math.max(day.start, record.start);
      const end = Math.min(day.end, now, record.end ?? now);
      if (!(end > start)) continue;
      const duration = end - start;
      const name = record.name || "未分類";
      rows.push({ ...record, name, start, end, duration, running: record.end == null });
      sums.set(name, (sums.get(name) ?? 0) + duration);
      total += duration;
    }
    rows.sort((a, b) => a.start - b.start);
    const ranked = Array.from(sums, ([name, duration]) => ({ name, duration })).sort((a, b) => b.duration - a.duration || a.name.localeCompare(b.name, "ja"));
    return { day, rows, ranked, total };
  }
  function example() {
    const at = (hour, minute) => +new Date(2026, 11, 1, hour, minute);
    const rows = [
      ["問い合わせ", 4, 50, 5, 40, "interrupt"],
      ["A案件", 9, 0, 11, 0, "task"],
      ["社内ハンズオン整理", 11, 0, 12, 15, "task"],
      ["A案件", 14, 0, 15, 10, "task"],
      ["レビュー", 23, 35, 24, 30, "interrupt"]
    ];
    const records = rows.map(([name, h1, m1, h2, m2, kind], i) => ({
      id: -(i + 1),
      name,
      kind,
      start: at(h1, m1),
      end: at(h2, m2)
    }));
    return { records, activeStart: at(24, 30), now: at(24, 50) };
  }
  globalThis.DayReview = Object.freeze({ dayWindow, clockLabel, summarize, example });
})();
