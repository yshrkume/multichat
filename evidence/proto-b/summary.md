# 試作 B（Electron と WebContentsView）の結果

2026-12-25 に、macOS 27 の Apple Silicon 機で確かめた。使ったのは Electron 45.8.2（Chromium 156.0.8078.159、Node 24.24.0）。同じ日の npm の latest と GitHub の最新安定版がこの版だった。asar、fuse、hardened runtime、Developer ID 署名まで済ませた .app で動かした。公証はしていない。

ここに書く時間とメモリの数字は、動く向きを知るための参考値。正式な比較は `bench/` で別に測る。12:20 より前に取った `background` と `background-active` の間は、この試作と関係のないプロセスが CPU を1コア使っていた。メモリと復旧の数字は、それが終わったあとに取った。

証拠の生ログと画面は、この Mac の `~/multichat-lab/b/runs/<名前>/` にある。リポジトリには入れていない。表の「証拠」はその名前を指す。

## 結論

| # | 項目 | 判定 | 要点 | 証拠 |
|---|---|---|---|---|
| 1 | 保存領域とプロセスの分離、再起動後の残存 | できる | 同じ origin を2つの領域で開いても混ざらない | `isolate` |
| 2a | 裏のページの `Notification` と未読 | できる | macOS のバナーと Dock のバッジまで出た | `manual`、`notify-allowed` |
| 2b | Service Worker の `showNotification` | 橋渡しすればできる | 素の Electron は黙って捨てる。試作は本体が代わりに出す | `notify-allowed` |
| 2c | Web Push（FCM） | できない | 購読が `push service not available` で失敗する | `notify` |
| 3 | 裏のタイマーと描画の制御 | できる | 3つの `policy` に対応した。WebSocket はどの条件でも届いた | `background*`、`longhide-*` |
| 4 | プロセスが落ちたあとの自動復旧 | できる | 落ちたサービスだけを 0.1 秒以内に読み直した | `crash-2` |
| 5a | 画面共有、ファイル、日本語入力、窓、外部リンク | できる | 画面共有は画面収録の許可なしで動いた | `manual`、`media` |
| 5b | マイクとカメラ | 実機は未検証 | Chromium の偽の装置では通話の映像と音声が流れた | `media` |
| 6 | 5つの実サービスのログイン画面 | 表示はできる | Google だけ、既定の UA では古い形の画面になる。Gmail は持ち主がログインできた。ほかの4つのログインは未検証 | `sites*` |
| 7 | メモリを減らす設定 | 候補は2つ | 効いたのは `suspended` と `disable-gpu`。どちらも代償がある | `memory-*` |
| 8a | キーチェーン項目を分ける | できる | アプリ名の付いた専用の項目ができ、許可画面は出ない | `isolate`、`isolate-plain` |
| 8b | エンジンを上げたあとのログインの維持 | できる | 45.8.2 と 46 beta のあいだを上げても戻しても、テストページの Cookie、localStorage、IndexedDB が残った | `upgrade` |

## 1. 分離

`s1`、`s2`、`s1` と同じ URL を別の `persist:` で開いた `s1b` の3つを比べた。

- Cookie、localStorage、IndexedDB に書いた印は、どれも自分の領域のものだけが読めた。アプリを終了して起動し直しても残っていた。
- 描画プロセスは3つとも別で、すべてサンドボックスの中で動いた。
- 保存領域が違うと描画プロセスは共有されない。安全だが、サービスの数だけメモリが要る。

## 2. 通知と未読

| 出し方 | 素の Electron | 試作 |
|---|---|---|
| ページの `new Notification` | 届く | そのまま使い、`show` と `click` を本体へ知らせる |
| ページからの `registration.showNotification` | 捨てられる | 本体の `Notification` で出す |
| Service Worker の `showNotification` | 捨てられる | 本体の `Notification` で出す。Worker が止まって起き直したあとも1回ずつ届いた |
| Web Push | 購読できない | 手段なし。閉じたページや破棄したページには届かない |

