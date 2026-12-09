# Switchlog の開発ガイド

## 作業開始前チェック（MANDATORY）

次のいずれかの作業に**着手する前に必ず**実施する。手順を飛ばさない。

- issue / PR のレビュー・調査
- 実装・設計
- DB・テーブル・業務ロジックに関わる調査

**手順**:

1. 対象（issue / PR / コード / テーブルなど）から trigger（`concept:` / `table:` / `module:` / `endpoint:` / `file:`）を抽出する
2. `docs/domain/scripts/read-domain.py` を実行し、関連ドメイン知識の参照を取得する（運用手順は [`docs/domain/README.md`](./docs/domain/README.md)）
3. `warnings` に `no-direct-match` があるときは「該当知識なし」と即断せず、`next_actions` に従って trigger / paths を補正し、**最大1回だけ**再実行する。再実行後も直接一致 0 件のときに初めて「関連ドメイン知識なし」と判断し、試した trigger / paths と再試行済みである旨を明示する。`status-filtered-match` は知識未登録として扱わず、`--status` を自動拡張しない
4. 出力の**本体（`context_refs`）は全件、ファイルを開いて読む**。スクリプト実行だけで「読み出した」としない
5. 本体に読まない件があるときは、README の「受け取った本体の意味 triage」に従い、**件ごとに**理由を一文で明示してから進める（タイトルだけの足切り・「核心は押さえた」での打ち切りをしない）
6. そもそもドメイン読み出し自体を行わないと判断した場合も、その理由を一文で明示してから進める

**除外**（読み出し不要）: 純粋なフォーマット修正・config 変更・ドキュメント整形のみの作業

## Domain Knowledge

**重要**: ドメイン知識（ADR / RULE / glossary / postmortem / spec）を読み出す・追加する・更新するときは、必ず [`docs/domain/README.md`](./docs/domain/README.md) の運用手順に従うこと。

- 作業前に trigger（`concept:` / `table:` / `module:` / `endpoint:` / `file:`）を抽出し、`docs/domain/scripts/read-domain.py` で関連ドメイン知識を読み出す
- `index.json` / `evidence-ledger.jsonl` / `evidence/observations/*.json` は自動生成ファイルのため手で編集しない
- ドキュメントを追加・更新したら `rebuild-index.py` で index 再生成、`validate.py` で検証する

## 計測・履歴・集計を変更するとき

- 画面でのプレビューと Worker での保存には、`time-tracking/domain/` の同じ規則を使う。計測を確定する時刻はサーバー側で決める。[設計判断](docs/domain/adr/ADR-20261203-162124-8f09-api-boundary.md)
- 作業日は端末のタイムゾーンにかかわらず日本時間の朝5時に始まる。日をまたぐ区間は元の開始・終了を保ち、表示と集計のときに日ごとの時間を求める。[作業日と集計の仕様](docs/specs/time-tracking/確定仕様.md#作業日と集計)
- 複数端末から操作しても、同じ利用者が計測できるのは一度に1区間。同時更新や再送を扱うときは、本人・操作 ID・元の版を照合し、区間と操作結果を一緒に確定する。[本人と端末間同期の仕様](docs/specs/time-tracking/確定仕様.md#本人と端末間同期)

## 変更を確認する

初回の環境構築は [README](README.md#ローカルでアプリを起動する) を参照する。以下のコマンドはリポジトリのルートで実行する。

| 変更した箇所 | 確認方法 |
| --- | --- |
| TypeScript | `pnpm run typecheck` で Worker・ブラウザー・操作デモ・Node.js の型を検査する。 |
| 計測・集計 | `TZ=Asia/Tokyo node --test test/domain.test.ts test/log.test.ts`。日付に関わる変更は `TZ=America/Los_Angeles node --test test/domain.test.ts` でも確認する。 |
| D1 への保存・マイグレーション | `pnpm run build` の後に `pnpm run test:d1`。ローカル D1 には journal 順に移行を適用する。 |
| 画面・端末間同期 | `pnpm run build` の後に `pnpm exec playwright test --workers=1`。ブラウザーの実行ファイルが無いというエラーで失敗したときだけ `pnpm exec playwright install chromium` を実行する。ブラウザーはユーザーごとのキャッシュに残るので、セッションごとに入れ直す必要はない。Playwright の版を上げたときやキャッシュが消えたときに再び必要になる。テストがサーバーを起動するので、手動で起動したローカルサーバーは先に終了する。 |
| オフラインの操作デモ | `docs/prototype/src/` の TypeScript を編集し、`pnpm run build:prototype` で同梱の JavaScript を再生成する。`pnpm run check:prototype` で生成結果を照合する。 |

テストを追加するときは、対応する観点表を `@see`、ケース番号を `// Case: TC-NNN` で示す。番号は観点表ごとに割り振る。[テストの実行手順](docs/test-supplement.md)・[テスト観点表](docs/testing/perspectives/INDEX.md)

## 配備に関わる変更

本番の API は Sites の認証入口を通す。テスト用の本人と時計を設定できるローカルサーバーは開発専用。公開リポジトリには設定例の `.openai/hosting.example.json` を置き、配備先のプロジェクト ID は非公開の配備用リポジトリで管理する。梱包の確認には Sites プラグインが必要になる。[非公開 Sites の配備と運用](docs/sites-operations.md)
