# ドメイン知識ドキュメント運用仕様

この仕様は、AIエージェントがプロジェクト固有の知識を `docs/domain/` から読み取り、必要に応じて追加・更新するための運用ルールです。

人間にも読みやすい平易な言葉で書きますが、主目的は AIエージェントが迷わず同じ手順でドメイン知識を扱えるようにすることです。コードだけでは分かりにくい「なぜそうしたのか」「業務上どう扱うのか」「変更時に何を確認するのか」を、あとから再利用できる形で残します。

## この仕様で分かること

- `docs/domain/` に何を書くか
- どの種類のドキュメントを選べばよいか
- AIエージェントが作業開始時に何を読み、どの知識を必読扱いにするか
- 仕様・設計・実装差分から、追加すべきドメイン知識をどう抽出するか
- 新しく追加するとき、更新するときの手順
- 手で編集してよい場所、してはいけない場所
- 変更前に関連知識を探す方法

## 最初に覚えること

1. 手で書く主な場所は `adr/`、`rules/`、`postmortems/`、`glossary/` です。
2. `specs/` は機能仕様です。設計・実装ドキュメントを渡せば、AIエージェントが `AUTO` ブロックを生成・更新できます（ADR と同じ要領）。`MANUAL` ブロックは人が補足し、更新時も保持します。
3. `index.json` は自動生成ファイルです。手で編集しません。
4. 古いドキュメントは原則として削除せず、`status` を `Deprecated` や `Superseded` に変えて残します。
5. AIエージェントは、作業前に関連ドメイン知識を抽出し、作業後に新しい判断・ルール・用語を候補化します。
6. ドキュメントを追加・更新したら、index 再生成と検証を実行します。

## 対象読者

- プロジェクトで作業する AIエージェント
- プロジェクトに新しく加わったメンバー
- 既存仕様や業務ルールを確認しながら作業するメンバー
- レビュー時に、過去の判断や変更影響を確認するメンバー

## AIエージェントの基本動作

AIエージェントは、設計・実装・レビュー・調査を始める前に、関連するドメイン知識を確認します。確認結果は、作業の制約・前提・用語として扱います。

### 作業開始時の読み取り手順

1. プロジェクトルートを確認します。
2. `docs/domain/` がなければ、ドメイン知識は未導入として扱い、この手順をスキップします。
3. 仕様・設計・変更予定ファイル・実装差分から trigger（`concept:` / `table:` / `module:` / `endpoint:` / `file:`）と引用（参照している ADR/RULE の ID・slug）を抽出します。**この抽出だけがエージェントの仕事**です。
4. `read-domain.py` を実行します。`version` / `source_manifest` の鮮度判定（fail-closed）・`when_changed` / `paths[]` 照合・cite 解決・`depends_on` traversal・`must_review` 展開・relevance ランキング・「本体 / 本体あふれ / 参考用語 / 参考インシデント」への振り分けまでを、このスクリプトが決定的に行います。手で照合・順位付けを再実装しません。

   ```bash
   python3 docs/domain/scripts/read-domain.py [PROJECT_ROOT] \
     --triggers=table:x,module:y --paths=path1,path2 \
     --cite-from=spec.md,design.md
   ```

5. 出力 JSON を使います。`context_refs`（本体）/ `overflow_refs`（本体あふれ、`demoted_count` 件）/ `glossary_refs`（参考用語）/ `postmortem_refs`（参考インシデント）。`warnings` に `unsupported-version` / `stale` がある場合はドメイン参照を停止し（fail-closed）、index 再生成を案内します。PyYAML未導入で鮮度再計算ができない場合はスクリプト自身が`missing-dependency`として非ゼロ終了で停止するため、`pip install pyyaml`または`uv run --with pyyaml`で導入してから再実行します。解決できなかった引用は `warnings` に `unresolved-cite:{引用}` として記録され、`cite_resolution` 側には `resolved: null` と理由（`legacy-numeric-no-backfill` / `unrecognized`）が載ります。
6. 直接一致が 0 件（`warnings` に `no-direct-match`、`match_diagnostics.raw_direct_match_total` が 0）の場合、そこで「該当知識なし」と判断せず、出力の `next_actions` に従って入力を補正します。action は原因別に入ります（詳細な意味論は配布元 `policies/domain-read-guide.md` が正本）。

   - trigger 入力がある場合: `file:` は登録済みの語との**完全一致**で照合されます。`concept:` は `when_changed` 登録値との完全一致に加え、glossary の term/aliases と正規化（NFKC + casefold + trim + 空白圧縮）後の完全一致でも照合されますが、いずれも完全一致であり、一般語・類義語・部分語ではヒットしません（例: `concept:支払い` は登録済みの `concept:支払い方法` にヒットしない。詳細な意味論は配布元 `policies/domain-read-guide.md` が正本）。`--list-triggers`（入力 trigger と同じ prefix を `--trigger-prefix=<prefix>` で指定）で `active_count > 0` の実在語彙を確認し、抽出した語の表記を合わせます。
   - paths 入力がある場合: paths を repo-relative（区切りは `/`）に正規化し、対象 node の `paths[]` に具体パスまたは glob が登録されているか確認します。非 glob のディレクトリパスは配下ファイルにも一致します。paths だけを渡したゼロヒットでは、`next_actions` に `--list-triggers` の案内は入りません。

   補正後の再実行は**最大1回**です。再実行でも 0 件のときに初めて「該当知識なし」と判断し、試した trigger / paths と再試行済みである旨を明示します。引用（cite）が 1 件以上解決している場合、または glossary の term/aliases に 1 件以上直接ヒットしている場合（`match_diagnostics.glossary_direct_match_total` が 1 以上）は `no-direct-match` になりません（この再試行は必須ではありません）。

   ```bash
   python3 docs/domain/scripts/read-domain.py [PROJECT_ROOT] --list-triggers --trigger-prefix=concept
   ```

7. `warnings` に `status-filtered-match` がある場合（登録は存在するが、直接一致した `rule` / `adr` / `spec` が現在の `--status` で全件除外された状態）、知識未登録として扱いません。status は自動拡張せず、履歴参照が必要な場合のみ明示的に `--status` を指定して再実行します。

### trigger の抽出方法

AIエージェントは、仕様書・設計書・実装計画・差分・変更ファイル一覧から、次の形式の trigger を抽出します。精密な自然言語解析は不要です。見出し、箇条書き、ファイルパス、テーブル名、API パスを grep できる粒度で拾います。

| trigger | 抽出元の例 |
|---|---|
| `table:X` | テーブル名、DB、エンティティ、`related_tables:` |
| `module:X` | モジュール名、クラス名、サブシステム名、ディレクトリ名 |
| `endpoint:X` | API パス、ルート定義、画面・API 一覧 |
| `file:X` | 明示された修正対象ファイル、差分に含まれるファイル |
| `concept:X` | 業務概念、設計概念、用語として扱うべき見出し |