- 捨てられる理由はソースで確かめた。`PlatformNotificationService::DisplayPersistentNotification` の中身が空で、`GetPushMessagingService` は null を返す。
- 通知を受けた時刻は、通知のたびに呼ばれる `setPermissionRequestHandler` と、橋渡しの受信で取れる。macOS に渡せた時刻は `show` で取れる。
- `show` は、人の目に見えた証拠にはならない。通知を許可する前でも `show` は発火し、`Notification.getHistory()` にも並んだ。許可の状態は別に確かめる必要がある。
- バナーをクリックすると、そのサービスに切り替わり、ページの `onclick` も呼ばれた。
- 未読は `page-title-updated` で題名の `(n)` を読む。
- 本体の `Notification` は参照を持ち続ける必要がある。手放すと、回収されるときに通知センターからも消える。

**同じサービスを2つのアカウントで開くと、ページの通知が互いを消す。** Electron は通知の id を origin と `tag` から作り、保存領域を含めない。`s1` と `s1b` で同じ `tag` の `new Notification` を3秒空けて出すと、`s1` の通知は通知センターから消え、`s1b` の通知は出たのに `show` が発火しなかった。本体の `Notification` にサービス名入りの id を付けて出した2件は、どちらも残り、`show` も2回来た（`notify-collision`）。製品では、ページの `Notification` も含めてすべて本体から出すのがよい。試作のページ通知はまだこの形になっていない。

## 3. 裏の動き

隠し方ごとに、100ms の `setInterval`、`requestAnimationFrame`、WebSocket の受信を 10 秒ずつ数えた。

| 設定 | 隠したページの `visibilityState` | タイマー（毎秒） | 描画（毎秒） | 試作での使い道 |
|---|---|---|---|---|
| 既定 | hidden | 約 1 | 0 | `throttled` |
| `disable-background-timer-throttling` だけ | hidden | 約 4 | 0 | 使わない |
| 上に `disable-renderer-backgrounding` を足す | hidden | 10 | 0 | `active` |
| `backgroundThrottling: false` | **visible** | 10 | **60** | 使わない |

- 既定では、`setVisible(false)`、View を外す、窓の最小化、別の窓で覆う、アプリを隠す、のどれも同じ結果になった。
- View を下に重ねるだけでは隠れたと見なされず、60fps で描画が続く。切り替えたら必ず隠す。
- `backgroundThrottling: false` は、隠しても visible を名乗る。サービスが「読まれている」と判断して未読や通知を出さなくなるおそれがある。
- `active` の2つのスイッチはプロセス全体に効く。サービスごとに常駐と抑制を混ぜる方法は、この試作では見つけていない。
- WebSocket は、どの条件でも送った3件が3件とも届いた。

**既定の抑制は、隠して1分を過ぎると強くなる。** 7分間隠したときの、裏のページの 100ms タイマーの回数を1分ごとに数えた。

| 隠してからの時間 | `throttled` | `active` |
|---|---|---|
| 0〜1 分 | 57 回、間隔は最大 1.1 秒 | 600 回、最大 0.1 秒 |
| 1〜7 分（毎分） | 7 回、間隔は最大 31 秒 | 600 回、最大 0.1 秒 |

- この間も、毎分2件ずつ送った WebSocket の文は、送ってから 41ms 以内にすべて届き、通知も出た（各 28 件）。
- `throttled` では、タイマーで再接続や生存確認をするサービスの動きが 30 秒ほど遅れうる。

## 4. 復旧

| 落としたもの | 結果 |
|---|---|
| 裏の描画プロセス（SIGKILL） | そのサービスだけが 86ms で読み直された |
| 表の描画プロセス（SIGKILL とクラッシュ） | そのサービスだけが 69ms と 73ms で読み直された |
| GPU プロセス | 0.13 秒で新しいプロセスが起き、ページは読み直されずに描画が続いた |
| Network Service | 新しいプロセスはすぐ起きたが、全サービスの WebSocket が切れた。ページの再接続で、表は 1.0 秒、裏は約 1.5 秒で戻った |

