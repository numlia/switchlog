// docs/prototype/src/kit.ts から生成。再生成には pnpm run build:prototype を使う。
(() => {
  "use strict";
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const query = new URL(window.location.href).searchParams;
  const role = document.body.dataset.role || "screen";
  const surface = query.get("surface") || document.body.dataset.surface || "auto";
  const FRAME_BOX = Object.freeze({
    phone: Object.freeze({ w: 400, h: 820 }),
    tablet: Object.freeze({ w: 800, h: 880 }),
    desktop: Object.freeze({ w: 1320, h: 790 })
  });
  const PEEK_RATIO = FRAME_BOX.desktop.h / FRAME_BOX.desktop.w;
  const isFrame = (value) => typeof value === "string" && Object.hasOwn(FRAME_BOX, value);
  const FRAME_BY_SURFACE = Object.freeze({ "mobile-app": "phone", "tablet-app": "tablet" });
  const TONE_KEY = "decision-board:tone";
  const isTone = (value) => value === "light" || value === "dark";
  const DARK_BG_LUMA = 128;
  const surfaceFrame = FRAME_BY_SURFACE[surface] || "desktop";
  const pickFrame = (...candidates) => candidates.find(isFrame) || surfaceFrame;
  const startFrame = pickFrame(query.get("frame"), document.body.dataset.frame);
  const startPane = query.get("pane") || document.body.dataset.pane || "product";
  const pageLang = document.documentElement.lang || "en";
  const lang = pageLang.split("-")[0].slice(0, 2);
  const WORDS = Object.freeze({
    ja: {
      zoomClose: "閉じる",
      zoomNewTab: "新しいタブで開く",
      toneLabel: "表示トーン",
      toneLight: "ライト",
      toneDark: "ダーク",
      replyOpen: "返信をまとめる",
      replyTitle: "返信",
      replyCopy: "コピー",
      replyCopied: "コピーしました。チャットへ貼り付けてください",
      replyCopyManual: "全体を選択しました。Ctrl+C（⌘C）でコピーしてください",
      replyNote: "コメント",
      replySuggested: "推奨",
      replyDecisions: "決定",
      replyComments: "コメント",
      replyUnanswered: "未回答",
      replyUnansweredSuggested: "未回答・推奨",
      replyQuoteNote: "「>」で始まる行は閲覧者が入力した文です。",
      changeLabel: "図の表示",
      changeAll: "変更",
      changeBefore: "変更前",
      changeAfter: "変更後"
    },
    en: {
      zoomClose: "Close",
      zoomNewTab: "Open in new tab",
      toneLabel: "Display tone",
      toneLight: "Light",
      toneDark: "Dark",
      replyOpen: "Compose reply",
      replyTitle: "Reply",
      replyCopy: "Copy",
      replyCopied: "Copied. Paste it into the chat",
      replyCopyManual: "Selected all. Press Ctrl+C (⌘C) to copy",
      replyNote: "Comment",
      replySuggested: "Suggested",
      replyDecisions: "Decisions",
      replyComments: "Comments",
      replyUnanswered: "not answered",
      replyUnansweredSuggested: "not answered; suggested",
      replyQuoteNote: "Lines that start with “>” are text the reader typed.",
      changeLabel: "Figure view",
      changeAll: "Changes",
      changeBefore: "Before",
      changeAfter: "After"
    }
  });
  const words = lang === "ja" ? WORDS.ja : WORDS.en;
  const readStore = (key) => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const writeStore = (key, value) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
    }
  };
  const newButton = (className, label, onPress) => {
    const button = Object.assign(document.createElement("button"), {
      type: "button",
      className,
      textContent: label
    });
    button.addEventListener("click", onPress);
    return button;
  };
  const setPressed = (button, isOn) => {
    button.classList.toggle("active", isOn);
    button.ariaPressed = String(isOn);
  };
  const markActive = (selector, dataKey, value) => {
    for (const button of $$(selector)) setPressed(button, button.dataset[dataKey] === value);
  };
  const patchQuery = (patch) => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    history.replaceState(null, "", `${url.pathname}?${url.searchParams}`);
  };
  const insideBundle = (href) => {
    if (!href) return null;
    try {
      const base = new URL(".", window.location.href);
      const url = new URL(href, base);
      const sameOrigin = base.protocol === "file:" ? url.protocol === "file:" && url.host === base.host : ["http:", "https:"].includes(base.protocol) && url.origin === base.origin;
      return sameOrigin && url.href.startsWith(base.href) ? url : null;
    } catch {
      return null;
    }
  };
  const applyScreenState = (frame, pane, pushUrl) => {
    document.body.dataset.surface = surface;
    document.body.dataset.frame = frame;
    document.body.dataset.pane = pane;
    document.body.dataset.bare = query.get("bare") || document.body.dataset.bare || "0";
    markActive("[data-set-frame]", "setFrame", frame);
    markActive("[data-set-pane]", "setPane", pane);
    if (pushUrl) patchQuery({ frame, pane, bare: null });
  };
  const scalePeeks = () => {
    const frame = document.body.dataset.boardFrame;
    const box = isFrame(frame) ? FRAME_BOX[frame] : FRAME_BOX.phone;
    for (const peek of $$(".peek")) {
      const pane = peek.querySelector("iframe");
      if (!pane) continue;
      const outerW = peek.clientWidth;
      const outerH = outerW * PEEK_RATIO;
      const scale = Math.min(outerW / box.w, outerH / box.h, 1);
      Object.assign(pane.style, {
        width: `${box.w}px`,
        height: `${box.h}px`,
        transform: `scale(${scale})`,
        left: `${(outerW - box.w * scale) / 2}px`,
        top: `${(outerH - box.h * scale) / 2}px`
      });
      peek.style.height = `${outerH}px`;
    }
  };
  const screenUrlFor = (href, frame, bare) => {
    const url = insideBundle(href);
    if (!url) return null;
    url.searchParams.set("surface", surface);
    url.searchParams.set("frame", frame);
    if (bare) url.searchParams.set("bare", "1");
    const tone = document.documentElement.dataset.tone;
    if (tone) url.searchParams.set("tone", tone);
    return url;
  };
  const setBoardFrame = (frame) => {
    document.body.dataset.boardFrame = frame;
    markActive("button[data-board-frame]", "boardFrame", frame);
    for (const pane of $$("iframe[data-screen-href]")) {
      const url = screenUrlFor(pane.dataset.screenHref, frame, true);
      if (!url) {
        console.error("kit.js: blocked out-of-bundle URL:", pane.dataset.screenHref);
        pane.removeAttribute("src");
        continue;
      }
      pane.src = url.href;
    }
    for (const peek of $$(".peek")) {
      const pane = peek.querySelector("iframe[data-screen-href]");
      const expand = peek.querySelector(".peek-expand");
      if (!pane || !expand) continue;
      const url = screenUrlFor(pane.dataset.screenHref, frame, false);
      if (url) expand.href = url.href;
      else expand.removeAttribute("href");
    }
    scalePeeks();
  };
  const zoom = { layer: null, lastFocus: null };
  const buildZoomLayer = () => {
    if (zoom.layer) return zoom.layer;
    const layer = Object.assign(document.createElement("div"), {
      className: "zoom-layer",
      hidden: true
    });
    for (const [name, value] of [["role", "dialog"], ["aria-modal", "true"]]) {
      layer.setAttribute(name, value);
    }
    layer.innerHTML = [
      '<div class="zoom-bar">',
      '<span class="zoom-name"></span>',
      '<span class="grow"></span>',
      `<a target="_blank" rel="noopener" class="btn btn-quiet zoom-newtab">${words.zoomNewTab} ↗</a>`,
      `<button type="button" class="btn zoom-close">✕ ${words.zoomClose}</button>`,
      "</div>",
      '<iframe class="zoom-pane" title=""></iframe>'
    ].join("");
    document.body.appendChild(layer);
    layer.querySelector(".zoom-close").addEventListener("click", closeZoom);
    document.addEventListener("keydown", (event) => {
      const zoomOpen = !layer.hidden;
      if (event.key === "Escape" && zoomOpen) closeZoom();
    });
    zoom.layer = layer;
    return layer;
  };
  const openZoom = (href, name) => {
    const url = insideBundle(href);
    if (!url) {
      console.error("kit.js: blocked out-of-bundle zoom URL:", href);
      return;
    }
    const tone = document.documentElement.dataset.tone;
    if (tone) url.searchParams.set("tone", tone);
    const layer = buildZoomLayer();
    zoom.lastFocus = document.activeElement;
    layer.querySelector(".zoom-name").textContent = name || "";
    layer.querySelector(".zoom-newtab").href = url.href;
    const pane = layer.querySelector(".zoom-pane");
    pane.title = name || "";
    pane.src = url.href;
    document.body.dataset.zoom = "1";
    layer.hidden = false;
    layer.querySelector(".zoom-close").focus();
  };
  function closeZoom() {
    if (!zoom.layer || zoom.layer.hidden) return;
    zoom.layer.hidden = true;
    delete document.body.dataset.zoom;
    zoom.layer.querySelector(".zoom-pane").src = "about:blank";
    if (zoom.lastFocus instanceof HTMLElement) zoom.lastFocus.focus();
  }
  const panelOfTab = (tab) => document.getElementById(tab.getAttribute("aria-controls") ?? "");
  const selectTab = (tabs, target) => {
    for (const tab of tabs) {
      const isTarget = tab === target;
      tab.setAttribute("aria-selected", String(isTarget));
      tab.classList.toggle("active", isTarget);
      const panel = panelOfTab(tab);
      if (panel) panel.hidden = !isTarget;
    }
  };
  const mountTabs = () => {
    for (const group of $$(".tabs")) {
      const tabs = $$('[role="tab"][aria-controls]', group);
      if (tabs.length === 0) continue;
      const initial = tabs.find((tab) => tab.getAttribute("aria-selected") === "true") || tabs[0];
      selectTab(tabs, initial);
      for (const tab of tabs) tab.addEventListener("click", () => selectTab(tabs, tab));
    }
  };
  const CHANGE_VIEW_WORDS = Object.freeze({ changes: "changeAll", before: "changeBefore", after: "changeAfter" });
  const mountChangeSwitches = () => {
    for (const figure of $$(".figure")) {
      if (!figure.querySelector(".chg-add, .chg-del, .chg-mod")) continue;
      const buttons = Object.entries(CHANGE_VIEW_WORDS).map(([view, key]) => {
        const button = newButton("btn", words[key], () => select(view));
        button.dataset.changeView = view;
        return button;
      });
      const select = (view) => {
        figure.dataset.changeView = view;
        for (const button of buttons) setPressed(button, button.dataset.changeView === view);
      };
      const group = Object.assign(document.createElement("div"), { className: "switch change-switch" });
      group.setAttribute("aria-label", words.changeLabel);
      group.append(...buttons);
      const caption = figure.querySelector("figcaption");
      if (caption) caption.after(group);
      else figure.prepend(group);
      select("changes");
    }
  };
  const ASK_INPUTS = 'input[type="radio"], input[type="checkbox"]';
  const REPLY_ROWS = Object.freeze({ note: 3, sheet: 16 });
  const reply = { layer: null, lastFocus: null };
  const oneLine = (text) => text.replace(/\s+/g, " ").trim();
  const quoted = (text) => text.trim().split(/\r?\n/).map((line) => `> ${line}`.trimEnd());
  const markSuggested = () => {
    for (const input of $$("[data-ask] [data-suggested]")) {
      const label = input.closest("label");
      if (!label) continue;
      label.appendChild(
        Object.assign(document.createElement("span"), { className: "tag tag-pick", textContent: words.replySuggested })
      );
    }
  };
  const mountSectionNotes = () => {
    for (const section of $$("[data-reply-section]")) {
      const note = Object.assign(document.createElement("details"), { className: "reply-note" });
      const summary = Object.assign(document.createElement("summary"), { textContent: words.replyNote });
      const area = Object.assign(document.createElement("textarea"), { className: "field", rows: REPLY_ROWS.note });
      area.setAttribute("aria-label", `${words.replyNote}: ${section.dataset.replySection}`);
      note.append(summary, area);
      section.appendChild(note);
    }
  };
  const decisionLines = () => $$("[data-ask]").flatMap((ask, index) => {
    const question = oneLine(ask.querySelector("legend")?.textContent ?? "");
    const inputs = $$(ASK_INPUTS, ask);
    const picked = inputs.filter((input) => input.checked).map((input) => oneLine(input.value));
    const suggested = inputs.filter((input) => input.hasAttribute("data-suggested")).map((input) => oneLine(input.value));
    const answer = picked.length > 0 ? `**${picked.join(" / ")}**` : suggested.length > 0 ? `_(${words.replyUnansweredSuggested}: ${suggested.join(" / ")})_` : `_(${words.replyUnanswered})_`;
    return [`${index + 1}. ${question}`, `   → ${answer}`];
  });
  const commentLines = () => $$("[data-reply-section]").flatMap((section) => {
    const text = section.querySelector(".reply-note textarea")?.value.trim() ?? "";
    if (text === "") return [];
    return [`- **${oneLine(section.dataset.replySection ?? "")}**`, ...quoted(text).map((line) => `  ${line}`)];
  });
  const composeReply = () => {
    const decisions = decisionLines();
    const comments = commentLines();
    return [
      `# Re: ${oneLine(document.title)}`,
      ...decisions.length > 0 ? ["", `## ${words.replyDecisions}`, ...decisions] : [],
      ...comments.length > 0 ? ["", `## ${words.replyComments}`, ...comments, "", `_${words.replyQuoteNote}_`] : []
    ].join("\n");
  };
  const copyReply = async (area, status) => {
    try {
      await navigator.clipboard.writeText(area.value);
      status.textContent = words.replyCopied;
    } catch {
      area.focus();
      area.select();
      status.textContent = words.replyCopyManual;
    }
  };
  const buildReplyLayer = () => {
    if (reply.layer) return reply.layer;
    const layer = Object.assign(document.createElement("div"), { className: "zoom-layer reply-layer", hidden: true });
    for (const [name, value] of [["role", "dialog"], ["aria-modal", "true"], ["aria-label", words.replyTitle]]) {
      layer.setAttribute(name, value);
    }
    const area = Object.assign(document.createElement("textarea"), {
      className: "field reply-text",
      readOnly: true,
      rows: REPLY_ROWS.sheet
    });
    area.setAttribute("aria-label", words.replyTitle);
    const status = Object.assign(document.createElement("p"), { className: "reply-status" });
    status.setAttribute("role", "status");
    const actions = Object.assign(document.createElement("div"), { className: "reply-actions" });
    actions.append(
      newButton("btn btn-sweep", words.replyCopy, () => copyReply(area, status)),
      newButton("btn", `✕ ${words.zoomClose}`, closeReply)
    );
    const sheet = Object.assign(document.createElement("div"), { className: "panel reply-sheet" });
    sheet.append(area, status, actions);
    layer.appendChild(sheet);
    document.body.appendChild(layer);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !layer.hidden) closeReply();
    });
    reply.layer = layer;
    return layer;
  };
  const openReply = () => {
    const layer = buildReplyLayer();
    reply.lastFocus = document.activeElement;
    layer.querySelector(".reply-text").value = composeReply();
    layer.querySelector(".reply-status").textContent = "";
    layer.hidden = false;
    layer.querySelector(".reply-actions .btn").focus();
  };
  function closeReply() {
    if (!reply.layer || reply.layer.hidden) return;
    reply.layer.hidden = true;
    if (reply.lastFocus instanceof HTMLElement) reply.lastFocus.focus();
  }
  const mountReply = () => {
    const tools = document.querySelector(".topbar-tools");
    if (!tools || $$("[data-ask], [data-reply-section]").length === 0) return;
    markSuggested();
    mountSectionNotes();
    tools.appendChild(newButton("btn btn-sweep", words.replyOpen, openReply));
  };
  const lumaOf = (color) => {
    const text = color.trim();
    let rgb = null;
    const hex6 = text.match(/^#([0-9a-f]{6})$/i);
    const hex3 = text.match(/^#([0-9a-f]{3})$/i);
    if (hex6) rgb = [0, 2, 4].map((at) => parseInt(hex6[1].slice(at, at + 2), 16));
    else if (hex3) rgb = [...hex3[1]].map((ch) => parseInt(ch + ch, 16));
    else {
      const fn = text.match(/rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/i);
      if (fn) rgb = fn.slice(1, 4).map(Number);
    }
    if (!rgb || rgb.some(Number.isNaN)) return null;
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const initialTone = () => {
    const fromQuery = query.get("tone");
    if (isTone(fromQuery)) return fromQuery;
    const fromStore = readStore(TONE_KEY);
    if (isTone(fromStore)) return fromStore;
    const declared = document.documentElement.dataset.tone || document.body.dataset.tone;
    if (isTone(declared)) return declared;
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg");
    const luma = lumaOf(bg);
    return luma !== null && luma < DARK_BG_LUMA ? "dark" : "light";
  };
  const setTone = (tone, persist, pushUrl) => {
    if (!isTone(tone)) return;
    document.documentElement.dataset.tone = tone;
    markActive("[data-set-tone]", "setTone", tone);
    if (persist) writeStore(TONE_KEY, tone);
    if (pushUrl) patchQuery({ tone });
    if (role === "board" && pushUrl) {
      setBoardFrame(pickFrame(document.body.dataset.boardFrame));
    }
  };
  const mountToneSwitch = () => {
    const tone = initialTone();
    const tools = document.querySelector(".topbar-tools");
    if (!tools) {
      setTone(tone, false, false);
      return;
    }
    const group = document.createElement("div");
    group.className = "switch tone-switch";
    group.setAttribute("aria-label", words.toneLabel);
    for (const [value, label] of [
      ["light", words.toneLight],
      ["dark", words.toneDark]
    ]) {
      const button = newButton("btn", label, () => setTone(value, true, true));
      button.dataset.setTone = value;
      group.appendChild(button);
    }
    tools.appendChild(group);
    setTone(tone, false, false);
  };
  const ZOOM_LINKS = "a.peek-expand, a[data-zoom]";
  const interceptZoomClick = (event) => {
    if (!(event.target instanceof Element)) return;
    const hit = event.target.closest(ZOOM_LINKS);
    if (hit === null) return;
    const withModifier = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    if (event.defaultPrevented || withModifier) return;
    const pane = hit.closest(".peek")?.querySelector("iframe");
    event.preventDefault();
    openZoom(hit.href, hit.dataset.zoomName || pane?.title || "");
  };
  document.addEventListener("click", interceptZoomClick);
  mountToneSwitch();
  mountTabs();
  mountChangeSwitches();
  for (const button of $$("[data-set-frame]")) {
    button.addEventListener(
      "click",
      () => applyScreenState(pickFrame(button.dataset.setFrame), document.body.dataset.pane || startPane, true)
    );
  }
  for (const button of $$("[data-set-pane]")) {
    button.addEventListener(
      "click",
      () => applyScreenState(pickFrame(document.body.dataset.frame, startFrame), button.dataset.setPane || startPane, true)
    );
  }
  for (const button of $$("button[data-board-frame]")) {
    button.addEventListener("click", () => setBoardFrame(pickFrame(button.dataset.boardFrame)));
  }
  if (role === "board") {
    document.body.dataset.surface = surface;
    setBoardFrame(pickFrame(query.get("frame"), document.body.dataset.boardFrame));
    window.addEventListener("resize", scalePeeks);
    mountReply();
  } else {
    applyScreenState(startFrame, startPane, false);
  }
})();
