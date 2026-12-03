# Switchlog

割り込みを含む一日の作業時間を記録し、あとから振り返るための個人用タイムトラッカー。

[操作モック](docs/prototype/board.html)をブラウザーで開くと、ネットワーク接続なしでスマホ・デスクトップの表示を切り替え、割り込みと復帰を試せます。再読み込みでサンプルに戻ります。

モックの原本は `docs/prototype/src/` のTypeScriptです。リポジトリのルートで実行します。

```sh
mise install
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build:prototype
pnpm run check:prototype
```
