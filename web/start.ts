if (window.self === window.top) {
  await import('./app.ts');
} else {
  document.body.replaceChildren('Switchlogは単独のタブまたはアプリで開いてください。');
}
