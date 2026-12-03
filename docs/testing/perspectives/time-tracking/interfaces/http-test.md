# テスト観点表 — 本人を確認するHTTP入口

> Source: `time-tracking/interfaces/http.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: node:test

仕様は[HTTP API](../../../../specs/time-tracking/確定仕様.md#http-api)を参照。

## S1: 本人を確認するHTTP入口

> Origin: HTTP API

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `makeHandler(log, verifiedTransfer?)`

**Target Path**: `time-tracking/interfaces/http.ts`

**Test File**: `test/d1.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | 本人情報なし・形式不正・本文に所有者指定・本人切替後に旧識別値を送る。 | Validation - 本人と所有者の持ち込み | 本人不明は識別値なしの401、本文に所有者を含む要求は400、識別値不一致は412。書き込みと照合は実行されない。GETは本人別識別値と no-store を返す。 | `http-errors TC-001` |
| TC-002 | 不正JSON・異なるオリジン・許可外の形、古い版、照合済みID、無効遷移、破損やDB障害を送る。 | Type - 入力と失敗応答 | 許可外の入力は400。版競合と未反映確定は異なるコードの409、無効遷移は422、破損・保存障害は5xx。本人を確認済みなら失敗時も同じ識別値をヘッダーに返す。失敗はsuccess=false・data=null・エラーコードで、個人情報やSQLを含まない。 | `http-errors TC-002` |

TC-001ではサイト内の利用者IDを確認し、メールだけの要求を401で拒否する。メールを所有者として保存したデータを使う `upgrade TC-004` では、手動承認前の保留、承認後の再読・端末照合、メール変更後の継続利用、旧メールを受け継いだ別人との分離を確認する。

TC-002では文字数、プリセット行数、操作ID長、JSONのバイト数について上限ちょうどと超過を確認する。超過は413で、版と控えは増えない。

## S2: 個別削除の要求と応答

> Origin: HTTP API

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `makeHandler(log, verifiedTransfer?)`

**Target Path**: `time-tracking/interfaces/http.ts`

**Test File**: `test/d1.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-003 | 記録IDによる削除と、recent／tagsの文字列候補削除を送る。型違い・余分な欄（本人・終了時刻など）・未知のsource、進行中・別人だけが持つID、不在候補も直接送る。 | Validation - 要求の形と対象 | 有効な要求で指定先だけを確定する。形式違反は400、対象なし・進行中は422、旧版・同一IDの別要求は409、本人不一致は412、未認証は401。拒否で他の行・版は変わらない。 | - |

## S3: HTTP応答の判定順と本文の読み込み

> Origin: HTTP API
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: `makeHandler(log, verifiedTransfer?)`

**Target Path**: `time-tracking/interfaces/http.ts`

**Test File**: `test/d1.test.ts`

全件で `Cache-Control: no-store` を確認する。「識別値あり」は `X-Switchlog-Account` が本人の期待値と一致すること、「なし」はヘッダー自体が存在しないことを表す。エラーのJSONは `success: false`、`data: null` と表のエラーコードを返す。

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-004 | 本人情報なしで未知のパスを読む。 | Validation - パスが先 | 404、`not_found`、識別値なし。 | - |
| TC-005 | 本人ありで末尾スラッシュ付きまたはパスをパーセント符号化したGET。 | Validation - パスの完全一致 | 404、`not_found`、識別値なし。 | - |
| TC-006 | 本人情報なしで `POST /api/state`。 | Validation - 本人確認が先 | 401、`unauthenticated`、識別値なし。 | - |
| TC-007 | 本人ありでクエリ付きの `POST /api/state`。 | Validation - メソッドが先 | 405、`method_not_allowed`、識別値あり。 | - |
| TC-008 | 本人ありで `HEAD /api/state`。 | Validation - HEADの扱い | 405、識別値あり。ハンドラーは `method_not_allowed`、通信上の本文は空。 | - |
| TC-009 | 本人ありでクエリ付きの `GET /api/state`。 | Validation - クエリ | 400、`invalid_request`、識別値あり。 | - |
| TC-010 | 本人ありで `POST /api/operations`。端末の識別値・Originは省略。 | Validation - 端末の識別値が先 | 412、`account_changed`、識別値なし。 | - |
| TC-011 | 同じ操作先へ端末の識別値を付け、Originだけ省略。 | Validation - 確定の送信元 | 400、`invalid_request`、識別値あり。 | - |
| TC-012 | `POST /api/operations/resolve` に本人と端末の識別値を付け、Originだけ省略。 | Validation - 再照合の送信元 | 400、`invalid_request`、識別値あり。 | - |
| TC-013 | 本人ありで `GET /api/state`。 | Normal - 読み取り | 200、`success: true`、本人の状態、`error: null`、識別値あり。 | - |
| TC-014 | 本人ありで `OPTIONS /api/state`。 | Validation - OPTIONSの扱い | 405、`method_not_allowed`、識別値あり。 | 合成Request |
| TC-015 | 有効な本文を空白で65,536バイトに調整し、UTF-8の多バイト文字の途中で分割して送る。 | Boundary - 実バイト数の上限 | 200、識別値あり。分割した文字を含む元の本文を保存する。 | 宣言長なしのストリーム |
| TC-016 | 宣言長を65,537にした短い本文と、宣言長なしで実際に65,537バイトある本文を送る。 | Boundary - 宣言長と実長 | どちらも413、`input_too_large`、識別値あり。区間・版・全操作控えは送信前と一致する。 | TC-002と合わせて確認 |
| TC-017 | 正しい本人・端末識別値・Origin・本文で確定と照合の各URLにクエリを付ける。 | Validation - 書き込みURL | どちらも400、`invalid_request`、識別値あり。区間・版・全操作控えは変わらない。 | ハンドラーとローカルWorker |
