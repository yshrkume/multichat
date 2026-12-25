# 計測の道具

Ferdium、Chrome、試作 A〜D を、アプリの内部に手を入れずに同じやり方で測る。
条件は [docs/prototypes.md](../docs/prototypes.md) にある。

```sh
bench/bench run bench/targets/minwk.json                              # 1つのアプリを1回
bench/bench compare bench/targets/minwk.json bench/targets/electron.json --rounds 5
bench/bench report evidence/raw/bench/<日時>                           # 表を出し直す
bench/bench memory <PID>                                              # 動いているアプリの footprint だけを読む
bench/bench leakcheck bench/targets/minwk.json                        # 数え漏れを探す
```

`run`、`compare`、`leakcheck` は自分で `machine-lock measure` を取る。
`compare` は対象の順番を回ごとにずらし、10 分に収まる数だけまとめて動かす。
記録は `evidence/raw/bench/<日時>/records.jsonl` に、1つの値か1つの失敗を1行で残る。

| 指定 | 既定 | 中身 |
|---|---|---|
| `--switches` | 100 | 切替の回数。順番はどのアプリでも同じ |
| `--settle` | 30 | 切替のあと、待機時の計測を始めるまでの秒数 |
| `--idle` | 60 | 待機時 CPU を測る秒数 |
| `--notifications` | 20 | 1秒おきに送るメッセージの数 |
| `--query` | `weight=heavy` | テストサービスの URL に付ける値 |
| `--port` | 47100 | テストサービスの番号 |

## 1回の計測の流れ

1. テストサービスを起動し、画面の取り込みを始めてからアプリを `open -n` で起動する。
2. 5サービスがつながるのを待ち、2巡して読み込みと描画を済ませる。
3. 切替を測る。
4. 取り込みを止めて `--settle` 秒待ち、待機時 CPU、合計 footprint の順に測る。
5. 通知を測り、未読を戻し、アプリを終了する。終了するのは、起動時に PID と開始時刻を確かめたプロセスとその子だけ。

| 項目 | 始まり | 終わり |
|---|---|---|
| 起動 | `open` を呼ぶ直前 | 最初のサービスの帯が出たフレームの表示時刻 |
| 切替 | キー入力を送る直前 | 選んだサービスの帯が出たフレームの表示時刻 |
| 通知遅延 | テストサービスの送信時刻 | macOS の `usernoted` が通知を受け付けた時刻 |
| 待機時 CPU | | 属する全プロセスの CPU 時間の増加を秒数で割った値。1コアが 100% |
| 合計 footprint | | 属する全プロセスの physical footprint の和 |

## 失敗の扱い

測れなかった項目は、値の代わりに理由を記録し、表では「失敗 1/5」のように数える。
パーセンタイルでは、失敗をどの成功よりも遅いものとして扱う。そのため失敗が 5% を超えると p95 は「値なし」になる。

次のときは失敗にする。

- 別のサービスの帯が出た。帯が出ない。出たあとに消えた。
- アプリの窓が一番手前に来ない。アプリが終了した。
- 属するプロセスのうち1つでも footprint か CPU 時間が読めない。
- 通知が受け付けられない、または配送されない。
- 画面がロックか消灯の状態になった。
- 持ち主がキーボードかマウスに触れた。この場合は残りをやめて、すぐにアプリを終了する。

## 対象を足す

`targets/` に JSON を1つ置く。