照合の意味論は prefix ごとに異なります。`table:` は大文字小文字を無視した完全一致、`module:` は namespace の前方一致（`Bookend` ↔ `Bookend.Xml`）、`endpoint:` は前方一致、`file:` は**完全一致**です。`concept:` は `when_changed` 登録値との完全一致に加え、glossary の term/aliases と正規化（NFKC + casefold + trim + 空白圧縮）後の完全一致でも照合されます（部分一致はヒットしません。詳細は配布元 `policies/domain-read-guide.md` が正本）。特に `concept:` は一般語からの推測ではヒットしないため、迷ったら `--list-triggers` で実在語彙を確認してから抽出します。

### 抽出結果の分け方

| 区分 | 含める種類 | 上限 | 扱い |
|---|---|---:|---|
| 本体 | `rule` / `adr` / `spec` | 10件 | 作業前に必ず内容を確認する |
| 本体あふれ | `rule` / `adr` / `spec` | なし | 本体上限を超えた分を降格。`node_id` と `title` だけを残し、確認は任意 |
| 参考用語 | `glossary` | 10件 | 用語の意味や表記を合わせるために確認する |
| 参考インシデント | `postmortem` | 3件 | 同じ失敗を避けるため、概要と教訓を確認する |

この照合・ランキング・3 区分の振り分けは、決定的スクリプト `docs/domain/scripts/read-domain.py`（配布元 `~/.agents/scripts/domain/read-domain.py`）が行います。AIエージェントは概念トリガー（`concept:` / `table:` / `module:` 等）を仕様文から抽出してスクリプトに渡し、出力 JSON（`context_refs` / `overflow_refs` / `glossary_refs` / `postmortem_refs` / `demoted_count` / `cite_resolution`）をそのまま使います。手で照合・順位付けを再実装しません。

本体は種類（type）ではなく「変更への関連度」で順位付けします。次のキーで上から順に並べ、上位を本体に入れます。

1. 明示参照（cite・解決済み）: 仕様・設計・差分の引用を `node_id` に解決したもの。解決は Tier1 `node_id` 完全一致 → Tier2 slug 一致（改名後も slug は保持されるため legacy 参照も解決可能）→ Tier3 数字のみ legacy（解決不能・`unresolved-cite` 警告）の順。解決済みノードは traversal の起点に含め、`rule` / `adr` / `spec` は本体へ、`glossary` / `postmortem` は対応する参考一覧へ優先的に充填する
2. hops: 0（直接一致）＞ 1（二次・`must_review` 到達）
3. ヒット強度: `paths` 一致かつ `when_changed` 一致 ＝ 2 ＞ 片方だけ ＝ 1
4. relevance（specificity 重み付け）: マッチしたトリガーと `paths` を specificity で重み付けした合計。**素のヒット件数ではありません**（多数列挙したノードの不当な上位化を防ぐ）。`file`/`table`/`endpoint`=3、`concept`/`module`=2、`paths`一致=各 3。粗い module（ディレクトリ的・namespace root・高 document-frequency）は 1 へ減点
5. status: `Active` / `Accepted` ＞ `Proposed`
6. 同点のときの決め方: `date` 降順 → `node_id` 昇順（結果が一意になる）

充填と降格のルール:

- 充填の順番は、(1) 明示参照されたものを無条件で本体へ → (2) 種類ごとの最低枠を確保 → (3) 残り枠を上の順位で埋める、です。
- 種類ごとの最低枠: 直接一致（hops:0）の `adr` / `spec` と `rule` は、それぞれ最低 3 件（あれば）を本体に確保します。片方が足りなければ、もう片方へ枠を回します。これで一方の種類が枠を独占して、もう一方の直接一致が締め出される事態を防ぎます。
- 上限を超えたものは捨てず「本体あふれ」へ降格します。直接一致（hops:0）でも降格対象になりえます。
- 降格が起きたら「直接一致 N 件のうち M 件を本体あふれへ降格」のように件数を示します（黙って落とさない）。
- 種類を第一基準にした打ち切り（例: `rule` を全部優先して `adr` を切る）はしません。順位は上の関連度キーで決めます。

### 受け取った本体の意味 triage

スクリプトが返す本体（`context_refs`）は「関連*しうる*候補を決定的に順位付けしたもの」であって、「意味的に確定した必読集合」ではありません。スクリプトは取りこぼしを防ぐこと（recall）に徹し、トリガが一致しても**業務的に本当に関係するか**までは判定しません。relevance の順位付けは specificity の統計的な近似であり、意味の判断ではありません。意味的な妥当性の最終判断は、出力を受け取った AIエージェントの責務です。

作業前に本体の各ノードを確認（`Read`）したうえで、`matched_trigger` / `matched_path` / `relevance` を根拠に「この変更に意味的に効くか」を一文で判定します。

- 低 specificity なトリガの単独一致（例: 変更の中心でないテーブル 1 個だけが一致し、`paths` 不一致）で、業務的に無関係と判断したノードは、本体の必読報告から外してよい。
- ただし**サイレント除外は禁止**です。外したノードと理由を必ず明示します（例:「`table:books` の単独一致だが、本変更は価格を扱わないため除外」）。
- triage はあくまで**報告時の取捨**です。スクリプトの出力（順位・スコア）は書き換えず、判断はエージェント側で記録します。
- 迷う場合は外さず本体に残します。漏れ（必読の取りこぼし）はノイズより損失が大きいためです。

### `meta.json.domain_context` がある場合

仕様駆動の作業で `meta.json.domain_context` がある場合、AIエージェントはこれを既知のドメイン知識キャッシュとして扱います。

- `primary_nodes`、`secondary_nodes`、`must_review`、`glossary_refs`、`postmortem_refs` を既知ノード集合として読みます。
- 新しい trigger を抽出した場合は、既知ノードに含まれないものだけを追加候補にします。
- 実装前の必読リストには、既知ノードと今回新しく見つかったノードの両方を含めます。
- フェーズ完了時に新しいノードを加える場合は、どのフェーズで拾ったかを `accrued_from` として記録します。
- `generated_at` や `last_updated_at` は履歴用途です。`index.json` の鮮度判定には使いません。
- 実スキーマには、このほか `source_triggers`（フェーズ横断で累積した trigger 集合）、`domain_overflow_refs`、`history`（フェーズ別の追加件数）、`warnings`、`index_manifest_hash` が含まれます。これらを生成・更新していた AIDD ワークフロースキルは廃止済みで、現行スキルはこのキャッシュを書きません。既存プロジェクトに残っているものは読み取り専用の参考情報として扱います。

## `docs/domain/` の全体像

```text
docs/domain/
├── README.md                       # ドメイン知識の入口
├── adr/                            # 設計判断の記録
├── rules/                          # レビュー基準・運用ルール
├── postmortems/                    # 障害や不具合から得た教訓
├── glossary/                       # 用語集
├── specs/                          # 機能仕様
├── templates/                      # 新規作成用テンプレート。手で編集しない
├── scripts/                        # 移行・index 再生成・検証・evidence 採掘用の Python スクリプト
├── evidence/                       # 自動生成。手で編集しない（Layer 2）
│   └── observations/               # mine-evidence.py が生成する observation JSON
├── evidence-ledger.jsonl           # 自動生成（rebuild-index 派生）。手で編集しない
└── index.json                      # 自動生成ファイル。手で編集しない
```

