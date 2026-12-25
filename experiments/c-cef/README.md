# 試作 C: Swift + CEF

使い捨ての試作。合否は [evidence/proto-c/README.md](../../evidence/proto-c/README.md)、判断の経緯は [docs/decisions/proto-c.tsv](../../docs/decisions/proto-c.tsv)。

## 作る

```sh
scripts/machine-lock build -- experiments/c-cef/build-app
```

公式の CEF（156.0.35、macosarm64 minimal）を `~/multichat-lab/c/cef/` に取り、SHA-1 を確かめてから、`~/multichat-lab/c/build/MultichatC.app` を作って署名する。CEF 本体はコミットしない。

| 変数 | 使いみち |
|---|---|
| `CEF_FILE`、`CEF_SHA1` | 別の版で作る。値は index.json から写す。`try-versions` が使う |
| `OUT`、`BUNDLE_ID` | 出力先と bundle identifier を変える |
| `SIGN_IDENTITY=-` | 証明書なしの署名にする |

## 動かす

起動方法と `log` の形式は [docs/prototypes.md](../../docs/prototypes.md) と同じ。config には試作だけの項目を足せる。

| 項目 | 値 |
|---|---|
| `hide` | 裏のサービスの隠し方。`hidden`（既定）、`stacked`、`detached` |
| `style` | `alloy`（既定）、`chrome`（1サービス1窓） |
| `switches` | Chromium の起動スイッチ。`["名前=値"]` |
| `debugPort` | CDP のポート |
| `keychain` | 本物のキーチェーンに作る項目の名前。既定は mock |
| `realAccount` | `true` で本物のアカウント用。デバッグの口とスイッチを禁じ、そのサービスの通知だけを許可し、URL や題名を記録しない |
| `title` | 窓の題名 |
| `openExternal` | `true` で外部リンクを既定のブラウザで開く。http、https、mailto だけ。既定は記録だけ |

## 確かめる

`verify/` の番号順のスクリプト。画面を動かすので `measure` で実行し、結果は `evidence/raw/proto-c/` に置く。テストサービスは `bench/serve` を `~/multichat-lab/c/benchsrc/` に置いたものを使う。

```sh
scripts/machine-lock measure -- node experiments/c-cef/verify/4-crash.mjs
```

マイク、カメラ、画面共有を本物で確かめると、macOS の許可画面が残る。終わったら `~/multichat-lab/c/build/ui dialogs` で何も出ないことを確かめる。

サイトからの許可の求めは、この Mac の模擬サービス（`localhost`）にだけ応じる。

## 構成

- `app/main.swift` 窓、切替、`policy`、記録。
- `app/Bridge.mm` CEF の C++ を Swift から呼ぶ層と、通知の橋渡し。
- `app/helper.cc` GPU、描画などの子プロセス。全部これ1つから作る。
- `gmail/` 本物のアカウントで Gmail を試すための起動スクリプトと、その組み立て。`install` は動いているアプリを終了させてから入れ替える。
