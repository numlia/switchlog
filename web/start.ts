if (window.self === window.top) {
  const root = document.documentElement;
  const key = root.dataset.themeKey;
  let theme = 'light';
  try {
    if (key && localStorage.getItem(key) === 'dark') theme = 'dark';
  } catch {
    // 保存領域を読めない場合も、初回と同じ配色で起動する。
  }
  root.dataset.theme = theme;
  document.addEventListener('DOMContentLoaded', () => { void import('./app.ts'); });
} else {
  document.addEventListener('DOMContentLoaded', () => {
    document.body.replaceChildren('Switchlogは単独のタブまたはアプリで開いてください。');
  });
}