### 手で編集しない場所

- `index.json`
- `evidence/observations/`（`mine-evidence.py` が生成）
- `evidence-ledger.jsonl`（`rebuild-index.py` が派生生成）
- `templates/`
- `scripts/`

`templates/` と `scripts/` は配布元から更新される前提です。必要な修正がある場合は、配布元側へ提案します。`evidence/` 配下と `evidence-ledger.jsonl` は決定的スクリプトが生成・更新する自動生成ファイルであり、手では編集しません。

## ドキュメントの種類

| 種類 | 目的 | 置き場所 | ファイル名 | 目安サイズ |
|---|---|---|---|---|
| ADR | 設計判断を残す。何を選び、なぜ選んだかを書く | `adr/` | `ADR-YYYYMMDD-HHMMSS-xxxx-{slug}.md` | 100行以内 |
| RULE | 今後も守るレビュー基準や運用ルールを書く | `rules/` | `RULE-YYYYMMDD-HHMMSS-xxxx-{slug}.md` | 50行以内 |
| postmortem | 障害・不具合の経緯と再発防止策を書く | `postmortems/` | `INC-YYYYMMDD-HHMMSS-xxxx-{slug}.md` | 200行以内 |
| glossary | 用語の意味をそろえる | `glossary/` | `{term-slug}.md` | 200行以内 |
| spec | 機能の現在の仕様を残す | `specs/` | `{app}--{feature-key}.md` | 300行以内 |

## どの種類を選ぶか

- 判断の理由を残したい場合は **ADR** を使います。
  - 例: 「テナント分離を DB の RLS ではなくアプリ層フィルタで行う」
- 今後のレビューで毎回確認したい基準は **RULE** を使います。
  - 例: 「注文確定後の金額は直接更新しない」
- 障害や不具合の学びを残す場合は **postmortem** を使います。
  - 例: 「デプロイ順序の誤りで一時的に画面が表示できなかった」
- 用語の意味をそろえたい場合は **glossary** を使います。
  - 例: 「テナント」「組織」「出版社」の違い
- 機能の現状を確認したい場合は **spec** を使います。
  - 例: 「電子書籍定期購読の登録・更新・解約仕様」

迷った場合は、まず「将来の自分や新しいメンバーが何を知りたいか」で考えます。理由なら ADR、守るべき基準なら RULE、用語なら glossary です。

## ファイル名のルール

### ADR / RULE / postmortem

形式:

```text
<TYPE>-YYYYMMDD-HHMMSS-xxxx-<slug>.md
```

各要素の意味:

| 要素 | 意味 |
|---|---|
| `TYPE` | `ADR`、`RULE`、`INC` のいずれか |
| `YYYYMMDD` | 作成日 |
| `HHMMSS` | 作成時刻 |
| `xxxx` | 英小文字の hex 4 文字。ファイル名の衝突を避けるために使う |
| `slug` | 内容を短く表す英小文字とハイフン |

例:

```text
ADR-20260523-101230-a7f3-tenant-filter-vs-rls.md
RULE-20260523-101245-b9c2-no-direct-db-access.md
INC-20260523-101301-b4c9-deploy-order-incident.md
```

4桁 hex は次のように作れます。

```bash
python3 -c "import secrets; print(secrets.token_hex(2))"
```

### glossary

形式:

```text
{term-slug}.md
```

1用語につき1ファイルです。複数の用語を1ファイルにまとめません。

例:

```text
tenant.md
subscription.md
billing-cycle.md
```

### spec

形式:

```text
{app}--{feature-key}.md
```

`app` と `feature-key` は 2 連ハイフン `--` で区切ります。

例:

```text
book--ebook-subscription.md
admin--user-management.md
```

## frontmatter の書き方

frontmatter は、Markdown ファイルの先頭に書くメタ情報です。検索、関連付け、検証に使います。

### 必須フィールド

```yaml
---
title: <タイトル>
type: adr | rule | glossary | postmortem | spec
date: YYYY-MM-DD
status: <状態>
context: <ブランチ名 / PR番号 / 関連作業>
---
```

補足:

- `glossary` は追記・修正して育てる文書なので、`status` は不要です。
- `spec` は専用の追加フィールドを持つ場合があります。既存の `spec` の形式に合わせます。
- `context` には、その文書を作ったきっかけが分かる情報を書きます。

## `node_id` のルール

`node_id` は、ドキュメントを一意に指す ID です。省略した場合は、index 再生成時にファイル名から作られます。手で書く場合は、必ずファイル名と一致させます。

| 種類 | 形式 | 例 |
|---|---|---|
| ADR | `adr:<filename-stem>` | `adr:ADR-20260523-101230-a7f3-tenant-filter-vs-rls` |
| RULE | `rule:<filename-stem>` | `rule:RULE-20260523-101245-b9c2-no-direct-db-access` |
| postmortem | `postmortem:<filename-stem>` | `postmortem:INC-20260523-101301-b4c9-deploy-order-incident` |
| glossary | `glossary:{term-slug}` | `glossary:tenant` |
| spec | `spec:{app}--{feature-key}` | `spec:book--ebook-subscription` |

## ドキュメント同士の関連付け

関連付けを書いておくと、変更時に一緒に確認すべき文書を見つけやすくなります。

### `depends_on`

他のドキュメントに依存・参照している場合に書きます。

```yaml
depends_on:
  - id: rule:RULE-20260523-101245-b9c2-no-direct-db-access
    relation: references
```

使える `relation` は次の5種類です。

| relation | 意味 |
|---|---|
| `supersedes` | この文書が、別の文書を置き換える |
| `refines` | この文書が、別の文書を詳しくする |
| `implements` | この文書が、別の仕様を実装する |
| `references` | 関連する文書として参照する |
| `derives_from` | この文書が、別の文書から派生している |

### `when_changed`

「何が変わったら、この文書を読み直すべきか」を書きます。

```yaml
when_changed:
  - table:tenants
  - module:auth
  - file:src/services/TenantService.ts
  - endpoint:/api/tenants
  - concept:テナント分離
```

| prefix | 対象 | 例 |
|---|---|---|
| `table` | DB テーブル | `table:users` |
| `module` | ソースモジュール | `module:auth` |
| `endpoint` | API エンドポイント | `endpoint:/api/login` |
| `file` | 個別ファイル | `file:src/payment/processor.ts` |
| `concept` | 業務概念や設計概念 | `concept:テナント分離` |

### `must_review`

この文書を確認するときに、一緒に確認すべき文書の `node_id` を書きます。

```yaml
must_review:
  - glossary:tenant
  - adr:ADR-20260523-101230-a7f3-tenant-filter-vs-rls
```

