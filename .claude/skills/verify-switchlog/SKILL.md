---
name: verify-switchlog
description: SwitchlogのローカルWeb画面をPlaywrightで操作し、計測・履歴編集・配色の不具合を再現したり、変更後の表示と保存結果を証跡付きで確認したりする。
---

# Switchlogの実画面検証

対象はトップレベルのブラウザータブで開いたSwitchlog。実際の配布用画面、アプリのHTTPハンドラー、一時D1を使う。固定ポートと子プロセスの終了手順はLinuxなどのPOSIX環境を前提とする。

## 起動

リポジトリのルートで実行する。初回はNode.js 26、pnpm 12.25.1、依存パッケージを用意する。

```sh
mise install
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
```

Playwright同梱のChromiumを使うのが既定。Google Chromeが導入済みなら、そのシェルで `export SWITCHLOG_BROWSER_CHANNEL=chrome` を指定して使える。フロントエンドやWorkerを変更したら、検証の前にビルドする。

```sh
pnpm run build
.claude/skills/verify-switchlog/run.ts timer
```

`run.ts`は既存のブラウザーテストを1件選び、Playwrightが`node test/local-worker.ts`を起動する。サーバーは新しいD1を作り、Drizzleのjournal順にマイグレーションを適用する。計測と設定は記録0件から始める。履歴編集の前提データはそのシナリオが投入する。Sitesへのサインインに相当する利用者と検証用の時計はローカルサーバーが供給する。

## 健全性確認

自分が起動したサーバーの標準出力に`http://127.0.0.1:4173`が出てから、[health.ts](health.ts)が`GET /api/state`を1回実行する。HTTP 200、本人を識別する応答ヘッダー、成功応答、版0、記録0件がそろうと「健全性確認済み」と表示される。

4173番は固定で、同時に2つのサーバーは起動できない。使用中なら起動に失敗して画面操作の前に終了する。どのプロセスが使っているかはLinuxなら `ss -ltnp 'sport = :4173'` で確認できる。別端末の再現には、同じサーバーに接続する独立したブラウザーコンテキストを使う。

## 操作

[機能一覧](features/README.md)で対象を選び、ルートで次のいずれかを実行する。各回で新しいD1を使う。

| コマンド | 観察する動作 |
| --- | --- |
| `.claude/skills/verify-switchlog/run.ts timer` | 計測開始、割り込み、別端末からの復帰、終了後の区間とタグ別集計 |
| `.claude/skills/verify-switchlog/run.ts history` | 前日の行から編集、空き時間への追加、別の作業日への移動 |
| `.claude/skills/verify-switchlog/run.ts theme` | 設定のラジオボタンと矢印キー、配色の保存と再読み込み |

検証対象に固有の操作がある場合は、該当する機能ファイルの入口からその操作を再現し、操作前後を記録する。[既存の操作ヘルパー](../../../test/browser-helpers.ts)には、画面の準備完了を待つ`open`、クリックして保存応答を待つ`timerClick`、保存後の状態を読む`state`がある。検証対象の書き込みは画面から行う。

既存シナリオに無い操作は、`.tmp/verify-scenarios/`に置いたspecで確かめる。ルートで次のように実行すると、既存シナリオと同じ一時D1、健全性確認、証跡の保存、後片付けで、そのspecの全テストが動く。

```sh
.claude/skills/verify-switchlog/run.ts scenario .tmp/verify-scenarios/名前.spec.ts
```

指定できるのは、実体が`.tmp/verify-scenarios/`の下にある`*.spec.ts`だけ。ヘルパーは`../../test/browser-helpers.ts`から読み込む。画面の操作前後は`test.info().outputPath('名前.png')`に保存する。証跡の保存先は`.tmp/verify-switchlog/scenario-spec名-ランダム文字列/`になる。

別の入口に、Sites上の所有者専用サイト、Edgeにインストールした単独ウィンドウ、[オフライン操作デモ](../../../docs/prototype/board.html)がある。これらの入口に固有の変更には、その入口での確認が必要。デモは再読み込みでサンプルに戻る。

## 証跡

開始時に表示される`.tmp/verify-switchlog/機能名-ランダム文字列/`が今回の保存先。成功は終了コード0と`1 passed`で判定する。シナリオ別のサブディレクトリに画面のPNGと`trace.zip`が残る。トレースは `pnpm exec playwright show-trace` を起動し、今回のZIPを選んで開ける。

トレースの操作、前後の画面、Networkの順に照合する。計測・履歴では画面からの`POST /api/operations`と、保存後に読み直した状態または日別集計を確認する。配色では選択操作、保存値、再読み込み後の表示を確認する。失敗時は、到達した入口、満たせなかった条件、証跡のパスを報告する。

## 後片付け

正常終了・テスト失敗とも、Playwrightがブラウザーを閉じ、起動したサーバーに終了を通知する。途中で止めるときは実行中の端末でCtrl+Cを押す。`run.ts`は終了を待って、今回割り当てた一時ディレクトリをD1ごと破棄する。証跡は別のディレクトリに保存される。終了後に4173番の待ち受けが解放され、開始時に表示された場所にトレースと画面が残っていることを確認する。

機能一覧とアプリの操作経路が一致しているかの点検には`verification-audit`を使う。
