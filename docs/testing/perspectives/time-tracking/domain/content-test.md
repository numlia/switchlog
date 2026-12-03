# テスト観点表 — 全文と入力候補

> Source: `time-tracking/domain/content.ts`

> Generated: 2026-12-02T21:02:48+09:00

> Language: TypeScript

> Test Framework: node:test

仕様は[作業内容と候補](../../../../specs/time-tracking/確定仕様.md#作業内容と候補)を参照。

## S1: 全文と入力候補

> Origin: 作業内容と候補

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `tagsOf(content), remember(recent, content), presetLines(lines)`

**Target Path**: `time-tracking/domain/content.ts`

**Test File**: `test/domain.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-001 | タグだけ、ラベルだけ、両方、空欄の全文からタグを読む。 | Normal - 単一の作業内容欄 | `#案件A #レビュー` と `#案件A #レビュー 初稿` は同じ2タグ。`連絡` と空欄は空集合。自由文は全文に残る。 | `content TC-001` |
| TC-002 | `#レビュー　#案件A #レビュー 修正版`、逆順、`＃案件A`、単独の `#` を入力する。 | Boundary - 空白と表記 | 最初の例はレビュー、案件Aの順で各1個。逆順なら初出順が逆になり、全角の記号と単独の記号はタグにならない。 | `content TC-002` |
| TC-003 | AからGを順に確定しBを再使用する。プリセットのA/B/CをA/空行/D/Aへ変更する。 | Boundary - 最近6件とプリセット | 最近はB/G/F/E/D/C。プリセットはA/Dの順になる。候補の編集や削除で最近や元の履歴を変更しない。 | `content TC-003` |

## S2: 全文・タグの個別削除と無名区間の表示

> Origin: 作業内容と候補

> Added: 2026-12-02

> Updated: 2026-12-03

> Status: active

> Supersedes: -

**Signature**: `visibleTags(rows, hiddenTags), reactivateTags(hiddenTags, before, after), forgetSuggestion(state, action), recordLabel(row)`

**Target Path**: `time-tracking/domain/content.ts`

**Test File**: `test/domain.test.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-004 | 最近・タグ・プリセットに同じ「#設計」がある状態で一方の候補を消す。不在の候補も指定する。 | Normal - 完全一致と一覧の独立 | 指定した一覧の一致1件だけが消える。最近を過去の行から補充しない。本文・集計・プリセットは同じ。不在の候補は業務エラー。 | - |
| TC-005 | 「#A」と「#a」を使う区間から一方を除外し、既存タグを保った編集・時刻修正・復帰、新規区間や本文編集でのタグの追加を試す。最後の使用行も削除する。 | Boundary - 明示的再利用 | 既存タグは除外を維持し、新たに確定したタグだけが再表示される。大小文字・全角半角を区別する。最後の使用行が消えたタグは候補に出ず、最近は維持する。変更して確定した全文は最近の先頭に戻る。 | - |
| TC-006 | 名前付き、無名の通常作業、無名の割り込みについて表示名を得る。 | Normal - 種類ごとの表示 | 順に保存済み全文、「作業内容なし」、「割り込み」。空文字の本文と最近は変わらず、無名はいずれもタグなし。 | - |
