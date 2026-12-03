# テスト観点表 — ブラウザーへの配信と単独起動

> Source: `scripts/assets.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: Node.js / Playwright

仕様は[実行環境と配布](../../../specs/time-tracking/確定仕様.md#実行環境と配布)を参照。

## S1: 単独起動と埋め込み

> Origin: 実行環境と配布
>
> Added: 2026-12-02

> Updated: 2026-12-03
>
> Updated: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: ブラウザーの起動画面・配信資材

**Target Path**: `scripts/assets.ts`

**Test File**: `scripts/check-package.ts`、`test/browser.spec.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | 梱包したトップページの応答を調べ、Chromiumでアプリを開く。フレーム禁止ヘッダーを外した同じHTMLをiframeでも開く。 | External - 起動と埋め込み | 単独表示用のmanifestと192px・512pxアイコンを認識する。通常の応答は埋め込みを禁止する。iframeでは案内だけを表示し、アプリ本体とAPIを要求しない。 | `pwa`、`standalone`、梱包検査 |

## S2: 配信するESモジュール

> Origin: 実行環境と配布
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: 公開モジュールのビルドと配信

**Target Path**: `scripts/assets.ts`

**Test File**: `scripts/check-package.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-002 | アーカイブを展開し、Worker経由で公開モジュール8本をGETする。 | Normal - 配信URLと内容 | 起動・画面・編集・同期とドメイン4本を .mjs のURLで取得できる。200かつJavaScriptのMIME型で、内容は梱包・ビルド結果と一致する。追加チャンクの入力元と静的資材も照合する。 | `check:package` |

## S3: 公開入口の初回描画

> Origin: 設定ダイアログと配色
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: 単独起動時にタイトルが見える最初のフレーム

**Target Path**: `scripts/assets.ts`

**Test File**: `test/browser.spec.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-003 | 単独起動で本編モジュールの応答を保留する。OSライトと保存済みダークの組、OSダークと保存済みライト・未設定・空文字・不正値・保存領域取得拒否・キー読取拒否の各組を試す。拒否する2試行はダークを保存しておく。 | Boundary - 本編読込前の初期配色 | タイトルが最初に見えたフレームで、保存済みダークを読めたときのページ背景と作業内容欄の背景は `#10232c` と `#193540`、両方の `color-scheme` は `dark`。ほかの6試行では `#f3f4ef` と `#ffffff`、両方とも `light`。通常の保存領域では本人取得後も同色。起動による配色キーの書き込みは0件。 | `theme-first-frame`・埋め込み時の案内と要求0件はS1 TC-001 |
