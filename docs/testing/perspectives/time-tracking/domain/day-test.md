# テスト観点表 — 日本時間の作業日と組み合わせ別内訳

> Source: `time-tracking/domain/day.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: node:test

仕様は[作業日と集計](../../../../specs/time-tracking/確定仕様.md#作業日と集計)を参照。

## S1: 日本時間の作業日と組み合わせ別内訳

> Origin: 作業日と集計

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `workday(at), summarize(rows, day, now)`

**Target Path**: `time-tracking/domain/day.ts`

**Test File**: `test/domain.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | 端末地域を東京とロサンゼルスにして日本時間04:50–05:10、23:40–翌01:10、翌05:00開始の区間を集計する。 | Boundary - 05:00と日跨ぎ | 前者は前日と当日に10分ずつ、次は同日90分、最後は前日0分。翌00:30は24:30、翌05:00終了は29:00。元の端は保持する。時計が戻っても終了済みの時間を保ち、未終了区間だけを現在時刻まで数える。 | `day TC-001` |
| TC-002 | 案件Aとレビューの記録20分・逆順10分、案件Bとレビュー15分を集計し、10分の案件をBへ変更。空集合・実タグ「タグなし」・2タグ・＋を含む1タグも比べる。 | Normal - 集合の完全一致 | 30分と15分、変更後は `#レビュー #案件B` 25分、`#案件A #レビュー` 20分の順で全体45分。空集合と実タグ、2タグと1タグは別行。ラベル変更では合計不変。 | `day TC-002` |
| TC-003 | 同率の集合、同じ集合の40秒2件、0ms、999ms、600msを2件、計測中を含む区間を集計する。 | Boundary - 加算後の順位と表示精度 | 同率は最初の区間順。40秒2件は1分20秒、0msは行なし、999msは1秒未満、600msの2件は1秒。全体は分未満切捨て、正の1分未満は「1分未満」。計測中の20分を含む380分は6時間20分。 | `day TC-003` |
