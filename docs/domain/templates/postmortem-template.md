> セクション見出しと順序はvalidate.pyと読み手の契約なので変えない。サイズ上限: 200行
> 共通フロントマター規約: `../README.md` の「frontmatter の書き方」セクション を参照

---
title: [タイトル]
type: postmortem
date: YYYY-MM-DD
status: Reviewed
context: [ブランチ名 or PR番号]
# --- 以下はドメイン知識グラフ用の optional フィールド（不要なら削除可） ---
# node_id: postmortem:INC-YYYYMMDD-HHMMSS-xxxx-{ケバブケース}
# depends_on:
#   - id: rule:RULE-YYYYMMDD-HHMMSS-xxxx-{slug}
#     relation: references
# must_review:
#   - adr:ADR-YYYYMMDD-HHMMSS-xxxx-{slug}
---

# INC-YYYYMMDD-HHMMSS-xxxx-{slug}: [タイトル]

## 概要

[何が起きたかの1-2行要約]

## タイムライン

| 時刻 | イベント |
|---|---|
| [HH:MM or YYYY-MM-DD HH:MM] | [何が起きたか] |

## 影響

- 影響範囲: [ユーザー数、機能、期間等]
- 深刻度: [Critical / Major / Minor]

## 根本原因

[なぜ発生したか]

## 対策

- 即時対応: [何をしたか]
- 恒久対策: [何をするか]

## 教訓

[この障害から学んだこと]

## 関連ドキュメント

- ADR: なし
- ルール: なし
- インシデント: なし

<!-- ステータス遷移: Candidate(.tmp) → Reviewed（Draft は確定前に手動保留する場合のみ手書き） -->