glossary を参照する場合は `glossary:{term-slug}` を使います。`glossary:{集約名}#用語` のような書き方は使いません。

### `paths`

この文書が関係するコードや設定ファイルのパスを書きます。

```yaml
paths:
  - src/auth/filter.ts
  - src/auth/tenant_context.ts
```

ルール:

- リポジトリルートからの相対パスで書きます。
- できるだけ具体的なファイルパスを書きます。
- glob は必要なときだけ使います。
- ディレクトリ丸ごとではなく、責務が分かる単位で書きます。
- 1つの文書で `paths` の該当ファイルが 30 件を超えると警告、100 件を超えるとエラー扱いです。

## frontmatter に書かない項目

次の項目は自動生成側で扱うため、frontmatter に書きません。

- `evidence`
- `confidence`
- `confidence_state`
- `families`
- `observed_at`
- `needs_review`
- `silent_rewrite_count`

## frontmatter の例

```yaml
---
title: テナント分離にアプリ層フィルタを採用
type: adr
date: 2026-05-23
status: Accepted
context: PR-142
node_id: adr:ADR-20260523-101230-a7f3-tenant-filter-vs-rls
depends_on:
  - id: rule:RULE-20260523-101245-b9c2-no-direct-db-access
    relation: references
when_changed:
  - table:tenants
  - module:auth
must_review:
  - glossary:tenant
paths:
  - src/auth/filter.ts
  - src/auth/tenant_context.ts
---
```

## 本文を書くときの考え方

- 1ファイルにつき、1つのテーマに絞ります。
- 結論だけでなく、理由と背景も書きます。
- コードを読まないと分からない略語は避けます。
- 判断に迷った点、採用しなかった案、制約も残します。
- 情報がない場合は見出しを消さず、「なし」または「不明」と書きます。
- 日付、PR 番号、関連ファイルなど、あとから確認できる手がかりを残します。

## ステータスとライフサイクル

### ADR

```text
Proposed -> Accepted -> Superseded または Deprecated
```

置き換えた場合:

```yaml
status: Superseded
replaced_by: adr:ADR-20260601-110000-c1d2-new-tenant-strategy
```

### RULE

```text
Active -> Deprecated
```

廃止した場合:

```yaml
status: Deprecated
deprecated_reason: 新ルール RULE-20260601-... に統合
deprecated_at: 2026-06-01
```

### postmortem

```text
Draft -> Reviewed
```

### glossary

ステータスは持ちません。必要に応じて追記・修正します。

### spec

```text
Active -> Superseded または Deprecated
```

置き換えた場合は、`replaced_by` に後継文書の `node_id` を書きます。

## 物理削除は原則禁止

古くなった文書も、履歴として価値があります。削除ではなく、`status` を `Deprecated` または `Superseded` に変えて残します。

どうしても削除が必要な場合は、他の文書の `depends_on` や `must_review` から参照されていないことを確認してから行います。

## AIエージェントの追加・更新判断

AIエージェントは、仕様整理・設計・実装・レビュー・障害対応の中で得た知識を、その場限りにせず `docs/domain/` へ残す候補として扱います。

### 新規作成するもの

| 見つけた内容 | 作る候補 |
|---|---|
| 選択肢を比較して決めた設計判断 | ADR |
| 今後も繰り返し使う判定基準・レビュー基準 | RULE |
| チーム内で意味をそろえるべき用語 | glossary |
| 障害・不具合の原因、対策、教訓 | postmortem |
| 機能の現在仕様 | spec（実装に使った設計・実装ドキュメントを基に作成） |

### 更新するもの

既存文書がある場合は、まず更新で足りるかを確認します。

- 既存 ADR の判断を置き換える場合は、新しい ADR を作り、旧 ADR を `Superseded` にします。
- 既存 RULE が不要になった場合は、削除せず `Deprecated` にします。
- glossary は同じ用語の既存ファイルがあれば、そのファイルを更新します。
- postmortem は過去事実の記録なので、原則として追記・補足に留めます。
- spec は、設計・実装ドキュメントを基に `AUTO` ブロックを再生成して更新します。`MANUAL` ブロックは保持します。

### 候補として抽出する情報

AIエージェントは、次の情報源から ADR / RULE / glossary / postmortem の候補を抽出します。

| 情報源 | ADR 候補 | RULE 候補 | glossary 候補 | postmortem 候補 |
|---|---|---|---|---|
| 仕様整理・Q&A | 選択肢比較を伴う決定 | 以後も使う判定基準 | 新しく出た業務用語 | なし |
| 詳細設計 | 技術選定、責務分割、境界設計 | 実装時に守る制約 | 設計上の固有概念 | なし |
| 実装計画 | 確定方針、既存挙動の維持・変更判断 | 再発防止として残すべき条件 | 型名、状態名、画面名など | なし |
| 実装差分 | 計画になかった判断、API 形状、命名選択 | null、上限値、競合などの繰り返し条件 | 新しい列挙値、DB列名、ドメイン語 | 実装中に解決した障害・不具合 |
| 反省・振り返り | 次回以降も使う技術判断 | 教訓、レビュー観点、再発防止策 | 認識違いが起きた用語 | 障害・不具合の経緯と教訓 |

差分が既存の仕様・計画どおりに実装されただけの場合は、重複して候補化しません。

### 候補ファイルの扱い

確定前の候補は、プロジェクトルート直下の `.tmp/domain-candidates/` に置きます。

```text
.tmp/domain-candidates/
├── adr-candidate-YYYYMMDD-NNN.md
├── rule-candidate-YYYYMMDD-NNN.md
├── postmortem-candidate-YYYYMMDD-NNN.md
└── glossary-candidate-YYYYMMDD-NNN.md
```

候補ファイルには、次の情報を含めます。

- 候補の種類
- タイトル
- 候補化した理由
- 参照した仕様・設計・差分
- 正本化時に補完が必要な点
- 既存 ADR / RULE / glossary との重複・関連候補

候補ファイルは正本ではありません。正本化する前に、人間の確認を受けます。候補ファイルを削除する場合も、必ず確認を受けてから行います。

### 正本化する価値の判定（ソース導出性）

正本（索引されるノード）にする価値の核は「コード（ソース・設計）から機械的に導出できない知識か」です。導出できる知識はコードが正本であり、文書はその射影にすぎません。候補ごとに、次の3段階を明示します。

- **不可** — 選定理由・トレードオフ・規範（〜すべき / 禁止）・意図など、コードを読んでも復元できない（残す価値が高い）
- **部分的** — 挙動はコードから追えるが、背景や適用条件は文書がないと分からない
- **可** — コード / 設計 / コメントから機械的に追える、または型・テスト・lint で既に強制済み（残す価値が低い。原則見送り）