- 読み直しの時間は、落としてから `did-finish-load` まで。WebSocket の時間は、テストサーバーが記録した切断から接続まで（`crash-2/server.jsonl`）。
- どれを落としたあとも、3つのサービスに1件ずつ送った文がすべて届いた。
- ほかのサービスの pid とページの生まれた時刻は変わらなかった。
- 時間は手元の軽い模擬ページのもの。実サービスの読み直しはもっと長い。
- Network Service はすべてのサービスで1つを共有する。落ちると全サービスの接続が一度に切れ、戻るかどうかはページ自身の再接続による。

## 5. 通話、ファイル、入力、窓

| 項目 | 判定 | 確かめたこと |
|---|---|---|
| 画面共有 | できる | macOS の選択画面から自分の窓を選び、1280×832 の映像が正しい色で届いた。画面収録の許可は拒否のままだった |
| マイクとカメラ | 実機は未検証 | 偽の装置で WebRTC の音声と映像が届き、裏に回しても流れ続けた。macOS の許可画面は出していない |
| ファイル選択と保存 | できる | 日本語名のファイルを渡せた。保存画面を使う場合と使わない場合の両方で保存できた |
| 日本語入力 | できる | Google 日本語入力で変換した。確定の Enter は `isComposing: true` で届き、改行は入らなかった |
| 新しい窓 | できる | 同じサイトのリンクは、同じ保存領域の窓で開いた |
| 外部リンク | できる | `shell.openExternal` が macOS に渡した。渡すのは http、https、mailto だけで、独自のスキームは止めた。既定のブラウザに表示されるところは、持ち主の Chrome に触れないため見ていない |
| Cmd+1〜3 での切替 | できる | 実際のキー入力で切り替わった |
| 右クリックメニュー | 作る必要がある | Electron には既定のメニューがない |
| ドラッグ＆ドロップ、コピー＆ペースト | 未検証 | |

**埋め込まれた別サイトには許可を渡さない。** 埋め込まれた別サイトの要求も、サービス自身の要求と同じハンドラに届く。種類だけを見て許可すると、どちらも通る。試作は送り元を見て、サービスと同じサイトからの要求だけを通す。別サイトの iframe から同じことを試すと、カメラとマイク、ページの通知、`registration.showNotification`、Service Worker の通知の4つとも止まった。サービス自身のページからは4つとも通った（`foreign`）。サイトの判定はホスト名の最後の2つの部分を比べるだけなので、`co.jp` のような名前は正しく分けられない。製品では公開サフィックスの一覧を使う。

## 6. 実サービスのログイン画面

UA は既定のまま。何も入力していない。

`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) multichat-proto-b/0.0.1 Chrome/156.0.8078.159 Electron/45.8.2 Safari/537.36`

| サービス | 既定の UA | `Electron/` とアプリ名を外した UA |
|---|---|---|
| Slack | 通常のログイン画面 | 同じ |
| Google | 古い形の画面（`WebLiteSignIn`）。3回とも | 通常の画面（`GlifWebSignIn`）。3回とも |
| Chatwork | 通常のログイン画面 | 同じ |
| Discord | 通常のログイン画面。3回とも | 3回のうち1回は空のまま。残り2回は通常の画面 |
| Facebook | `login.php` へ移り、通常のログイン画面 | 同じ |

- 「対応していないブラウザ」という表示は、どのサービスにも出なかった。
- Slack、Chatwork、Facebook は各1回の結果。
- Google が UA を見て画面を変えることは、この表から言える。古い形の画面からでも、Gmail のログインは通った（次の節）。

### Gmail のログイン

持ち主が本物のアカウントで試すための .app と入口を用意した（作り方は [README](../../experiments/b-electron/README.md)）。

**持ち主は、既定の UA のまま Gmail にログインできた。** 普通に終了して開き直しても、ログインは残った（2026-12-25 15:32 に、比較をまとめる親スレッドが確認）。確かめたのは同じ 45.8.2 で開き直したところまで。本物のログインのまま版を上げる確認はしていない。版を上げたときの結果は8章に分けて書く。

次の表は、ログインの前に、何も入力せずに確かめたこと。

