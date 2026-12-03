# テスト観点表 — 配布物の移行検査

> Source: `scripts/check-package.ts`

> Generated: 2026-12-02

> Language: TypeScript

> Test Framework: Node.js

仕様は[実行環境と配布](../../../specs/time-tracking/確定仕様.md#実行環境と配布)を参照。

## S1: 同梱SQLの完全性と保存済みデータの復元

> Origin: 実行環境と配布

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `配布物の移行資材の照合と旧DBのアップグレード`

**Target Path**: `scripts/check-package.ts`

**Test File**: `scripts/check-package.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | 同梱の `0000_switchlog.sql` だけを適用して区間・メタ・控えを作り、残りをjournal順に適用する。検査用コピーから追加SQLだけを除く。 | External - 同梱した移行の完全性 | journal・全SQL・各snapshotが原本と一致し、全移行後に梱包したWorkerで保存済みの記録・版・控えと空の除外タグを再読できる。追加SQLが欠けたコピーは失敗する。 | - |

## S2: 配信内容の過不足と梱包済みWorkerの操作

> Origin: 実行環境と配布
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: 展開したアーカイブの検査

**Target Path**: `scripts/check-package.ts`

**Test File**: `scripts/check-package.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-002 | 正常なアーカイブのコピーから公開モジュールを1本外す。 | Validation - 配信資材の欠落 | 対象ファイルの欠落で梱包検査が失敗する。 | モジュール8本と追加チャンクの構成を照合 |
| TC-003 | クライアントのコピーへ余分なサーバー資材またはTS原本を追加する。 | Validation - 配信対象外の混入 | どちらのコピーも梱包検査で失敗する。ブラウザーへ配信するファイルにサーバー実装、設定値、モック、TS原本を含めない。 | 静的資材の許可範囲とビルドの入力元を照合 |
| TC-004 | 梱包済みWorkerと空のD1で状態を取得し、開始、同じ操作IDの再送、再照合、再読を続ける。 | Normal - 梱包後の3経路 | 初期版0。確定と再送は同じ区間を返し、最終状態は版1・区間1件。再照合は `applied`。 | ダミーの本人で取得した識別値を使う |
