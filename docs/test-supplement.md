# 個人計測の検証

製品の期待値は[Switchlog 確定仕様](specs/time-tracking/確定仕様.md#受け入れ条件)にまとめている。各テストに所有元の[観点表](testing/perspectives/INDEX.md)を指す `@see` と `// Case: TC-NNN` を付ける。同じ番号でも所有元ごとに意味が異なる。

## ローカルでの実行

リポジトリのルートで実行する。Node.jsとpnpmはmiseで準備する。梱包にはインストール済みのSitesプラグインを使う。

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm run check:prototype
pnpm run check:package
TZ=Asia/Tokyo node --test test/domain.test.ts test/log.test.ts
TZ=America/Los_Angeles node --test test/domain.test.ts
pnpm run test:d1
pnpm exec playwright install chromium
pnpm run test:e2e --list
pnpm exec playwright test --workers=1
git diff --check
```

## 時刻・本人・保存先

- ドメインでは開始・終了・現在を整数ミリ秒で固定し、作業日の境界は日本時間05:00とする。端末地域を変えて同じ入力の時系列・内訳・合計を照合する。
- 保存処理には時計と保存先を注入する。控え確認前・控え確認直後・コミット直前の各時点に先着操作を挟み、時刻・版・行数・控えの結果を直接確認する。
- D1とブラウザは空のローカルDBに `drizzle/meta/_journal.json` の `idx` 順で全移行を適用して起動する。テスト専用のWorkerにダミーの本人と時計を渡す。ブラウザは独立した2コンテキストで同じ本人または別人を再現する。再起動の照合は同じ保存領域を再利用する。
- `test/*.spec.ts` をPlaywrightで収集する。画面操作と端末間同期はローカルWorkerを使い、オフラインモックはネットワークを切ってファイルから開く。
- TypeScriptの内部呼び出しは4つの構成をstrictで型検査する。HTTP本文、サーバーの応答、端末の保存値、旧形式を含むD1の値は実行時に検証し、拒否時の表示や保存結果まで確認する。
- モック4本の再生成と比較を一時ディレクトリで実行する。1本を変更すると比較が失敗し、変更したファイルが上書きされないことを確認する。
- 梱包検査では公式ヘルパーのアーカイブを展開し、journal・全SQL・各snapshotを原本と照合する。空のDBと、最初のSQLだけを適用して区間・本人メタ・控えを入れたDBの両方に、同梱の未適用SQLを順に適用する。梱包したWorkerで保存済みの区間・版・控えを読み戻し、除外タグの初期値が空配列であることを確認する。追加SQLを欠く検査用コピーは不合格とする。

## 非公開Sitesでの受領確認

ローカルの成績と実機の結果を分けて記録する。本人が明示承認して非公開配備した後、ダミー区間を作り、再読み込み・本人の別端末での復元・匿名時の拒否を確認する。記録には実施日、確認項目、期待値、観測結果、判定を残す。実在の作業内容・メール・秘密は記録しない。