「可」の候補を正本化するには、導出値を上回る非自明な背景の明示が必要です。低価値の兆候（機械的に強制済み / 一箇所だけの実装詳細 / 既存ハウスルール（AGENTS.md 等）の焼き直し / トリガー無し / そのドメインでは自明）に該当する候補は見送り、コードコメントや既存文書への追記を検討します。判断に迷う場合は保守的（見送り側）に寄せます。

`when_changed` の `module:` trigger は、具体的なクラス / コンポーネント単位を優先します。トップレベルのパッケージ / ディレクトリのような粗い module は `read-domain.py` で減点され、無関係なノードを広く巻き込みます。粗い候補しか作れない場合は、より具体的な `file:` / `concept:`、または下位の `module:` へ絞り込みます。

### 正本化するときの確認事項

候補を `docs/domain/` へ移す前に、まず「正本化する価値の判定」を行ったうえで、次を確認します。

1. 同じ意味の文書が既にないか。
2. `depends_on` に入れるべき既存文書があるか。
3. `when_changed` に入れるべき trigger があるか。
4. `must_review` に入れるべき文書があるか。
5. `paths` に入れるべき具体的なコード・設定ファイルがあるか。
6. 関連が何もない孤立ノードでよいか。

`depends_on`、`when_changed`、`must_review`、`paths` は、候補が空でも黙って省略しません。候補がない場合は、そのままでよいことを確認してから進めます。

### 候補を正本化する手順

上の確認事項をすべてクリアしたら、候補ファイルの内容を正本へ移します。新規に正本を作る作業そのものは「新しく追加する手順」と同じです。

1. 確認事項（このセクション）をすべて満たすことを確認します。
2. 「新しく追加する手順」に従って正本を作成します。候補ファイルに書いた frontmatter 素案・本文素案を、テンプレートへ転記します。
3. index を再生成し、検証します（「新しく追加する手順」の手順 5・6）。
4. 正本化が済んだら、対応する候補ファイル（`.tmp/domain-candidates/` 配下）を削除します。正本に取り込んだ内容は候補側に残しません。
5. 新規の正本・自動更新されたファイルを一緒にコミットします。

候補ファイルの削除は、正本化の確認を受けたあとに行います（確認前の削除はしません）。

## 新しく追加する手順

1. 種類を選びます。
2. テンプレートをコピーします。
3. frontmatter を書きます。
4. 本文を書きます（ADR / RULE は本文先頭の見出しに連番を付けます。次項参照）。
5. index を再生成します。
6. 検証します。
7. 新規文書と自動更新されたファイルを一緒にコミットします。

### ADR / RULE 本文見出しの連番ルール

ADR と RULE は、本文先頭の H1 見出しに**連番**を付けます。ファイル名・`node_id` はタイムスタンプ形式（`ADR-YYYYMMDD-HHMMSS-xxxx-{slug}`）ですが、見出しだけは人が追いやすいよう `ADR-NNN` / `RULE-NNN` の通し番号を使います。

```markdown
# RULE-024: サブスク請求期間区分の対象判定はフロント/バックで同一の3条件ANDを保つ
```

- 番号は、その種類の既存最大番号 + 1 を使います（種類ごとに独立した連番）。
- 既存の最大番号は次で確認できます。

  ```bash
  grep -h "^# RULE" docs/domain/rules/*.md | sort | tail -1
  grep -h "^# ADR" docs/domain/adr/*.md | sort | tail -1
  ```

- 並行するブランチで同じ番号を採ってしまうことがあります。マージ後に `validate.py` が `duplicate-heading-number` 警告で検出するので、後からマージした側が番号を振り直します。
- glossary・postmortem・spec の見出しには連番を付けません（glossary は用語名、postmortem・spec はそれぞれの見出し規約に従います）。

### テンプレートをコピーする例

ADR の例:

```bash
cp docs/domain/templates/adr-template.md \
  docs/domain/adr/ADR-$(date +%Y%m%d-%H%M%S)-$(python3 -c "import secrets; print(secrets.token_hex(2))")-<slug>.md
```

glossary の例:

```bash
cp docs/domain/templates/glossary-template.md docs/domain/glossary/<term-slug>.md
```

RULE と postmortem も、それぞれ対応するテンプレートを使います。

出力先ディレクトリがまだ無い場合（初回の postmortem など）は、先に作成します。

```bash
mkdir -p docs/domain/postmortems
```

### index を再生成する

```bash
python3 docs/domain/scripts/rebuild-index.py --write --json .
```

### 検証する

```bash
python3 docs/domain/scripts/validate.py .
```

エラーが出た場合は、frontmatter や参照先を直してから、index 再生成と検証をもう一度実行します。

## 既存ドキュメントを更新する手順

1. 対象ファイルを編集します。
2. index を再生成します。
3. 検証します。
4. 対象ファイルと自動更新されたファイルを一緒にコミットします。

### AIエージェントによる更新制約

AIエージェントは、既存文書を無断で大きく書き換えません。特に ADR と RULE は、過去の判断やレビュー基準の記録なので、履歴が失われる更新を避けます。

- ADR / RULE の本文を自動で上書きしません。
- 追記で足りる場合は append-only の差分案を出します。
- 既存判断を置き換える場合は、新しい ADR / RULE を作り、旧文書を `Superseded` または `Deprecated` にします。
- spec を更新するときは `AUTO` ブロックだけを再生成し、`MANUAL` ブロックは保持します。
- 判断に迷う場合は、候補ファイルまたは差分案までに留め、確認を受けてから正本を更新します。
- `needs_review` や `confidence` のような一時的な状態は frontmatter に書きません。

## 廃止・置き換えの手順

1. 旧文書の `status` を `Deprecated` または `Superseded` に変えます。
2. `Superseded` の場合は、`replaced_by: <新node_id>` を追記します。
3. 新文書がある場合は、`depends_on` に `relation: supersedes` で旧文書を指定します。
4. index 再生成と検証を実行します。

## 既存の手書きドキュメントを取り込む

このシステムを導入する前から手書きの ADR / RULE / glossary / postmortem がある場合、それらを正本（v3 frontmatter 付き）へ適合させて取り込みます。テンプレートの見た目に合わせるだけでは不十分で、本体は `node_id` / `depends_on` / `when_changed` / `paths` を付けることです。これがあって初めて `read-domain.py` の決定的な読み出しと `validate.py` の検証が効きます。`validate.py` が通ることが「取り込み完了」の目安になります。

### 取り込みの手順

文書1件ごとに、次を行います。

1. 種類を判定します（ADR / RULE / glossary / postmortem）。
2. 対応するテンプレート（`docs/domain/templates/`）の frontmatter を、既存本文の先頭に付けます。本文はそのまま活かします。
3. 「正本化するときの確認事項」に従い、`depends_on` / `when_changed` / `must_review` / `paths` を埋めます。空でよい場合も、空でよいことを確認してから進めます。
4. ファイル名と `node_id` を規約に合わせます（「ファイル名のルール」「`node_id` のルール」参照）。
5. すべて置き終えたら、index を再生成して検証します。

   ```bash
   python3 docs/domain/scripts/rebuild-index.py --write --json .
   python3 docs/domain/scripts/validate.py .
   ```

