# テスト観点表 — 本人別の保存と操作控え

> Source: `time-tracking/infrastructure/d1.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: node:test

仕様は[本人と端末間同期](../../../../specs/time-tracking/確定仕様.md#本人と端末間同期)を参照。

## S1: 本人別の保存と操作控え

> Origin: 本人と端末間同期

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `makeStore(binding: D1Database): Store`

**Target Path**: `time-tracking/infrastructure/d1.ts`

**Test File**: `test/d1.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | 2人に同じ操作IDで異なる記録を保存し、各本人で読む。同じ本人を別端末から読む。 | Normal - 本人による分離 | 区間、版、プリセット、最近、復帰先と控えが本人内で一致。他人の同一IDは相手の履歴・控えを書き換えない。 | `owner-isolation TC-001` |
| TC-002 | 同じ版の2要求を競合させる。別の要求ではSQLバッチ途中の書込みを失敗させる。 | Exception - 制約とロールバック | 競合は1件だけ反映。未終了は最大1件。途中失敗は控え・区間・メタ行を含めバッチ前の状態を保持する。 | `rollback TC-002` |
| TC-003 | 照合と確定を両方の順で行い、30日または1,024件の境界で再照合する。 | Boundary - 保存と照合の先着・保持範囲 | 保持中は先着した結果が再照合でも一致する。別IDの未反映照合が先着したときも、確定応答の控え位置はその時点の通算件数に一致する。移行後初回の再送も件数上限で整理する。整理後は結果不明で、遅延要求は履歴・版を変えない。最新状態からの操作を受け付け、他人の控えを保持する。 | `replay TC-003` |

## S2: 保存済みデータの復元と削除の一括保存

> Origin: 本人と端末間同期

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `makeStore(binding: D1Database): Store`

**Target Path**: `time-tracking/infrastructure/d1.ts`

**Test File**: `test/d1.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-004 | 最初のSQLを適用したDBに区間・本人メタ・操作控えを置き、残りのSQLを適用してからWorkerで読む。別のDBでは除外リストの破損、前後に空白のある区間IDを試す。 | Type - 移行と破損の区別 | 旧区間のID・本文・開始終了、最近・プリセット・復帰先・経過・版・控えは一致し、除外リストは空配列。現行の文字数上限を超える旧本文も反映済みとして照合できる。負の控え日時などの不正な保存値の読取・更新は失敗する。 | - |
| TC-005 | 別の本人にも同じ区間IDを作って削除する。古い版による削除とバッチ途中の失敗を試す。 | Exception - 本人分離と一括保存 | 成功した本人の対象だけが消え、別人の同一IDと控えは残る。失敗で区間・メタ・版・控えの部分反映はない。 | - |
| TC-006 | 本人の最近とタグをそれぞれ削除し別端末として読み直す。明示的な再利用後にも読む。 | Normal - 候補の同期 | 同じ本人の除外状態と最近だけが更新され、別人の候補、本文、プリセットは保持。再利用した候補は再読後も表示対象となる。 | - |

## S3: 書き込み・照合の拒否と保存状態

> Origin: 本人と端末間同期
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: `makeStore(binding: D1Database): Store`

**Target Path**: `time-tracking/infrastructure/d1.ts`

**Test File**: `test/d1.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-007 | 保存済み区間と成功控えがある本人へ、別人の端末識別値で有効な開始要求と照合要求を送る。 | Validation - 本人不一致 | 412、識別値なし。両者の区間・版・全操作控えは要求前後で一致する。 | HTTP TC-001・TC-010 |
| TC-008 | 同じ本人・正しい送信元から、未知の操作種別を送る。 | Type - 不正な操作 | 400、識別値あり。本人の区間・版・成功控えは要求前後で一致する。 | HTTP TC-002 |
| TC-009 | 成功控えの旧形式のJSONにnull、空オブジェクト、必須項目の欠落、型の異なる操作、未知の種別を保存し、同じIDを再送・照合する。 | Type - 保存済みの控え | 各要求は `corrupt_state` として失敗し、保存済みの区間・版・控えの内容を保つ。 | `test/d1.test.ts` |
