# テスト観点表 — 通常作業と割り込みの遷移

> Source: `time-tracking/domain/tracking.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: node:test

仕様は[計測と復帰](../../../../specs/time-tracking/確定仕様.md#計測と復帰)、[実行環境と配布](../../../../specs/time-tracking/確定仕様.md#実行環境と配布)を参照。

## S1: 名前付き・無名の計測と状態の復元

> Origin: 計測と復帰

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `transition(state, action, at, id), assertState(state)`

**Target Path**: `time-tracking/domain/tracking.ts`

**Test File**: `test/domain.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-004 | 10:00に名前付きで開始、10:20割り込み、プリセット変更、10:35復帰、11:00終了。 | Normal - 復帰の引き継ぎ | 元の全文と20分で復帰し、区間は20・15・25分。終了後の未終了行は0件。 | - |
| TC-005 | 未計測の復帰、割り込みの重複、同一全文・空白への切り替え、同時刻の開始・終了、別タグへの切り替えを試す。 | Boundary - 遷移と長さ0 | 不正遷移で行・版・境界・最近は不変。0長の行は残らず計測境界は残る。タグ違いは別区間となり、割り込み中の終了で作業は再開しない。 | - |
| TC-006 | 保存済みの空文字と全角空白、割り込みの復帰先欠損、未終了2件、重複、非整数時刻を復元する。境界より前の時計で操作する。 | Validation - 空文字と破損の区別 | 正規化済みの空文字は通常作業と復帰先の本文に使える。空白のままの保存値と不正状態は破損となる。逆行時は元行・境界を保持する。 | - |
| TC-007 | 空欄・全角空白で10:00開始、10:04割り込み、再取得、10:06復帰、10:09に経過を読む。 | Normal - 無名の復帰と経過 | 無名の通常作業4分、割り込み2分、復帰後の通常作業3分。計測は7分、日別合計は9分。空文字を最近に追加しない。 | - |
| TC-008 | 除外タグの空配列・異なる有効タグを復元する。欠落・null・配列以外・非文字列・重複・空欄・本文付きも試す。 | Type - 除外リストの保存形式 | 空配列と正規化済みの重複しないタグ1語ずつの配列は復元できる。不正値は破損で読取・更新を止める。 | - |

## S2: 履歴編集に必要な操作型

> Origin: 実行環境と配布
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: `Action`

**Target Path**: `time-tracking/domain/tracking.ts`

**Test File**: `test/action-types.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-009 | `kind: 'edit'` に対象ID・本文・連動指定を渡す。 | Normal - 編集操作の正例 | 画面・APIが共有する操作型に代入でき、strict検査が成功する。 | `pnpm run typecheck` |
| TC-010 | 正例から対象IDだけを省く。 | Type - 編集操作の負例 | コンパイラーがこの代入を拒否する。IDを任意に緩めると、テスト側の期待エラーが発生せず検査が失敗する。 | 負例の行だけに `@ts-expect-error` |
