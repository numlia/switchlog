> セクション見出しと順序はvalidate.pyと読み手の契約なので変えない。サイズ上限: 50行
> 共通フロントマター規約: `../README.md` の「frontmatter の書き方」セクション を参照

---
title: [タイトル]
type: rule
date: YYYY-MM-DD
status: Active
context: [ブランチ名 or PR番号]
# --- 以下はドメイン知識グラフ用の optional フィールド（不要なら削除可） ---
# node_id: rule:RULE-YYYYMMDD-HHMMSS-xxxx-{ケバブケース}
# depends_on:
#   - id: adr:ADR-YYYYMMDD-HHMMSS-xxxx-{slug}
#     relation: refines | derives_from | references
# when_changed:
#   - table:{テーブル名}
#   - module:{モジュール名}
#   - endpoint:{パス}
#   - file:{ファイルパス}
#   - concept:{概念}
# must_review:
#   - adr:ADR-YYYYMMDD-HHMMSS-xxxx-{slug}
#   - glossary:{term-slug}
# NOTE: glossary 参照は 1 用語 1 ファイル前提。`glossary:{集約名}#用語` のような
#       fragment 形式は v4 で禁止（validate で参照切れ扱いになる）。
---

# RULE-NNN: [タイトル]

<!-- H1 の NNN は既存 RULE の H1 連番の最大値 + 1（種類ごとに独立した通し番号）。
     確認: grep -h "^# RULE" docs/domain/rules/*.md | sort | tail -1
     ファイル名・node_id はタイムスタンプ形式（RULE-YYYYMMDD-HHMMSS-xxxx-{slug}）のまま。 -->

## 条件

[このルールが適用される条件]

## 判定

[何をすべきか / 何を禁止するか]

## 根拠

[なぜこのルールが必要か]

## 例外

[ルールの適用除外条件。なければ「なし」]

## 関連ドキュメント

- ADR: なし
- ルール: なし
- インシデント: なし

<!-- ステータス遷移: Active → Deprecated: 理由と日付 -->
