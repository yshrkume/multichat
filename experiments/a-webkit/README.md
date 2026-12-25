# 試作 A: Swift + WKWebView

使い捨ての試作。結論と証拠は [evidence/proto-a/findings.md](../../evidence/proto-a/findings.md)、判断の記録は [docs/decisions/proto-a.tsv](../../docs/decisions/proto-a.tsv)。
アプリ本体は公開 API だけで動く。

```sh
scripts/machine-lock build -- experiments/a-webkit/build        # ~/multichat-lab/a/ProtoA.app
open -n ~/multichat-lab/a/ProtoA.app --args --config <config.json の絶対パス>
```

起動方法とログの形は [docs/prototypes.md](../../docs/prototypes.md) のとおり。

`build` が作るアプリの bundle identifier は `dev.yshrkume.multichat.proto-a.test`。WebKit は保存領域を bundle identifier ごとに分けるので、
持ち主の Gmail のログインが入っている `dev.yshrkume.multichat.proto-a` を、確認用のアプリに使わない。

## Gmail のログインを試す版

```sh
scripts/machine-lock build -- experiments/a-webkit/gmail-setup   # ~/multichat-lab/a/gmail/ を作る
~/multichat-lab/a/gmail/open                                     # 起動。動いていれば前面に出す
~/multichat-lab/a/gmail/open --status                            # PID、エンジンの版、UA
~/multichat-lab/a/gmail/open --quit
```

設定の `"real": true` で、ログに書けるものを、イベント名、サービス名、件数だけに絞る。作り直してもログインは残る。

## `policy` の中身

| 値 | 裏のページの扱い |
|---|---|
| `active` | 画面の左下に置いた 4×4 pt の、常に見える窓へ移す。選択中のページも、本体の窓が見えなくなったら移す。WebKit からは見えているページになり、タイマーも描画も落ちない |
| `throttled` | 画面から外し、`inactiveSchedulingPolicy = .throttle` にする。通信は続くが、背景優先度まで落ちる |
| `suspended` | ページを破棄し、選んだときに読み直す |

## 外部リンク

サービスのホストと `internalHosts` 以外へのリンクは、既定のブラウザに渡す。本体のページがスクリプトや転送で移る場合と、
本体が自分のホストを離れている間は、サインインの途中とみなしてアプリの中で開く。

## 決まりから外れる点

- ログイン情報は `dataDir` に入らない。`WKWebsiteDataStore(forIdentifier:)` の置き場所は `~/Library/WebKit/<bundle id>/WebsiteDataStore/` に固定で、`dataDir/stores.json` には識別子だけを置く。
- `gone` の `reason` は常に `unknown`。公開 API は理由を渡さない。

## 検証だけに使う設定と道具

| もの | 働き |
|---|---|
| `"control": true` | `dataDir/control.sock` で `ctl` の命令を受ける |
| `"external": "log"` | 外部リンクをブラウザで開かず、記録だけする |
| `"quiet": true` | 通知をバナーなしで通知センターへ送る |
| `services[].hide`、`inactive`、`bridge` | ページごとに隠し方、方針、通知の橋渡しを変える |
| `ctl`、`drive.swift` | 状態の読み取り、ページ内のスクリプト、クリック、キー入力 |
| `picker.swift` | 画面共有の選択画面を操作して閉じる。`getDisplayMedia` を試したら、アプリを終える前に必ず `picker close` を通す。すべてのディスプレイを探し、閉じたと確かめられなければ失敗を返す |
| `testpage/`、`matrix.py` | `bench/` にない機能の確認ページと、裏での遅れの集計 |

## 作り込んでいないところ

- 読み込むたびに落ちるページでは、読み直しを繰り返す。本番では回数の制限が要る。
- 橋渡しした `Notification` は `click` だけをページに返す。`show` と `close` は返さない。
- マイクとカメラの要求には、WebKit の標準の確認画面を出すだけにしている。
