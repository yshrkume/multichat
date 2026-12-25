# 計測の道具

Ferdium、Chrome、試作 A〜D を、アプリの内部に手を入れずに同じやり方で測る。
条件は [docs/prototypes.md](../docs/prototypes.md) にある。

```sh
bench/bench run bench/targets/minwk.json                              # 1つのアプリを1回
bench/bench compare bench/targets/minwk.json bench/targets/electron.json --rounds 5
bench/bench compare ... --out evidence/raw/bench/<日時>                # 途中で止まった比較の続きを測る
bench/bench report evidence/raw/bench/<日時> --against ferdium-7.2.3   # 表を出し直し、メモリを1つの対象と比べる
bench/bench memory <PID>                                              # 動いているアプリの footprint だけを読む
bench/bench leakcheck bench/targets/minwk.json                        # 数え漏れを探す
```

`run`、`compare`、`leakcheck`、`selftest` は自分で `machine-lock measure` を取る。
`compare` は対象の順番を回ごとにずらし、10 分に収まる数だけまとめて動かす。
記録は `evidence/raw/bench/<日時>/records.jsonl` に、1つの値か1つの失敗を1行で残る。
同じフォルダを `--out` に渡して同じコマンドを打つと、まだ使える値のない回だけを測る。長い比較は Ctrl-C で止めてよい。起動したアプリを終了してから止まる。
既定の設定では1回に約 200 秒かかり、1つのロックで2回分を測る。

| 指定 | 既定 | 中身 |
|---|---|---|
| `--switches` | 100 | 切替の回数。順番はどのアプリでも同じ |
| `--settle` | 30 | 切替のあと、待機時の計測を始めるまでの秒数 |
| `--idle` | 60 | 待機時 CPU を測る秒数 |
| `--notifications` | 20 | 送るメッセージの数 |
| `--query` | `weight=heavy` | テストサービスの URL に付ける値 |
| `--port` | 47100 | テストサービスの番号 |
| `--rounds` | 5 | `compare` で、対象ごとに測る回数 |
| `--retries` | 2 | `compare` で、外からの邪魔で外した回を測り直す回数の上限 |

## 1回の計測の流れ

1. テストサービスを起動し、画面の取り込みを始めてからアプリを `open -n` で起動する。
2. 5サービスがつながるのを待ち、2巡して読み込みと描画を済ませる。
3. 切替を測る。
4. 取り込みを止めて `--settle` 秒待ち、待機時 CPU、合計 footprint の順に測る。
5. 通知を1通ずつ測り（macOS が配送するか、10 秒たったら次を送る。受け取るページが開いていなければ、待たずに失敗とする）、未読を戻し、アプリを終了する。終了するのは、起動時に PID と開始時刻を確かめたプロセスとその子だけ。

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
- アプリの窓が見えていない（下の節）。アプリが終了した。
- 属するプロセスのうち1つでも footprint か CPU 時間が読めない。
- 通知が受け付けられない、または配送されない。
- 画面がロックか消灯の状態になった。
- 持ち主がキーボードかマウスに触れた。この場合は残りをやめて、すぐにアプリを終了する。同じロックの中で待っている次の対象も起動しない。

`compare` の集計では、アプリのせいではない次の回を丸ごと外し、一巡したあとで `--retries` 回まで測り直す。外した回数と理由は、表の「外した回」に出る。

- 持ち主の入力で止まった回。
- ほかのアプリの窓やダイアログで対象が隠れた回、画面がロックか消灯の状態だった回。対象のアプリが出させたシステムの許可画面もここに入る。何度測っても残るなら、対象の側を疑う。
- 途中で止められた回と、テストサービスが起動しなかった回。
- ほかのプロセスの負荷が高かった回（下の節）。

`compare` は、画面の中央に浮いた窓があるあいだと、1コアの 50% 以上を使うプロセスがあるあいだは、ロックを取らずに待つ。始めたあとに重なった分は、これでは防げない。

### 窓が見えているか

どの項目も、始める前と終わったあとに、画面の窓を全部の層で手前から順に見る。切替と通知は1回ごと、待機は1秒ごとに見る。
次のどちらかなら、その項目（切替ではその1回）を失敗にし、覆っていたアプリの名前と層を記録する。

- 対象の窓より手前に、重なる窓がある。システムのダイアログ、共有ピッカー、対象のアプリ自身のダイアログも数える。
- ほかのアプリの窓が一番手前にある。