エラーが出た場合は、frontmatter や参照先を直してから、index 再生成と検証をやり直します。

### つなぎ込みが要のところ

1件ごとの整形よりも、文書どうしの関係づけのほうが判断を要します。

- 古い判断を置き換える場合は、新しい文書の `depends_on` に `relation: supersedes` を入れ、旧文書を `Superseded` にします（「廃止・置き換えの手順」参照）。
- 詳細化の関係は `relation: refines` で表します。
- 変更を関連づけたいコード・テーブル・概念を、`when_changed` の trigger と `paths` に入れます。

### スキルによる補助（任意）

書く側スキルが `~/.claude` に導入されていれば、取り込みを補助できます。

- `/domain-extract <既存文書のパス>` … 既存ドキュメントから候補（`.tmp/domain-candidates/`）を抽出します。
- `/capture-adr`・`/capture-rule`・`/capture-glossary`・`/capture-postmortem` … 候補を frontmatter 付きの正本へ昇格します。
- `/domain-status` → `/domain-validate` … index を再生成し、検証します。
- `/domain-edge-audit` … 宣言した `depends_on` の向き・妥当性を点検します。

スキルが無くても、上の手順（テンプレート＋ `docs/domain/scripts/`）だけで取り込めます。

## メンテナンススクリプト

`scripts/` 配下の Python スクリプトは、frontmatter 解析に PyYAML を使います。未導入の場合は、次のいずれかで実行環境に追加します。

```bash
pip install pyyaml
```

または:

```bash
uv run --with pyyaml docs/domain/scripts/validate.py .
```

### `rebuild-index.py`

index を再生成します。

```bash
python3 docs/domain/scripts/rebuild-index.py --write --json [PROJECT_ROOT]
```

| オプション | 意味 |
|---|---|
| `--write` | 実際にファイルを書き換える。付けない場合は dry-run |
| `--check` | 書き換えずに index の鮮度だけを検査する（`--write` も `--check` も無い場合の既定動作） |
| `--json` | 結果を JSON 形式で出力する |
| `PROJECT_ROOT` | プロジェクトルート。省略時は現在のディレクトリ |

実行するタイミング:

- ADR、RULE、postmortem、glossary、spec のいずれかを追加・更新したあと

主な処理:

- frontmatter から `index.json` を生成する
- `source_manifest.manifest_hash` を更新する
- `evidence/observations/*.json`（Layer 2）から派生レジャ `evidence-ledger.jsonl` を再生成する

### `read-domain.py`

変更前に関連ドメイン知識を読み出します（決定的）。照合・cite 解決・traversal・relevance ランキング・3 区分の振り分けをまとめて行い、JSON を返します。

```bash
python3 docs/domain/scripts/read-domain.py [PROJECT_ROOT] \
  --triggers=table:x,module:y --paths=path1,path2 \
  --cites=adr:... --cite-from=spec.md,design.md
```

| オプション | 意味 |
|---|---|
| `--triggers` | `prefix:value` のカンマ区切り（仕様文から抽出した概念トリガー） |
| `--paths` | repo-relative の変更/対象ファイルのカンマ区切り |
| `--cites` | 引用トークン（`adr:...` / `ADR-019-slug` 等）のカンマ区切り |
| `--cite-from` | 引用を抽出するファイル（仕様/設計/差分）のカンマ区切り |
| `--hop` | traversal 最大ホップ（既定 1、最大 2） |
| `--status` | status フィルタ（既定 `Active,Accepted,Proposed`） |
| `--now` | evidence decay の基準時刻（`YYYY-MM-DD`、既定は実行日）。再現が要る場合のみ明示 |
| `--no-evidence` | evidence があっても無視して純 Layer 1 出力を得る（デバッグ用） |
| `--list-triggers` | index に登録済みの `when_changed` trigger 語彙を prefix 別に JSON で出力して終了する。`concept` 語彙には glossary の term/aliases が正規形（NFKC + casefold + trim + 空白圧縮）で含まれる。各項目は `{value, count, active_count, total_count}`（`count == total_count`。`table:` は小文字へ正規化・集約、`active_count` は現在の `--status` を通過した node 数）。直接一致 0 件時の語彙照合に使う |
| `--trigger-prefix` | `--list-triggers` と併用し、出力を 1 prefix（`table` / `module` / `endpoint` / `file` / `concept`）へ絞る。不正値は `invalid-trigger-prefix:{値}` を warning に入れ、候補を返さない |

出力 JSON: `version` / `context_refs`（本体）/ `overflow_refs`（本体あふれ）/ `glossary_refs` / `postmortem_refs` / `direct_match_total` / `demoted_count` / `cite_resolution` / `warnings` / `match_diagnostics`（原因別診断。`raw_direct_match_total` / `status_filtered_main_direct_match_total` / `unmatched_triggers` / `glossary_term_match_total` / `glossary_alias_match_total` / `glossary_direct_match_total` 等の 12 フィールドを通常読み取り結果へ常時含む）。`warnings` に `unsupported-version` / `stale` がある場合は fail-closed とし、index 再生成を案内します。PyYAML未導入の場合は`warnings`ではなくスクリプト自身が`missing-dependency`として非ゼロ終了で停止します（`pip install pyyaml`または`uv run --with pyyaml`で導入します）。このほか `unresolved-cite:...`（未解決引用）、`cite-from-outside-root:...`（`--cite-from`指定パスがroot外または`..`含みのため当該ファイルのみ読まずにスキップ）、`invalid-trigger-prefix:...`（不正な trigger 形式）、`hop-clamped-to-2`、`broken-edge:...`、`unresolved-must-review:...` が入ることがあります（いずれも処理は継続する助言的警告）。trigger / paths を渡したのに生一致が 1 件も無く、解決済み引用も glossary term/aliases への直接ヒットも無い場合は `no-direct-match` が入り、`next_actions` に原因別の補正 action（trigger 入力があるときのみ `--list-triggers` / `--trigger-prefix` での語彙照合、paths 入力があるときのみ paths 登録確認、の順）が入ります。補正後の再実行は最大1回です（「作業開始時の読み取り手順」手順 6 を参照）。生一致した `rule` / `adr` / `spec` が現在の `--status` で全件除外された場合は `status-filtered-match` が入ります（知識未登録ではありません。status は自動拡張せず、手順 7 に従います）。field の意味論は配布元 `policies/domain-read-guide.md` を正本とします。

`evidence/observations/*.json`（無ければ `evidence-ledger.jsonl`）が在るときは、フラグなしで `edge_confidence[]` が自動的に追加されます。出力に含まれるエッジのうち両端が surfaced なものに対し、決定的に算出した `confidence_state`（`unknown` / `green` / `amber` / `red`）・`score`・`counted` を載せます。evidence が無ければこのキーは付かず、出力は純 Layer 1 と完全に一致します（confidence は advisory で、ノード選択・ranking には影響しません）。

### `validate.py`