| 確かめたこと | 結果 | 証拠 |
|---|---|---|
| Gmail のログイン画面 | 出た。既定の UA のまま | `gmail-gate/1.png` |
| 終了して起動し直す | 同じ画面が出た。Google が置いた Cookie は1件で、作られた時刻も変わらず残っていた。値は暗号化されていた（値は読んでいない） | `gmail-gate/2.png` |
| 起動中にもう一度開く | 新しい本体は増えず、もとの窓が前面に出た | |
| 試験用の .app との分離 | 名前と bundle identifier を `multichat-b-login` に分けた。キーチェーンの項目も `multichat-b-login Safe Storage` として別にできた。分けたあともログイン画面が出た | `gmail-gate/3.png` |
| ログイン中に開いた窓 | 別ドメインでも同じ保存領域で開いた。ログインが終わると、外のサイトに残った窓からのリンクも既定のブラウザに渡った | `signin` |
| ログイン画面への差し込み | `accounts.google.com` にも、その中の `srcdoc` の枠にも入らなかった。テストページでは両方に入る | `signin` |
| 遠隔操作の口 | 本体と子プロセスに、待ち受けている TCP ポートはなかった。`navigator.webdriver` は false | `signin` |
| ログの中身 | 起動、読み込み完了、終了、件数だけ。URL、題名、通知の中身はなかった | `signin/events.jsonl` |
| ログインの途中の別ドメインの窓 | テストページでは同じ保存領域の窓で開き、既定のブラウザには渡らなかった | `signin/result.json` |
| Cookie の暗号化 | この .app の `EnableCookieEncryption` は on | `electron-fuses read` |

- この Mac のパスキーは使えない見込み。Electron の説明書によると、google.com の側がこのアプリを登録していないと呼び出せない。試してはいない。セキュリティキーと、スマートフォンのパスキーは未確認。
- 未読の数は、Gmail の題名の形（`Inbox (3) - ...`）にまだ対応していないので 0 のままになる。
- Gmail の本文のリンクは、`www.google.com/url` を通るとアプリの中の窓で開く可能性がある（推測）。

## 7. メモリを減らす設定

重い模擬ページを5つ開き、`throttled` で約 40 秒後に全プロセスの physical footprint を1回だけ測った。

| 設定 | 合計（MB） | 基準との差 | 代償 | 判断 |
|---|---|---|---|---|
| なし（2回） | 1040、1034 | | | 基準 |
| `--memory-saver-mode`（V8） | 1028 | 誤差と区別できない | JavaScript が遅くなりうる | 採らない |
| `--optimize-for-size`（V8） | 1034 | なし | 同上 | 採らない |
| `--max-old-space-size=128`（V8） | 1032 | なし | 上限を超えたページは落ちる | 採らない |
| `enable-low-end-device-mode` | 1026 | 誤差と区別できない | 画質と機能が落ちうる | 採らない |
| `disable-gpu` | 921 | 約 115 減る | 描画を CPU で行う。通話の映像と電力への影響は未検証 | 候補 |
| `suspended` | 366 | 約 670 減る | 裏の通知も未読も届かない。選ぶと読み直す | 使わないサービスだけに使う候補 |

- 合計の約8割を5つの描画プロセスが占めた。保存領域を分けるかぎり、この数は減らせない。
- 代償の欄は、実測ではなく設定の説明からの推測。通知が届かないことだけは `contract-suspended` で確かめた。
- サンドボックスとサイト分離を弱める設定は、試していない。

## 8. Cookie の暗号化とキーチェーン

- `cookie_encryption` の fuse は既定で off。そのままでは Cookie が平文で保存される。
- on にすると、アプリ名から `multichat-proto-b Safe Storage` という項目が作られる。名前を決めているのは `electron_browser_main_parts.cc` の `app_name + " Safe Storage"`。Chrome や Ferdium の項目とは名前が違うので混ざらない。
- 許可画面は、最初の起動でも、同じ署名で作り直した .app で読み直したときも出なかった。
- 確かめたのは模擬サービスの Cookie の長さと先頭の `v10` だけ。キーチェーンの中身は読んでいない。
- アプリ名か署名を変えると、項目を読めなくなるか許可画面が出る可能性がある。これは未検証。製品では最初に名前を決めて変えない。