起動の前に、窓を置く場所が浮いた窓で覆われていれば、起動せずに全項目を失敗にする。`window` を書かない対象では、1280×800 の窓がどこに開いても必ず通る、画面の中央だけを見る。
Dock と通知センターは、画面全体を覆う透明な窓をいつも出しているので、この2つとメニューバーは数えない。そのため、通知のバナーが重なっても失敗にはならない。
対象の窓とぴったり同じ位置に出る、対象のアプリ自身の窓も見分けられない。サービスごとの窓を重ねて使う方式（試作 D）と区別が付かないため。

### ほかのプロセスの負荷

計測の間、全プロセスの CPU 時間を 10 秒おきに読む。対象以外の1つのプロセスが、どこかの 10 秒間で 1コアの 50% 以上を使ったら、その回を `noisy` とし、全項目を集計から外す。
測り直しても1つの回でも残ったら、その対象の数値は出さず「負荷が高く測れない」と書く。
原因のプロセスの名前と最大の使用率は、表の「外した回」に出る。どの作業から起動されたものかは、`records.jsonl` の `load` の行の `parents` に残る。
途中で止めた比較は、`report --partial` で静かだった回だけを集計できる。
数秒で終わる短いプロセスが続けて動く負荷は、この方法では見つからない。負荷平均を並べて残すので、それで見る。

WindowServer と、この道具自身のプロセスも特別扱いしない。確認用のアプリを 59 回測ったとき、どれも 50% に届かなかったため（[evidence/bench/summary.md](../evidence/bench/summary.md)）。
重い画面を描くアプリで WindowServer が 50% を超えて測れないときは、表に名前が出る。そのときに扱いを決め直す。

## 対象を足す

`targets/` に JSON を1つ置く。

| 項目 | 必須 | 中身 |
|---|---|---|
| `name` | はい | 表に出す名前 |
| `app` | はい | アプリのパス |
| `dataDir` | はい | データフォルダ。`~/multichat-lab` の下だけ |
| `args`、`env` | | 起動引数と環境変数。`{dataDir}` と `{config}` を置き換える。`args` では、`{urls}` だけを書いた引数を全サービスの URL に置き換える。どちらかが `{dataDir}` か `{config}` を含まないと起動しない |
| `config` | | 試作の `config.json` に足す中身。書いてあれば、共通の形式で `{dataDir}/bench-config.json` を作る |
| `services` | | 既定は `s1` から `s5`。ほかの名前にすると、テストサービスを使わない |
| `keys` | | 切替キー。既定は `cmd+1` から。`ctrl+tab` なども書ける |
| `keyDelivery` | | `pid`（既定）はアプリのプロセスへ直接送る。`system` は実際のキー入力と同じ経路で送る。グローバルショートカットで切り替える対象に使う |
| `window` | | 窓の位置と大きさ `[x, y, 幅, 高さ]`。書かなければ動かさない |
| `roots` | | 起動したプロセスの子にならない本体の見つけ方。`argument`（コマンドラインに含まれる文字列）と `path`（パスの正規表現）の組の一覧 |
| `detect` | | `band`（既定）は帯の色、`body` は本文の画素で判定する |
| `body` | | 本文の領域。窓の上、左、右、下から削る幅 |
| `bodySeconds` | | `body` で、切替が終わったとみなすまでの秒数。既定は 1.5 |
| `prepare` | | 起動の前に毎回動かすコマンド。`{dataDir}` と `{urls}` を置き換え、リポジトリの最上位で動く。`{config}` はまだ書かれていないので使えない。失敗したら起動せず、理由を記録する。設定をファイルやデータベースに持つアプリを、毎回同じ状態から始めるために使う |
| `waitLoaded` | | 既定の `true` では、全サービスが1回ずつ開くまで計測を始めない。ページを1つしか開かない `suspended` では `false` にする |
| `startupSeconds` | | 起動を待つ秒数。既定は 60。`body` では、必ずこの秒数だけ待ってから最後の画面と比べる |

窓は、属するプロセスが持つ一番大きい窓を使う。`events.jsonl` は `{dataDir}` の下から読み、あれば切替キーが届いた時刻と、アプリが通知を渡した時刻を記録に足す。値の計算には使わない。