整合性を検証します。

```bash
python3 docs/domain/scripts/validate.py [PROJECT_ROOT]
```

実行するタイミング:

- `rebuild-index.py` の後
- PR 提出前

主な検出内容:

- frontmatter の必須フィールド不足
- `node_id` の重複
- 存在しない `depends_on.id`
- 循環依存
- `paths[]` の形式違反
- frontmatter の `type` が許容値外、または配置ディレクトリと不一致
- `depends_on.relation` が許容5種以外
- `paths[]` の glob 展開件数が多すぎる状態
- `index.json` と frontmatter の不一致
- `context` の欠落（adr / rule / postmortem、警告）
- ADR / RULE の H1 見出し連番の重複（`duplicate-heading-number`、警告）
- status ライフサイクルの逸脱（許容外の status 値、supersedes 先が未 Superseded、警告）
- observation file の required fields / `observation_id` / canonical payload の整合（Layer 2）
- 派生 `evidence-ledger.jsonl` と observation files の不一致（Layer 2）

終了コード:

- 成功: `0`
- 失敗: `1`

### `mine-evidence.py`

Layer 2（エビデンス）の生成スクリプトです。宣言済みエッジに対し、両端ノードの `paths[]` 同士の git co-change を観測して `history` family の observation を決定的に生成します（人手 ack 不要・全自動）。

```bash
python3 docs/domain/scripts/mine-evidence.py [--max-commits=N] [PROJECT_ROOT]
```

| オプション | 意味 |
|---|---|
| `--max-commits` | git 履歴スキャンを直近 N コミットに制限（既定 2000） |
| `PROJECT_ROOT` | プロジェクトルート。省略時は現在のディレクトリ |

主な処理:

- `index.json` の宣言済みエッジを総当たりで採点する（エッジは新規作成しない）
- `raw_score = co_change_commits / max(1, min(from_commits, to_commits))` を算出する
- `evidence/observations/{observation_id}.json` を生成する（`source_family=history`, `freshness_basis=git-commit-time`）
- 同一エッジの history observation は最新の1件だけを残す（prune-before-write で二重計上を防ぐ）

実行するタイミング:

- 既定は手動運用です。ドメイン文書整備の節目（正本の追加・更新がまとまったとき）に、作業した人が回します。文書編集に伴う `rebuild-index` とは独立です。
- CI や定期実行に載せる場合は、プロジェクト側で実行主体とタイミングを決めます（履歴が育ってからで十分です）。

採点規則・confidence の量的定義は配布元の `policies/domain-evidence-ledger.md` を正本とします。生成後は `rebuild-index.py --write` → `validate.py` を連鎖させます（前方連鎖 `mine → rebuild-index → validate`）。

## エビデンス（Layer 2・任意）

ドメイン知識は二層で構成されます。

- 第1層（常時稼働）: frontmatter → `index.json` → `read-domain.py`。人が宣言した `depends_on` 等のエッジを決定的に読み出す。
- 第2層（エビデンス・任意）: `evidence/observations/*.json` → `evidence-ledger.jsonl`。宣言済みエッジへ git 由来の裏付けを付け、confidence を決定的に算出する。

第2層は両端とも決定的スクリプト運用です。生成は `mine-evidence.py`、読み取りは `read-domain.py` が evidence 在のとき自動で `edge_confidence` を載せます（フラグ不要、`--now` は再現用の任意上書き）。confidence は advisory であり、ノード選択・ranking には影響しません。evidence が無ければ純 Layer 1 として動きます。

## 変更前に関連知識を探す

AIエージェントは、コードや仕様を変更する前に、この章の手順で関連知識を抽出します。関連する ADR / RULE / spec が見つかった場合、それらは作業前の必読情報です。

### 標準の抽出手順

1. 変更対象（仕様・差分・変更ファイル）から trigger と引用を抽出します。
2. `read-domain.py` を実行します。`index.json` の鮮度判定（fail-closed）・`when_changed` / `paths[]` 照合・cite 解決・`depends_on` traversal・`must_review` 展開・relevance ランキング・3 区分振り分けまでを、このスクリプトが行います。
3. 出力の `context_refs`（本体）は、作業前に内容を確認し、「受け取った本体の意味 triage」に従って意味的に無関係なノードを取捨します（外したノードと理由は明示します）。`overflow_refs`（本体あふれ）は必要に応じて参照します。

`warnings` に `unsupported-version` / `stale` がある場合は、誤った知識を使わないため fail-closed とします。この場合は index 再生成を案内し、解消後にもう一度抽出します。PyYAML未導入の場合はスクリプト自身が`missing-dependency`として非ゼロ終了で停止するため、導入後にもう一度抽出します。

### 特定のテーブル・モジュール・ファイルを変更するとき

該当を `--triggers` / `--paths` に渡してスクリプトを実行します。

```bash
python3 docs/domain/scripts/read-domain.py . \
  --triggers=table:users,module:auth --paths=src/auth/filter.ts
```

`depends_on` traversal と `must_review` 展開はスクリプトが行うため、関連文書も出力に含まれます。

### 実装差分から影響を確認するとき

実装後やレビュー前には、差分から影響するドメイン知識を確認します。

1. `git diff --cached`（空なら `git diff`、base ref 指定時は `git diff <base-ref>...HEAD`）で変更ファイル一覧と差分本文を取得します。
2. 変更ファイルを `--paths`、差分本文（や設計書）を `--cite-from` に渡して `read-domain.py` を実行します。
3. 出力の `context_refs` / `overflow_refs` を、「受け取った本体の意味 triage」で取捨したうえで、確認すべきノードとして報告します（外したノードと理由は明示します）。
4. 更新が必要そうな場合でも、正本を即時上書きせず、追記案または候補ファイルとして提示します。

### 既存ルールを一覧する

```bash
ls docs/domain/rules/
grep -l "status: Active" docs/domain/rules/*.md
```

## `specs/` の扱い

`specs/` は機能仕様の置き場所です。機能の現在の仕様を確認・記録するために使います。

### spec の作成・更新

`spec` は、実装に使った設計・実装ドキュメント（詳細設計・実装プラン・実装レポート・対象ソース）を基に、AIエージェントが作成・更新します。「この設計を基に spec を書いて（更新して）」と、根拠となるドキュメントを渡して依頼します。

spec の雛形は配布しません。新しく作るときは、`specs/` にある既存の spec の構成（frontmatter・見出しの順番・`AUTO` / `MANUAL` ブロック）に合わせます。既存の spec が無いときは、frontmatter を「frontmatter の書き方」に従って書き（`type: spec`、`node_id: spec:{app}--{feature-key}`、`status: Active` など）、本文の見出しは根拠ドキュメントの内容に沿って立てます。設計・実装ドキュメントから生成する領域は `AUTO` ブロック、人が補足する領域は `MANUAL` ブロックで囲みます。`AUTO` ブロックは設計・実装ドキュメントから生成・再生成し、`MANUAL` ブロックは保持します。

