# テスト観点表 — 端末間同期と送信結果の照合

> Source: `web/session.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: Playwright

仕様は[本人と端末間同期](../../../specs/time-tracking/確定仕様.md#本人と端末間同期)を参照。

## S1: 端末間同期と送信結果の照合

> Origin: 本人と端末間同期

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `createSession(notify): {refresh, submit, retry, now}`

**Target Path**: `web/session.ts`

**Test File**: `test/browser.spec.ts`、`test/operation-improvements.spec.ts`、`test/session-contract.spec.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | 初回のGETで空の版0、取得不能、破損した未終了2件をそれぞれ返す。初回の正常な応答を16秒遅らせ、次の定期取得は保留する。 | External - 初回の取得と異常 | 正常時だけ未計測で開始可能。後続の定期取得が完了する前に初回の取得結果を表示する。失敗・破損時は取得異常を示し、確定合計と新しい更新を止める。 | `session-recovery TC-001` |
| TC-002 | 送信未到達・確定後の応答喪失で閉じ、同じ保存領域で起動。照合応答を失い再照合。初回の旧本人GETと本人切り替え後のGETを両方保留し、両順序で返す。別人の状態を表示後に旧本人の書き込み応答を返す。送信または照合が401・412を返した直後の本人取得を保留し、通信失敗にする。履歴の編集中に同じ本人と別人のGETがそれぞれ503を返す。 | External - 本人と操作IDごとの照合 | 本人のキーのみ照合し、未到達は未反映、確定済みは反映済み。最新状態取得後に該当キーを消す。本人確認を失った時点で旧履歴と下書き・編集画面が消え、再取得に失敗しても旧キーは残る。503でも同じ本人の下書きは保つ。応答前の通信断や本人ヘッダーのない503では下書きと履歴を隠し、同じ本人を再確認したら編集を再開する。別人なら前の本文・時刻を消す。初回の旧本人GETが先着しても次の応答で新本人を表示し、遅い旧応答で新本人の画面を戻さない。端末に全文を保存せず、キー保存失敗時は送信しない。保存領域自体を読み取れないときは端末設定を案内し、読み取りが回復するまで更新を止める。保存成功後にキー消去が失敗した場合は確定済みと示し、再照合でキーを消す。 | `session-recovery TC-002` |
| TC-003 | 2端末で同じ版を開き、一方で復帰または本文の編集を先に確定。他方では編集中の版のまま送信する。 | Boundary - 競合した下書き | 表示は先着した最新値へ同期。後着では競合を示し編集値を保つ。競合の直後に通信が切れた場合も、同じ本人の復旧後に未反映と分かる。元版を自動更新せず、復帰行は1件。遅い取得応答で版を戻さない。別タブのキーを先に照合した場合、今回の変更は未送信と示し下書きを保つ。 | `session-recovery TC-003` |

TC-002では照合期限を過ぎたキーも確認する。最新履歴を取得して結果不明を表示し、その操作を再送せずに次の変更を受け付ける。新しい変更を試みた時に期限切れのキーを照合した場合は、今回の未送信と前回の結果不明を両方伝える。期限切れの応答直後に状態取得が失敗しても既知の結果を保ち、その後に照合した別の控えの結果も表示する。自分の操作の反映を確認した後の通信断では、控えが保持期限を過ぎても、既知の結果と操作IDで履歴の取得と下書きの確定を再開する。端末のキーを読めずに送信を見送った場合は、読み取り回復後も未送信を知らせる。入力上限を超えたときは下書きを保持する。

## S2: 候補削除の操作IDと下書きの照合

> Origin: 本人と端末間同期

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `submit(action, baseVersion, onIssued?)`

**Target Path**: `web/session.ts`

**Test File**: `test/operation-improvements.spec.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-004 | 版vで発行した候補削除を、直接成功・応答喪失後の照合・失敗で完了する。別操作でv+2、別本人へ切り替えも試す。 | Boundary - 操作と本人の一致 | 発行したIDを通知し、同じ本人・自分のIDの反映・最新v+1の時だけ元版vの同じ下書きを進められる。別操作・v+2・失敗では進まず、別本人に下書きや保留を渡さない。下書き本文・時刻・対象IDの組を永続化しない。 | - |

## S3: サーバー応答と更新の再開

> Origin: 本人と端末間同期
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: `createSession(notify)`

**Target Path**: `web/session.ts`

**Test File**: `test/session-contract.spec.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-005 | 成功応答の構造を壊す、サーバー時刻に小数を入れる、または控え位置に負数を入れる。別の正常な応答では控え位置だけを省く。 | Type - 通信境界 | 異常時は更新を止めて通知する。控え位置を省いた応答では0から発行したIDで開始できる。 | 状態の取得と開始 |
| TC-006 | 本人を識別できない503の後に、本人引き継ぎの未承認または紐付け競合を返す。 | External - 引き継ぎ | 管理者への連絡を案内し、前の記録を隠して更新を止める。 | 403・503 |
| TC-007 | 書き込み確定後の応答を失い、照合に未知の結果を返す。その後に正しい結果を返す。 | Validation - 照合結果 | 保留キーと更新停止を保つ。再照合後にキーを削除して更新を再開し、元の操作は一度だけ送信される。 | 端末の保持内容とDBを照合 |