試作の設定は `proto-a`、`proto-b`、`proto-c` と、その `-suspended`、`-throttled`。アプリは次のように作る。
A の bundle identifier は、本物のログインが入る `dev.yshrkume.multichat.proto-a` と分ける。

```sh
scripts/machine-lock build -- experiments/a-webkit/build ~/multichat-lab/bench/proto-a dev.yshrkume.multichat.proto-a.test
scripts/machine-lock build -- node experiments/b-electron/build.mjs
scripts/machine-lock build -- env OUT=$HOME/multichat-lab/bench/proto-c experiments/c-cef/build-app
bench/targets/pin proto-a ~/multichat-lab/bench/proto-a/ProtoA.app --source "<commit>"     # B と C も同じ
bench/bench run bench/targets/proto-a.json --switches 0 --idle 0 --notifications 0         # 初回の起動。値は別に残す
```

設定は、ビルドの出力先ではなく `pin` が作った写し（`~/multichat-lab/bench/pinned/<名前>/`）を指す。ビルドの出力先は、担当が計測の合間に作り直すことがあるため。
`pin.json` に元の commit、時刻、sha256 が残り、計測のたびに写しが変わっていないことを確かめる。違えば止まる。
どの対象でも、アプリ全体の sha256 を記録に残す。`compare` は、途中で版が変わった対象を同じフォルダでは続けない。前の版の回は `bench/bench void <フォルダ> <対象> <理由>` で集計から外す。記録は消えない。
作った直後や写した直後の初回の起動は、macOS の検査が入るので遅い。1回起動してから比べ、初回の値は分けて書く。

Ferdium と Chrome は、そのまま起動すると持ち主の環境に書き込むことがある。[targets/README.md](targets/README.md) の設定と手順で起動し、公式の写しをこの道具で直接起動しない。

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

`bench/selftest` は、答えの分かっている場面で道具を試す。WKWebView の `targets/minwk` と、公式の Electron を使う `targets/electron` で動く。

| 部分 | 中身 |
|---|---|
| `faults` | 大きさの分かっている負荷と遅れを入れ、数値がその分だけ動くことを確かめる |
| `broken` | キーが効かない、途中で終わる、隠れたページが止まる、帯がない、の4つで、失敗の数え方と本文での判定を確かめる |
| `disturbed` | `targets/disturb` が計測の邪魔をする。窓にダイアログを重ねる、別のアプリを手前に出す、1コアを使い続ける、マウスの入力を1つ送る、の4つで、数値が出ないことを確かめる |

```sh
bench/targets/build minwk
bench/targets/build electron    # 先に公式の zip と SHASUMS256.txt を ~/multichat-lab/bench/dl に置く
bench/selftest                  # 3つの部分を、別々に measure のロックを取って動かす
bench/selftest disturbed        # 1つだけ
bench/selftest faults --check <フォルダ>    # 前の記録を判定し直す
```

画面を使わない部分の検査は `scripts/check` に入っている。

## 限界

- 画面は 60Hz なので、切替と起動の分解能は 16.7ms。キーを送る時刻は 1フレームの幅でばらつかせ、回数を重ねて平均する。
- 終わりの時刻は ScreenCaptureKit の `displayTime` で、そのフレームが画面に出る予定の時刻。モニターが実際に光る時刻は測っていない。
- WindowServer など、OS の共有プロセスの中でアプリのために増えた分は、合計 footprint にも CPU にも入らない。
- 待機中に終了したプロセスの CPU 時間は、終了前の最後の1秒以内の分を落とす。
- 本文の画素で判定する方法は、最後の画面と 9 割一致した最初のフレームを答えにする。動画や大きく動き続ける画面では正しくない。
- `suspended` の切替は、対象によって意味が違う。試作は裏に回したページをすぐ破棄するので、読み直しの時間になる。Ferdium は 10 秒以上たってから破棄するので、短い間隔で切り替える計測では、ほとんどが読み込み済みのページへの切替になる。
- 起動に失敗したとき、`{dataDir}` か `{config}` を環境変数だけで渡す対象は、どの写しがこの道具の起動したものかを確かめられない。その写しは終了させずに残す。
- 通知は macOS のログから読む。ログに表示される時刻はシステムの時計から 10ms 以上ずれるので、ずれない `machTimestamp` から計算する。同じ bundle identifier のアプリがほかにも動いていて、通知の要求に URL を入れない場合は区別できない。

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