| 項目 | 必須 | 中身 |
|---|---|---|
| `name` | はい | 表に出す名前 |
| `app` | はい | アプリのパス |
| `dataDir` | はい | データフォルダ。`~/multichat-lab` の下だけ |
| `args`、`env` | | 起動引数と環境変数。`{dataDir}`、`{config}`、`{urls}` を置き換える。どちらかが `{dataDir}` か `{config}` を含まないと起動しない |
| `config` | | 試作の `config.json` に足す中身。書いてあれば、共通の形式で `{dataDir}/bench-config.json` を作る |
| `services` | | 既定は `s1` から `s5`。ほかの名前にすると、テストサービスを使わない |
| `keys` | | 切替キー。既定は `cmd+1` から。`ctrl+tab` なども書ける |
| `keyDelivery` | | `pid`（既定）はアプリのプロセスへ直接送る。`system` は実際のキー入力と同じ経路で送る。グローバルショートカットで切り替える対象に使う |
| `window` | | 窓の位置と大きさ `[x, y, 幅, 高さ]`。書かなければ動かさない |
| `roots` | | 起動したプロセスの子にならない本体の見つけ方。`argument`（コマンドラインに含まれる文字列）と `path`（パスの正規表現）の組の一覧 |
| `detect` | | `band`（既定）は帯の色、`body` は本文の画素で判定する |
| `body` | | 本文の領域。窓の上、左、右、下から削る幅 |
| `bodySeconds` | | `body` で、切替が終わったとみなすまでの秒数。既定は 1.5 |
| `waitLoaded` | | 既定の `true` では、全サービスが1回ずつ開くまで計測を始めない。ページを1つしか開かない `suspended` では `false` にする |
| `startupSeconds` | | 起動を待つ秒数。既定は 60。`body` では、必ずこの秒数だけ待ってから最後の画面と比べる |

窓は、属するプロセスが持つ一番大きい窓を使う。`events.jsonl` は `{dataDir}` の下から読み、あれば切替キーが届いた時刻と、アプリが通知を渡した時刻を記録に足す。値の計算には使わない。

Ferdium と Chrome は、そのまま起動すると持ち主の環境に書き込むことがある。設定と起動の条件は `targets/README.md` にまとめる（作成中）。それがない間は、公式の写しをこの道具で起動しない。

## 属するプロセスの決め方と、数え漏れの調べ方

本体を起点に、親子関係と `responsibility_get_pid_responsible_for_pid` の和集合を、増えなくなるまで広げる（`benchlib/membership.py`）。
WebKit の WebContent、Networking、GPU は launchd の子になるので、親子関係だけでは1つも見つからない。

`leakcheck` は、時間の前後関係という別の手がかりで、この決め方を確かめる。

1. アプリを起動せずに同じ秒数だけ待ち、その間に現れたプロセスを「もともと現れるもの」とする。
2. アプリを起動し、全サービスを開き、通知を1通ずつ出す。その間に現れたプロセスを全部記録する。
3. アプリを終了し、10 秒後に残っているプロセスを見る。

起動のあとに現れて終了のあとに消えたのに、数えておらず、もともと現れるものでもないプロセスを `suspects` に出す。
ほかの作業が動いている Mac では無関係なものも入るので、名前と、かっこの中の責任を持つアプリの名前で判断する。本物の数え漏れなら、毎回現れる。
`--beside` に別の対象を渡すと、それを同時に動かしたまま調べ、互いの子を取り込まないことを見る。

`run` の `footprint_tool` は、同じプロセスを `/usr/bin/footprint` で読んだ値。`sum_mib` は1つずつの和、`together_mib` は共有メモリを1回だけ数えた値。

## 道具そのものを確かめる

`bench/selftest` は、対象の小さなアプリに大きさの分かっている負荷や遅れを入れ、数値がその分だけ動くことを確かめる。
WKWebView の `targets/minwk` と、公式の Electron を使う `targets/electron` で動く。

```sh
bench/targets/build minwk
bench/targets/build electron    # 先に公式の zip と SHASUMS256.txt を ~/multichat-lab/bench/dl に置く
bench/selftest
```

画面を使わない部分の検査は `scripts/check` に入っている。

## 限界

- 画面は 60Hz なので、切替と起動の分解能は 16.7ms。キーを送る時刻は 1フレームの幅でばらつかせ、回数を重ねて平均する。
- 終わりの時刻は ScreenCaptureKit の `displayTime` で、そのフレームが画面に出る予定の時刻。モニターが実際に光る時刻は測っていない。
- WindowServer など、OS の共有プロセスの中でアプリのために増えた分は、合計 footprint にも CPU にも入らない。
- 待機中に終了したプロセスの CPU 時間は、終了前の最後の1秒以内の分を落とす。
- 本文の画素で判定する方法は、最後の画面と 9 割一致した最初のフレームを答えにする。動画や大きく動き続ける画面では正しくない。
- 通知は macOS のログから読む。同じ bundle identifier のアプリがほかにも動いていて、通知の要求に URL を入れない場合は区別できない。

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
