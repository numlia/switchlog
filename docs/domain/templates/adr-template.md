> セクション見出しと順序はvalidate.pyと読み手の契約なので変えない。サイズ上限: 100行
> 共通フロントマター規約: `../README.md` の「frontmatter の書き方」セクション を参照

---
title: [タイトル]
type: adr
date: YYYY-MM-DD
status: Accepted
context: [ブランチ名 or PR番号]
# --- 以下はドメイン知識グラフ用の optional フィールド（不要なら削除可） ---
# node_id: adr:ADR-YYYYMMDD-HHMMSS-xxxx-{ケバブケース}
# depends_on:
#   - id: adr:ADR-YYYYMMDD-HHMMSS-xxxx-{slug}
#     relation: supersedes | refines | references | derives_from
# when_changed:
#   - table:{テーブル名}
#   - module:{モジュール名}
# must_review:
#   - rule:RULE-YYYYMMDD-HHMMSS-xxxx-{slug}
#   - glossary:{term-slug}
# NOTE: glossary 参照は 1 用語 1 ファイル前提。`glossary:{集約名}#用語` のような
#       fragment 形式は v4 で禁止（validate で参照切れ扱いになる）。
---

# ADR-NNN: [タイトル]

<!-- H1 の NNN は既存 ADR の H1 連番の最大値 + 1（種類ごとに独立した通し番号）。
     確認: grep -h "^# ADR" docs/domain/adr/*.md | sort | tail -1
     ファイル名・node_id はタイムスタンプ形式（ADR-YYYYMMDD-HHMMSS-xxxx-{slug}）のまま。 -->

## コンテキスト

[この判断が必要になった背景]

## 選択肢

1. [選択肢A] — [概要]
2. [選択肢B] — [概要]
3. [選択肢C] — [概要]（該当する場合）

## 決定

[選択した選択肢とその概要]

## 理由

[なぜこの選択肢を選んだか]

## 却下理由

- [選択肢X]: [却下した理由]

## 影響

[この決定が及ぼす影響範囲]

## 関連ドキュメント

- ADR: なし
- ルール: なし
- インシデント: なし

<!-- ステータス遷移: Candidate(.tmp) → Accepted → Superseded by ADR-xxx / Deprecated（Proposed は前方提案を手動保留する場合のみ手書き） -->
