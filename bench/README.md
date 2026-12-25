# 計測の道具

Ferdium、Chrome、試作 A〜D を、アプリの内部に手を入れずに同じやり方で測る。
共通の条件は [docs/prototypes.md](../docs/prototypes.md) にある。

## テストサービス

`bench/serve` は、ログインの要らない模擬チャットを5つ配る。Python の標準ライブラリだけで動く。

```sh
bench/serve --weight heavy --log ~/multichat-lab/serve.jsonl
```

`http://s1.localhost:47100/` から `s5` を開く。待ち受けるのは loopback だけ。
同時に2つ動かすときは、片方に `--port` で別の番号を渡す。

URL に付けた値は、起動時の指定より優先する。

| 指定 | 値 | 中身 |
|---|---|---|
| `--weight`、`?weight=` | `light` | 50 件の一覧だけ。タイマーなし |
| | `heavy` | 4000 件（DOM 要素は約 36,000）、約 50MB 分の JS オブジェクト、1秒ごとに画面を書き換えるタイマー、30 秒ごとの通信 |
| `?rows=`、`?heap_mb=` | 整数 | 件数とオブジェクトの量だけを変える |
| `--notify`、`?notify=` | `page` | ページで `new Notification()` を呼ぶ |
| | `sw` | ページから `ServiceWorkerRegistration.showNotification()` を呼ぶ |
| | `worker` | Service Worker の中で `showNotification()` を呼ぶ |

操作は `POST` で行う。`service` は `s1` から `s5`、または `all`。

| 操作 | 引数 | 働き |
|---|---|---|
| `/api/send` | `count`、`gap_ms`、`text` | メッセージを送る。返る `t` が送信時刻で、`clients` が届け先 |
| `/api/disconnect` | `block_ms` | 接続を切り、`block_ms` の間は WebSocket とページの要求に応答しない |
| `/api/delay` | `http_ms`、`ws_ms` | ページの応答と、メッセージの配達を遅らせる。0 で戻す |
| `/api/reset` | | 未読を 0 に戻す |

```sh
curl -X POST 'http://127.0.0.1:47100/api/send?service=s1&count=3'
curl http://127.0.0.1:47100/api/state
```

動きの決まりは次のとおり。

- 上端 24px の帯の色は `benchlib/services.py` にある。
- 通知の題は `S1 #12`、`tag` は受信した番号 `12`。
- 切断の間に届いたメッセージは、つなぎ直したときにまとめて届き、それぞれ通知を出す。ページを開き直したときは未読数だけを引き継ぎ、通知は出さない。
- ログは1行1件の JSON。`t` はサーバーの時刻、`page_t` はページの時刻で、どちらも Unix 時刻のミリ秒。

| `event` | いつ書くか |
|---|---|
| `sent` | メッセージを送ったとき。`sent` が送信時刻 |
| `loaded` | ページが描画を終えたとき。DOM の数、件数、UA を付ける |
| `permission` | 通知の許可の状態。`missing` は `Notification` がないこと |
| `received` | ページがメッセージを受けたとき |
| `notification_created` | 通知を作る呼び出しが成功したとき |
| `notification_shown`、`notification_failed` | ブラウザが表示または失敗を知らせたとき。`sw` では表示を知る手段がないので出ない |
| `visibility`、`freeze`、`resume` | 表示状態が変わったとき |
| `connected`、`disconnected` | WebSocket がつながった、切れたとき |
