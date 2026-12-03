/* kit.js — decision-boardが生成する確認用HTMLのランタイム。
 * DOMフックの一覧と意味は references/page-contract.md にまとめてある。
 * 状態の決まり方はどれも同じ3段構え: URLクエリが最優先、無ければbodyの
 * data-*属性（テンプレート置換値）、それも無ければsurfaceから導出する。 */
(() => {
  "use strict";

  const $$ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) => [...root.querySelectorAll<T>(selector)];

  const query = new URL(window.location.href).searchParams;
  const role = document.body.dataset.role || "screen";
  const surface = query.get("surface") || document.body.dataset.surface || "auto";

  /* ミニプレビュー用の論理キャンバス寸法。kit.cssのシェル寸法（--shell-w/h）に
   * bare表示の余白ぶんを足した値になっており、片方だけ変えると縮小配置がずれる。
   * desktopの値は.peekのaspect-ratio（1320/790）と対応している */
  const FRAME_BOX = Object.freeze({
    phone: Object.freeze({ w: 400, h: 820 }),
    tablet: Object.freeze({ w: 800, h: 880 }),
    desktop: Object.freeze({ w: 1320, h: 790 }),
  });
  const PEEK_RATIO = FRAME_BOX.desktop.h / FRAME_BOX.desktop.w;
  type Frame = keyof typeof FRAME_BOX;
  const isFrame = (value: unknown): value is Frame => typeof value === "string" && Object.hasOwn(FRAME_BOX, value);
  const FRAME_BY_SURFACE: Readonly<Record<string, Frame | undefined>> =
    Object.freeze({ "mobile-app": "phone", "tablet-app": "tablet" });
  const TONE_KEY = "decision-board:tone";
  const isTone = (value: unknown): value is "light" | "dark" => value === "light" || value === "dark";
  const DARK_BG_LUMA = 128;

  const surfaceFrame = FRAME_BY_SURFACE[surface] || "desktop";
  /* 未置換の{{START_FRAME}}や壊れたクエリがそのまま通るとkit.cssのシェル既定
   * （phone寸法）へ倒れて見えるため、FRAME_BOXに無い値は候補から読み飛ばす */
  const pickFrame = (...candidates: (string | null | undefined)[]): Frame => candidates.find(isFrame) || surfaceFrame;
  const startFrame = pickFrame(query.get("frame"), document.body.dataset.frame);
  const startPane = query.get("pane") || document.body.dataset.pane || "product";

  /* JSが組み立てるUI（トーン切替・拡大バー）の表示文言。
   * html langを見てjaを選び、それ以外はすべて英語に倒す */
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
      changeAfter: "変更後",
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
      changeAfter: "After",
    },
  });
  const words = lang === "ja" ? WORDS.ja : WORDS.en;

  // localStorageはfile://直開きやプライベートモードで例外になり得るため、
  // 読み書きとも失敗を握って表示機能だけは生かし続ける
  const readStore = (key: string) => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const writeStore = (key: string, value: string) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* no-op */
    }
  };
  const newButton = (className: string, label: string, onPress: () => void) => {
    const button = Object.assign(document.createElement("button"), {
      type: "button",
      className,
      textContent: label,
    });
    button.addEventListener("click", onPress);
    return button;
  };

  const setPressed = (button: HTMLElement, isOn: boolean) => {
    button.classList.toggle("active", isOn);
    button.ariaPressed = String(isOn);
  };

  const markActive = (selector: string, dataKey: string, value: string) => {
    for (const button of $$(selector)) setPressed(button, button.dataset[dataKey] === value);
  };

  const patchQuery = (patch: Record<string, string | null>) => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    history.replaceState(null, "", `${url.pathname}?${url.searchParams}`);
  };

  /* iframe・拡大リンクに渡してよいのは成果物フォルダ内のURLのみ。
   * 別オリジンも、../で親階層へ抜けるパスも、ここで弾く */
  const insideBundle = (href: string | undefined) => {
    if (!href) return null;
    try {
      const base = new URL(".", window.location.href);
      const url = new URL(href, base);
      const sameOrigin =
        base.protocol === "file:"
          ? url.protocol === "file:" && url.host === base.host
          : ["http:", "https:"].includes(base.protocol) && url.origin === base.origin;
      return sameOrigin && url.href.startsWith(base.href) ? url : null;
    } catch {
      return null;
    }
  };

  /* 【screenページ】 frame / pane切替 */
  const applyScreenState = (frame: Frame, pane: string, pushUrl: boolean) => {
    document.body.dataset.surface = surface;
    document.body.dataset.frame = frame;
    document.body.dataset.pane = pane;
    document.body.dataset.bare = query.get("bare") || document.body.dataset.bare || "0";
    markActive("[data-set-frame]", "setFrame", frame);
    markActive("[data-set-pane]", "setPane", pane);
    if (pushUrl) patchQuery({ frame, pane, bare: null });
  };

  /* 【boardページ】 ミニプレビューの縮小配置とframe一括切替 */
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
        top: `${(outerH - box.h * scale) / 2}px`,
      });
      peek.style.height = `${outerH}px`;
    }
  };

  const screenUrlFor = (href: string | undefined, frame: Frame, bare: boolean) => {
    const url = insideBundle(href);
    if (!url) return null;
    url.searchParams.set("surface", surface);
    url.searchParams.set("frame", frame);
    if (bare) url.searchParams.set("bare", "1");
    const tone = document.documentElement.dataset.tone;
    if (tone) url.searchParams.set("tone", tone);
    return url;
  };

  const setBoardFrame = (frame: Frame) => {
    document.body.dataset.boardFrame = frame;
    markActive("button[data-board-frame]", "boardFrame", frame);
    for (const pane of $$<HTMLIFrameElement>("iframe[data-screen-href]")) {
      const url = screenUrlFor(pane.dataset.screenHref, frame, true);
      if (!url) {
        console.error("kit.js: blocked out-of-bundle URL:", pane.dataset.screenHref);
        pane.removeAttribute("src");
        continue;
      }
      pane.src = url.href;
    }
    for (const peek of $$(".peek")) {
      const pane = peek.querySelector<HTMLIFrameElement>("iframe[data-screen-href]");
      const expand = peek.querySelector<HTMLAnchorElement>(".peek-expand");
      if (!pane || !expand) continue;
      const url = screenUrlFor(pane.dataset.screenHref, frame, false);
      if (url) expand.href = url.href;
      else expand.removeAttribute("href");
    }
    scalePeeks();
  };

  /* 【拡大表示】 screenへ遷移する代わりに、その場のオーバーレイへiframeで
   * 展開する。必要なDOMは全部ここで組むので、テンプレートは何も持たない */
  type Overlay = { layer: HTMLDivElement | null; lastFocus: Element | null };
  const zoom: Overlay = { layer: null, lastFocus: null };

  const buildZoomLayer = () => {
    if (zoom.layer) return zoom.layer;
    const layer = Object.assign(document.createElement("div"), {
      className: "zoom-layer",
      hidden: true,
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
      '<iframe class="zoom-pane" title=""></iframe>',
    ].join("");
    document.body.appendChild(layer);
    layer.querySelector(".zoom-close")!.addEventListener("click", closeZoom);
    document.addEventListener("keydown", (event) => {
      const zoomOpen = !layer.hidden;
      if (event.key === "Escape" && zoomOpen) closeZoom();
    });
    zoom.layer = layer;
    return layer;
  };

  const openZoom = (href: string, name: string) => {
    const url = insideBundle(href);
    if (!url) {
      console.error("kit.js: blocked out-of-bundle zoom URL:", href);
      return;
    }
    const tone = document.documentElement.dataset.tone;
    if (tone) url.searchParams.set("tone", tone);
    const layer = buildZoomLayer();
    zoom.lastFocus = document.activeElement;
    layer.querySelector(".zoom-name")!.textContent = name || "";
    layer.querySelector<HTMLAnchorElement>(".zoom-newtab")!.href = url.href;
    const pane = layer.querySelector<HTMLIFrameElement>(".zoom-pane")!;
    pane.title = name || "";
    pane.src = url.href;
    document.body.dataset.zoom = "1";
    layer.hidden = false;
    layer.querySelector<HTMLButtonElement>(".zoom-close")!.focus();
  };

  function closeZoom() {
    if (!zoom.layer || zoom.layer.hidden) return;
    zoom.layer.hidden = true;
    delete document.body.dataset.zoom;
    zoom.layer.querySelector<HTMLIFrameElement>(".zoom-pane")!.src = "about:blank";
    if (zoom.lastFocus instanceof HTMLElement) zoom.lastFocus.focus();
  }

  /* 【タブ】 .tabs内のbutton[role="tab"]と、aria-controlsが指すパネルを同期する。
   * 初期表示はaria-selected="true"のタブ（無ければ先頭）に揃えるので、
   * マークアップ側でhiddenを付け忘れてもパネルが全部開いたままにはならない */
  const panelOfTab = (tab: HTMLElement) => document.getElementById(tab.getAttribute("aria-controls") ?? "");

  const selectTab = (tabs: HTMLElement[], target: HTMLElement) => {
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

  /* 【図の変更印】 .chg-add / .chg-del / .chg-modを持つ図に「変更 / 変更前 / 変更後」の
   * 切替を付ける。変更前は追加分を、変更後は削除分をkit.cssが隠す */
  const CHANGE_VIEW_WORDS = Object.freeze({ changes: "changeAll", before: "changeBefore", after: "changeAfter" });

  const mountChangeSwitches = () => {
    for (const figure of $$(".figure")) {
      if (!figure.querySelector(".chg-add, .chg-del, .chg-mod")) continue;
      const buttons = Object.entries(CHANGE_VIEW_WORDS).map(([view, key]) => {
        const button = newButton("btn", words[key], () => select(view));
        button.dataset.changeView = view;
        return button;
      });
      const select = (view: string) => {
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

  /* 【返信】 boardの選択肢（[data-ask]）と区画コメント（[data-reply-section]）を
   * Markdown 1本にまとめ、閲覧者がチャットへ貼り戻せるようにする。推奨は事前に
   * 選ばない。選んだままだと、未回答と推奨への同意を返信で区別できなくなる */
  const ASK_INPUTS = 'input[type="radio"], input[type="checkbox"]';
  const REPLY_ROWS = Object.freeze({ note: 3, sheet: 16 });
  const reply: Overlay = { layer: null, lastFocus: null };

  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  const quoted = (text: string) => text.trim().split(/\r?\n/).map((line) => `> ${line}`.trimEnd());

  const markSuggested = () => {
    for (const input of $$("[data-ask] [data-suggested]")) {
      const label = input.closest("label");
      if (!label) continue;
      label.appendChild(
        Object.assign(document.createElement("span"), { className: "tag tag-pick", textContent: words.replySuggested }),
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

  const decisionLines = () =>
    $$("[data-ask]").flatMap((ask, index) => {
      const question = oneLine(ask.querySelector("legend")?.textContent ?? "");
      const inputs = $$<HTMLInputElement>(ASK_INPUTS, ask);
      const picked = inputs.filter((input) => input.checked).map((input) => oneLine(input.value));
      const suggested = inputs.filter((input) => input.hasAttribute("data-suggested")).map((input) => oneLine(input.value));
      const answer =
        picked.length > 0
          ? `**${picked.join(" / ")}**`
          : suggested.length > 0
            ? `_(${words.replyUnansweredSuggested}: ${suggested.join(" / ")})_`
            : `_(${words.replyUnanswered})_`;
      return [`${index + 1}. ${question}`, `   → ${answer}`];
    });

  const commentLines = () =>
    $$("[data-reply-section]").flatMap((section) => {
      const text = section.querySelector<HTMLTextAreaElement>(".reply-note textarea")?.value.trim() ?? "";
      if (text === "") return [];
      return [`- **${oneLine(section.dataset.replySection ?? "")}**`, ...quoted(text).map((line) => `  ${line}`)];
    });

  const composeReply = () => {
    const decisions = decisionLines();
    const comments = commentLines();
    return [
      `# Re: ${oneLine(document.title)}`,
      ...(decisions.length > 0 ? ["", `## ${words.replyDecisions}`, ...decisions] : []),
      ...(comments.length > 0 ? ["", `## ${words.replyComments}`, ...comments, "", `_${words.replyQuoteNote}_`] : []),
    ].join("\n");
  };

  const copyReply = async (area: HTMLTextAreaElement, status: HTMLElement) => {
    try {
      await navigator.clipboard.writeText(area.value);
      status.textContent = words.replyCopied;
    } catch {
      // file://直開きや権限拒否ではクリップボードAPIが使えない。全選択して手動コピーへ回す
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
      rows: REPLY_ROWS.sheet,
    });
    area.setAttribute("aria-label", words.replyTitle);
    const status = Object.assign(document.createElement("p"), { className: "reply-status" });
    status.setAttribute("role", "status");
    const actions = Object.assign(document.createElement("div"), { className: "reply-actions" });
    actions.append(
      newButton("btn btn-sweep", words.replyCopy, () => copyReply(area, status)),
      newButton("btn", `✕ ${words.zoomClose}`, closeReply),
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
    layer.querySelector<HTMLTextAreaElement>(".reply-text")!.value = composeReply();
    layer.querySelector(".reply-status")!.textContent = "";
    layer.hidden = false;
    layer.querySelector<HTMLButtonElement>(".reply-actions .btn")!.focus();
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

  /* 【表示トーン】 ライト/ダーク */
  const lumaOf = (color: string) => {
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

  const setTone = (tone: string, persist: boolean, pushUrl: boolean) => {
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
      ["dark", words.toneDark],
    ]) {
      const button = newButton("btn", label, () => setTone(value, true, true));
      button.dataset.setTone = value;
      group.appendChild(button);
    }
    tools.appendChild(group);
    setTone(tone, false, false);
  };

  /* 【起動】 順序を保つ: 拡大リンクの捕捉 → トーン → タブ → 図の変更印 → 切替ボタン → role別（boardは返信も） */
  const ZOOM_LINKS = "a.peek-expand, a[data-zoom]";
  const interceptZoomClick = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const hit = event.target.closest<HTMLAnchorElement>(ZOOM_LINKS);
    if (hit === null) return;
    // Cmd/Ctrl/Shift/Alt併用時は素通しし、ブラウザ標準の開き方に任せる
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

  // frameとpaneの片方だけ切り替えるとき、残りの軸は必ずbodyの現在値から取る。
  // 起動時の値をclosureに抱え込むと、後から切り替えた側が古い値へ戻ってしまう
  for (const button of $$("[data-set-frame]")) {
    button.addEventListener("click", () =>
      applyScreenState(pickFrame(button.dataset.setFrame), document.body.dataset.pane || startPane, true),
    );
  }
  for (const button of $$("[data-set-pane]")) {
    button.addEventListener("click", () =>
      applyScreenState(pickFrame(document.body.dataset.frame, startFrame), button.dataset.setPane || startPane, true),
    );
  }
  for (const button of $$("button[data-board-frame]")) {
    button.addEventListener("click", () => setBoardFrame(pickFrame(button.dataset.boardFrame)));
  }

  if (role === "board") {
    document.body.dataset.surface = surface;
    // 初期frameの決定もクエリ → data-board-frame（置換済み） → surface導出の3段構え
    setBoardFrame(pickFrame(query.get("frame"), document.body.dataset.boardFrame));
    window.addEventListener("resize", scalePeeks);
    mountReply();
  } else {
    applyScreenState(startFrame, startPane, false);
  }
})();
