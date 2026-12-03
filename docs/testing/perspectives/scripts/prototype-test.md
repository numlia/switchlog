# テスト観点表 — オフラインモックの生成と操作

> Source: `scripts/prototype.ts`

> Generated: 2026-12-03

> Language: TypeScript

> Test Framework: node:test / Playwright

仕様は[実行環境と配布](../../../specs/time-tracking/確定仕様.md#実行環境と配布)を参照。

## S1: モックの配布物

> Origin: 実行環境と配布
>
> Added: 2026-12-03
>
> Status: active
>
> Supersedes: -

**Signature**: 生成・比較とfile URLからの起動

**Target Path**: `scripts/prototype.ts`

**Test File**: `test/prototype.test.ts`、`test/prototype.spec.ts`

| Case ID | Input / Precondition | Perspective (Normal / Validation / Exception / External / Boundary / Type) | Expected Result | Notes |
|---|---|---|---|---|
| TC-003 | 一時ディレクトリでTypeScriptの原本4本からJSを生成する。 | Normal - 再現性 | 全4本が配布中の同名ファイルとバイト単位で一致し、比較コマンドに合格する。 | `check:prototype` |
| TC-004 | 生成した1本だけを書き換えて比較する。 | Validation - 差分の検出 | 変更したファイル名を示して失敗し、変更内容を保持する。 | `check:prototype` |
| TC-005 | ネットワークを切ってボードをファイルから開き、スマホ・デスクトップを切り替え、拡大画面で割り込みと復帰を操作する。 | Normal - オフライン操作 | 子画面の幅が切り替わり、割り込み中の表示から元の作業へ戻る。HTTP通信を必要としない。 | `test:e2e` |
