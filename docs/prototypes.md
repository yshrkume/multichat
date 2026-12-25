# 計測と試作の共通条件

Ferdium、Chrome、試作 A〜D を同じ条件で比べるための取り決め。条件を変えるときは、このファイルを PR で変えてから全方式を測り直す。

## 場所と名前

| もの | 場所 |
|---|---|
| 計測の道具とテストサービス | `bench/` |
| 試作 | `experiments/a-webkit`、`b-electron`、`c-cef`、`d-chrome` |
| 判断の記録 | `docs/decisions/<作業名>.tsv`。スレッドごとに1ファイル |
| 確かめた計測結果 | `evidence/<作業名>/` |
| 生のログ、画面、録画 | `evidence/raw/`（git 対象外） |
| ダウンロードした計測用アプリとデータフォルダ | `~/multichat-lab/<名前>/`（リポジトリの外） |

試作の bundle identifier は `dev.yshrkume.multichat.proto-a` から `proto-d`。データは起動時に渡す `dataDir` の下だけに置く。

## 重い作業と計測を重ねない

- ビルドとテストは `scripts/machine-lock build -- <コマンド>`、計測は `scripts/machine-lock measure -- <コマンド>` で動かす。`scripts/check` は自分でロックを取る。
- `measure` は、ビルドが終わり、持ち主の入力が 120 秒途切れるまで待つ。画面を動かす確認も `measure` で行う。
- 1回の `measure` は 10 分以内に区切る。長い計測は分けて、方式を交互に測る。
- 計測の途中で T3 の返答を終えない。T3 は、スレッドが待機に入って約2分たつと、そこから起動したプロセスを `open` で開いたアプリまで SIGKILL で止める（2026-12-25 に確認）。長い計測は `t3_background_wait` に登録して待つ。
- 計測が終わったら、自分が起動したアプリを終了する。持ち主の Ferdium、Chrome、Discord は動いたままでよい。止めない。

## 試作アプリの起動方法

`open -n <App>.app --args --config <config.json の絶対パス>` で起動する。

```json
{
  "dataDir": "/Users/yshrkume/multichat-lab/a/data",
  "log": "/Users/yshrkume/multichat-lab/a/events.jsonl",
  "policy": "active",
  "services": [{ "id": "s1", "name": "S1", "url": "http://s1.localhost:47100/" }]
}
```

- `services` の順に Cmd+1 から Cmd+9 で切り替える。1つの窓に、選んだサービスだけを出す。本文の大きさは 1280×800。
- `policy` は裏のサービスの扱い。`active` は常駐、`throttled` は抑制、`suspended` は休止（ページを破棄し、選んだときに読み直す）。
- サービスごとに保存領域とプロセスを分ける。
- UA 文字列は変えない。変えないと動かない場合は、その事実を記録する。

`log` には1行1件の JSON を追記する。`t` は Unix 時刻のミリ秒（小数可）。

| `event` | 追加の項目 | いつ書くか |
|---|---|---|
| `launched` | `pid` | 起動した直後 |
| `loaded` | `service` | 読み込みが終わったとき |
| `switch` | `service` | 切替の入力を受けたとき |
| `notification` | `service`, `tag` | ページの通知を受け、macOS に渡せたとき |
| `unread` | `service`, `count` | 未読数が変わったとき |
| `gone` | `service`, `reason` | 描画プロセスが落ちたとき |
| `recovered` | `service` | 自動で読み直し、`loaded` になったとき |

## テストサービス

`s1.localhost` から `s5.localhost` の5つを、ポート 47100 で配る。ログインなしで方式を比べるための模擬チャットで、実サービスの代わりにはならない。

- 起動すると WebSocket をつなぎ、受信するたびに一覧へ足し、`document.title` を `(n) S1` にし、`Notification` を出す。通知の `tag` は受信した番号。
- 上端 24px の帯をサービスごとに違う単色で塗る。切替の計測は、画面の取り込みでこの色が変わった時刻を使う。
- 受信、通知の作成、表示状態の変化を、ページの時刻とともにサーバーへ返して記録する。
- 送信、切断、応答の遅延、未読のリセットを HTTP で操作できる。

## 測るもの

| 項目 | 定義 |
|---|---|
| 合計メモリ | アプリに属する全プロセスの physical footprint の合計。WebKit の子は launchd の子になるので、親子関係と responsible pid の両方で拾う。アプリの起動前後のプロセスの差と突き合わせ、数え漏れがないと示す |
| 切替 | キー入力を送った時刻から、選んだサービスの内容が画面に最初に出た時刻まで。5サービスを一巡して読み込み済みにしたあと、100 回以上で p50 と p95 を出す |
| 起動 | `open` から、最初のサービスの内容が画面に出るまで |
| 待機時 CPU | 全プロセスの CPU 時間の増加を 60 秒以上で割る。1コアを 100% とする |
| 通知遅延 | サーバーが送った時刻から、macOS に通知を渡した時刻まで |

- 各方式を交互に5回以上測り、中央値と範囲を書く。失敗の回数、版、負荷、ほかに動いていたものも残す。
- RSS の合計は使わない。
- 正式な比較は、いまの macOS 27.0.1 で測る。持ち主が 2026-12-25 に、更新より完成を先にすると決めた。更新したあとの数値とは混ぜない。
- 計測できなかった項目は「未検証」と書く。
