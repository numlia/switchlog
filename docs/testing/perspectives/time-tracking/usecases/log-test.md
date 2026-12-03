# テスト観点表 — 保存失敗と再送の判定

> Source: `time-tracking/usecases/log.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: node:test

仕様は[本人と端末間同期](../../../../specs/time-tracking/確定仕様.md#本人と端末間同期)を参照。

## S1: 保存失敗と再送の判定

> Origin: 本人と端末間同期

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `makeLog(store, clock): {identify, read, execute, resolve}`

**Target Path**: `time-tracking/usecases/log.ts`

**Test File**: `test/log.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | 開始と、計測中の作業の切り替えで、それぞれ保存を失敗させる。 | External - 保存失敗 | 開始の失敗では空のまま。開始が成功したときの境界は時計と一致する。切り替えの失敗では元の区間が継続し、版と控えは要求前と一致する。 | `failed-write TC-001` |
| TC-002 | 控え確認前・空の控えを読んだ直後・保存直前に、同一要求または別の要求を割り込ませる。 | Boundary - 先着順の6通り | どの時点でも同一要求は最新状態を返し、別要求なら競合。版の増加は1、追加は1件。同一IDでも要求が違えば衝突。 | `retry TC-002` |
| TC-003 | 古い版と未来の版を送る。未終了2件やメタ欠損を含む状態で読取・更新・照合する。 | Validation - 版と破損の遮断 | 古い版は控え再読後に競合、未来の版は入力エラー。破損の読取・操作・照合は失敗し、区間・版は変わらず控えも作らない。 | `conflict TC-003` |

## S2: 命名・削除時の版と操作控え

> Origin: 本人と端末間同期

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `makeLog(store, clock): {identify, read, execute, resolve}`

**Target Path**: `time-tracking/usecases/log.ts`

**Test File**: `test/log.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-004 | 初回命名・記録削除・候補削除を確定後、応答喪失を想定して照合し、同一要求を再送する。同じ操作IDで別の要求も送る。 | Boundary - 同一操作の再送 | 成功分の版は1回だけ増え、最新状態と反映済み控えを取得できる。異なる要求は衝突し、合計・対象行・候補が再度変更されない。 | - |
| TC-005 | 同じ元版の削除と編集を順番を変えて確定する。候補削除・命名でも他端末の先着、保存途中の失敗、対象の消失を試す。 | External - 競合と保存失敗 | 競合時は先着だけが残り、後着の版と成功控えは増えない。保存失敗・対象なしでは元版・全行・候補・控えを保持する。 | - |