作成・更新時の原則:

- 根拠となる設計・実装ドキュメントの提示を必須とします。推測で仕様を補わず、不明な項目は「なし」または「不明」と書きます。
- 更新時は `AUTO` ブロックだけを再生成し、`MANUAL` ブロックには手を加えません。
- `AUTO` / `MANUAL` のブロック境界コメントを壊しません。壊れている場合は更新を止め、先に手で直します。
- `source_digest` / `last_synced_at` / `last_synced_issue` / `spec_version` は省略してよく、`date` と `feature_key` を正とします。

### 編集してよい場所

`spec` には、設計・実装ドキュメントから生成される領域（`AUTO`）と、人が補足する領域（`MANUAL`）があります。境界は `<!-- BEGIN AUTO:... -->` / `<!-- END AUTO:... -->`、`<!-- BEGIN MANUAL:... -->` / `<!-- END MANUAL:... -->` コメントで示します。

してよいこと:

- `spec` を読む
- 設計・実装ドキュメントを渡して `spec` の作成・更新を依頼する
- `MANUAL` ブロックに補足やメモを書く

してはいけないこと:

- `AUTO` ブロックに手でメモを書き加える（次回の再生成で消えます。補足は `MANUAL` ブロックへ）
- 根拠ドキュメントなしに `spec` を作成・更新する
- `spec` を物理削除する

## やってはいけないこと

| やってはいけないこと | 理由 | 代替 |
|---|---|---|
| `index.json` を直接編集する | 自動生成ファイルのため、手で直すと整合性が崩れる | `scripts/rebuild-index.py` を実行する |
| ファイル名や `node_id` を安易に変える | 既存参照が切れる | 新文書を作り、旧文書を `Superseded` にする |
| 文書を物理削除する | 履歴や参照関係が失われる | `status` を `Deprecated` または `Superseded` にする |
| `spec` の `AUTO` ブロックに手でメモを書く | 次回の再生成で消える | `MANUAL` ブロックに書く |
| glossary を集約ファイルにする | 参照単位が崩れる | 1用語1ファイルにする |
| `templates/` を直接編集する | 更新時に上書きされる可能性がある | 配布元側へ提案する |
| `scripts/` を直接編集する | 更新時に上書きされる可能性がある | 配布元側へ提案する |
| `evidence/observations/` を手で編集する | `mine-evidence.py` の自動生成物のため、整合性が崩れる | `scripts/mine-evidence.py` を実行する |
| `evidence-ledger.jsonl` を手で編集する | observation files から派生生成されるため、再生成で消える | `scripts/rebuild-index.py --write` を実行する |
| `_legacy/` 配下に書き込む | 移行用領域のため | 触らない |

## トラブルシューティング

### `validate.py` が `node_id duplicate` を出す

同じ `node_id` が複数ファイルにあります。どちらかに新しい ID を割り当てます。

### `validate.py` が `unresolved depends_on` を出す

参照先の `node_id` が存在しません。入力ミス、参照先ファイルの削除、ファイル名変更がないか確認します。

### `validate.py` が `paths-expansion` を amber/red で出す

`paths` の glob が広すぎます。具体的なファイルパスにするか、文書を分けます。

### `rebuild-index.py` が `source_manifest mismatch` を出す

別の作業で frontmatter が変わっている可能性があります。最新状態を取り込んでから、もう一度 index を再生成します。

### 新規追加したのに `index.json` に出ない

`rebuild-index.py` を `--write` 付きで実行したか確認します。

### `domain_common` の import エラーが出る

`scripts/` 配下の `.py` ファイルがそろっているか確認します。不足している場合は、配布元から再取得します。

### `PyYAML is required` または `ModuleNotFoundError: No module named 'yaml'` が出る

PyYAML が未導入です。`pip install pyyaml` で導入します。uv を使う環境では、次のように1回だけ依存を注入して実行できます。

```bash
uv run --with pyyaml docs/domain/scripts/validate.py .
```

### マージで `index.json` がコンフリクトする

複数のブランチでドキュメントを追加・更新すると、自動生成ファイルは同じ箇所（`source_manifest.manifest_hash` / `updated_at` など）が必ず変わるため、Markdown 同士は衝突していなくてもコンフリクトします。

自動生成ファイルのコンフリクトは手でマージしません。手でマージすると `manifest_hash` がソースと一致しなくなり、`read-domain.py` が `stale` を検出してドメイン参照が止まります（fail-closed）。

次の手順で再生成して解決します。

1. Markdown 側（`adr/`、`rules/` など）のコンフリクトを先に解決します。
2. 自動生成ファイルはどちらか一方をそのまま採用します（例: `git checkout --theirs docs/domain/index.json`）。派生レジャ `evidence-ledger.jsonl` も同じく自動生成のため手でマージしません。
3. `rebuild-index.py --write` で `index.json` と `evidence-ledger.jsonl` を再生成します。
4. `validate.py` で検証してからコミットします。

## テンプレート一覧

テンプレートは `templates/` 配下にあります。

| ファイル | 用途 |
|---|---|
| `templates/adr-template.md` | ADR 新規作成 |
| `templates/rule-template.md` | RULE 新規作成 |
| `templates/postmortem-template.md` | postmortem 新規作成 |
| `templates/glossary-template.md` | glossary 新規作成 |

各テンプレート冒頭の注意書きに従い、見出し構造とサイズ上限を守ります。spec の雛形は配布しません（作り方は「spec の作成・更新」を参照）。

## 仕様・テンプレート・スクリプトの更新

この仕様、`templates/`、`scripts/` は配布元から導入されたものです。更新が必要な場合は、配布元の手順に従って取り込みます。

更新対象:

- この仕様
- `templates/*.md`
- `scripts/*.py`

更新で触らないもの:

- `adr/`
- `rules/`
- `glossary/`
- `postmortems/`
- `specs/`
- `index.json`
- `evidence/observations/`
- `evidence-ledger.jsonl`

既存のドメイン知識を守るため、通常のドキュメント更新と配布物の更新は分けて考えます。

### スクリプトの起動口

実行時のスクリプト起動口は、同梱（project-local）の`docs/domain/scripts/`を優先します。この仕様・AGENTS.md・個人スキル（`/domain-query`/`/domain-status`等）はいずれも`docs/domain/scripts/*.py`を呼びます。`docs/domain/scripts/`に使いたいスクリプトが無いプロジェクトでは、同じ引数で次の配布元を実行します。

- 読み取りと再生成: `~/.agents/scripts/domain/`の`read-domain.py`と`rebuild-index.py`
- 整合性検証: `~/.agents/skills/domain-validate/references/validate.py`
- 履歴の集計: `~/.agents/skills/domain-evidence-mine/references/mine-evidence.py`

どちらにも見つからなければ、必要なスクリプト名を伝えます。プロジェクトへ導入する場合はローカルの`/domain-setup`を使います。配布元を更新した場合は`/domain-setup`（installer）を再実行して同梱側を揃えます。