### 版を上げたあとの維持

**Electron を 45.8.2 から 46 beta に上げても、Cookie、localStorage、IndexedDB は残った。** 試作 C（CEF）では、同じ Chromium 156 から 158 への境目で Cookie が読めなくなった。そこで、テストページと専用の .app（`multichat-b-upgrade`）で、fuse の on と off を分けて試した（`probes/upgrade`、`upgrade/1225-153348/results.tsv`）。

| 順に開いた版（Chromium） | fuse on | fuse off |
|---|---|---|
| 45.8.1 → 45.8.2（対照。同じ 156 の系列） | 残った | 残った |
| 45.8.2（156）→ 46.0.0-beta.8（160） | 残った | 残った |
| 46.0.0-beta.8 をもう一度開く | 残った | 残った |
| 46.0.0-beta.8 → 45.8.2 に戻す | 残った。46 が書いた分も読めた | 同じ |

- 2つのサービスで各1回。Cookie は、ページから見えない `HttpOnly` と `Secure` 付きのものも含め、サーバーに届いた値で確かめた。どの版でも、暗号化した値の先頭は `v10` のままだった。
- 探針が消失に気づけることも確かめた。同じ版で fuse を on から off に変えると、Cookie だけが全部消えた。**一度 on で出したら、off に戻してはいけない。**
- 有効期限のない Cookie は試していない。Electron はこれを保存しない設定なので（`persist_session_cookies = false`）、版に関係なく終了で消える。

**C で切れて B で残る理由**を、ソースを読み比べて調べた。C の .app を動かして確かめてはいない。

- 切れる原因は、Chromium の変更 [c7ee20cc2303](https://github.com/chromium/chromium/commit/c7ee20cc2303)（2026-10-20、「Use alternate key for non-default user data dirs」）と見ている。既定でないデータフォルダで動くと、`v10` の鍵を使えなくし、材料の違う `v11` の鍵に替える。比べた版では、156 になく、158 と 160 にある。C の記録とも合う。
- この処理は Chrome 本体のコード（`chrome/browser/browser_process_impl.cc`）にある。Electron は自前の `BrowserProcessImpl` を使い、45.8.2 でも 46.0.0-beta.8 でも `v10` の鍵を同じ作り方で渡す。
- Cookie のデータベースの版は、156 と 160 で同じ 24。localStorage と IndexedDB を SQLite に移す機能は、どちらの版でも既定で off。

**この変更が Electron に入る予定は、見つからなかった**（2026-12-25 に確認）。

- electron/electron の main（54b8578b4db6、Chromium 162.0.8224.0）も、`v10` の鍵を渡すコードのまま。46.0.0-beta.8 のソースと Chromium 用のパッチにも、この変更の機能名は出てこない。
- issue と PR を、機能名（`KeychainKeyProviderUserDataDirProtection`）、追加されたクラスの名前（`UnavailableKeyProvider`）、元の変更の番号（8603400）で探し、該当は 0 件だった。
- 予定がないと言い切れるわけではない。Electron が Chrome 側に合わせると、同じように切れる。localStorage と IndexedDB の移行も、これから on になりうる。系列を上げる前に毎回 `probes/upgrade` を通す。

残ったので、旧版で読んで新版へ渡す仕組みは作っていない。

## 取り決めどおりに動くか

`bench/serve` を相手に、探針なしの本体を3つの `policy` で動かした（`contract-active`、`contract-throttled`、`contract-suspended`）。どれも [docs/prototypes.md](../../docs/prototypes.md) の形でログが出た。`active` と `throttled` は、5つのサービスに3件ずつ送った 15 件すべての通知を記録した。`suspended` は、選んでいるサービスの3件だけを記録した。

## 未検証

- Gmail 以外のログイン。Gmail も含めた、ログイン後の通知、未読、通話。
- 本物のログインを保ったまま、Electron の版を上げること。
- 実機のマイクとカメラ、macOS のその許可画面。
- 公証、自動更新、ほかの Mac での起動。
- 数時間以上の連続動作、スリープからの復帰。
- ドラッグ＆ドロップ、コピー＆ペースト、パスキー。
