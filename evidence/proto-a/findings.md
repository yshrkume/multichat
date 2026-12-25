# 試作 A（Swift + WKWebView）で分かったこと

2026-12-25、Mac mini（M4 Pro / 24GB）、macOS 27.0.1（26A434）、Xcode 27.3。Gmail だけは持ち主がログインして試した。ほかはログインなしで確かめた範囲。
アプリは公開 API だけで作り、Developer ID で署名した（hardened runtime あり、sandbox なし、公証なし）。

## 結論

**この方式は薦めない。** 理由は重い順に次の3つ。

1. **Slack が、UA を変えないとサインイン画面を出さない。** サーバーが UA を見て 403 と「非対応のブラウザ」を返す。ログイン欄が出ない。
2. **Service Worker の中から出す通知と Web Push が届かない。** 許可を出す口が非公開 API にしかない。通知の橋渡しは、ページから呼ぶ通知にしか効かない。
3. **裏のページを常駐させる公開 API がない。** 隠れたページは背景優先度に落ち、CPU が混むと受信が数十秒止まる。避けるには、裏のページを小さな窓で「見えている」状態に保つしかない。

**Gmail には、既定の UA のままログインできた。** アプリを開き直してもログインは残った。ただし Gmail は、対応していないブラウザだという帯を出す。詳しくは「Gmail のログイン」。

分離、強制終了からの復旧、日本語入力、ファイル、画面共有の選択画面は動いた。

## 項目ごとの結果

| # | 項目 | 結果 | 確かめたこと |
|---|---|---|---|
| 1 | 保存領域の分離 | できる | 同じ URL を開いた2つのサービスが、Cookie と localStorage の訪問回数を別々に 1→2→3 と数えた |
| 1 | 再起動後も残る | できる | 同上。アプリを2回起動し直した |
| 1 | 置き場所の指定 | できない | `~/Library/WebKit/<bundle id>/WebsiteDataStore/` に固定。`dataDir` の下に置けない |
| 1 | プロセスの分離 | できる（一部は共有） | WebContent は10サービスで10個。Networking と GPU はアプリに1つずつ |
| 2 | 素の `Notification` | できない | `Notification` はあるが、`requestPermission()` は `denied` |
| 2 | 橋渡しした通知 | できる | 裏のサービスの通知が macOS のバナーに出た。クリックで該当サービスに切り替わり、ページに `click` が届いた |
| 2 | ページから呼ぶ `registration.showNotification` | できる | 同じ橋渡しで届く |
| 2 | Service Worker の中の `showNotification` | できない | `TypeError: Registration does not have permission to show notifications`。画面には何も出ない |
| 2 | Web Push | できない | `registration.pushManager` がない。`window.pushManager` はあるが、クリック直後の登録も `User denied push permission` |
| 2 | 未読数 | できる | `document.title` の `(n)` を裏でも取れた |
| 3 | 裏での受信 | 下の表 | |
| 4 | 強制終了からの復旧 | できる | WebContent 5つを1つずつ `kill -9`。落ちたサービスだけが 50〜58 ms で読み直され、ほかの接続は切れなかった |
| 4 | 共有プロセスの強制終了 | 全サービスに影響 | Networking を落とすと全部の WebSocket が切れ、ページの再接続で約1.1秒後に戻った。`gone` は出ない。GPU では切れなかった |
| 5 | マイク、カメラ | 未検証 | この Mac に機器がない（`enumerateDevices` が空、`OverconstrainedError`） |
| 5 | 画面共有 | 途中まで | `getDisplayMedia` で macOS の選択画面が出た。選んだあとに映像が届くかは未検証 |
| 5 | ファイルの選択 | できる | `NSOpenPanel` で日本語名のファイルを選び、中身をページで読めた |
| 5 | ファイルの保存 | できる | blob と添付の両方。日本語名も正しい |
| 5 | 日本語入力 | できる（注意あり） | Google 日本語入力で変換と確定ができた。注意は下 |
| 5 | 新しい窓 | できる | 同じサイトの小窓と `about:blank`。`opener` も使える |
| 5 | 外部リンク | できる（最後の一歩は未検証） | 別サイトへのリンクを、同じ窓でも新しい窓でも判別して URL を取れた。例外は下の「外部リンクの判別」。持ち主の Chrome を触らないため、実際には開いていない |
| 6 | 実サービスの表示 | 下の表 | |
| 7 | 私的 API が要るもの | 下の一覧 | |

## 裏での動き

数値は傾向を見るためのもので、方式どうしの比較には使わない。

| 裏のページの状態 | タイマー（100 ms 指定） | 優先度 | 受信 |
|---|---|---|---|
| 画面から外す、または隠す + `none` | 1回/秒 | 4（背景） | 16分間、漏れ0 |
| 同 + `throttle` | 1回/秒 | 4（背景） | 16分間、漏れ0。`none` と差がない |
| 同 + `suspend` | 止まる | 止まる | 届かない。再び動かすと、たまった分がまとめて届く |
| 窓に置いたまま、窓を隠す、最小化、別の窓で覆う | 1回/秒 | 4（背景） | 漏れ0。`suspend` でも止まらなかった |
| 4×4 pt の見える窓に置く（`policy: active`） | 9.6回/秒、描画も 60 回/秒 | 47（前面と同じ） | 漏れ0 |

CPU に14本の負荷をかけたときの受信の遅れ（アプリは隠した状態、2秒ごとに送信）:

| ページ | 中央値 | 最大 |
|---|--:|--:|
| `none` で隠れたページ（`beginActivity` あり、なしとも） | 約 25〜28 秒 | 約 50 秒（負荷をかけた時間とほぼ同じ） |
| `policy: active` の5サービス | 6〜7 ms | 12 ms |

- 選択中のページも、本体の窓が見えない間は小さな窓に置く必要がある。最初の版は、窓が見えない間にサービスを切り替えると、選んだページを本体の窓に置いていた。そのページは `hidden` になり、同じ負荷を20秒かけると受信が中央値 3.6 秒、最大 6.6 秒遅れた。直した版では、窓を隠す、最小化する、別の窓で覆う、のどれでも `visible` のままだった。負荷をかけたのは窓を隠した場合だけで、遅れは最大でも 1 ms 未満だった。窓を戻すと、選んだページは本体の窓に戻った。
- 小さな窓を使うと、サイトからは見えているページになる（`visibilityState` は `visible`、`hasFocus()` は `false`）。既読の扱いや通知の抑制がどう変わるかは、実サービスで確かめていない。
- 描画が続くので、CPU とメモリは増える。何もしない確認用ページでも1ページで約 1% だった。
- 画面のロック中とディスプレイの消灯中は未検証。

共有のテストサービス（`feat/bench`、各20通）:

| `policy` | `page` | `sw` | `worker` | 未読数 |
|---|--:|--:|--:|---|
| `active` | 20/20 | 20/20 | 0/20 | 一致 |
| `throttled` | 20/20 | 20/20 | 0/20 | 一致 |
| `suspended` | 選択中だけ 20/20 | 0 | 0 | 裏は更新されない。選び直すと一致 |

## 実サービスの未ログイン画面（UA は既定のまま、何も入力していない）

UA は `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)`。

| 開いた URL | 表示 |
|---|---|
| slack.com/signin | **「We're very sorry, but your browser is not supported!」。ログイン欄なし** |
| accounts.google.com | メールアドレスの入力欄。URL に `flowName=WebLiteSignIn` が付く |
| chatwork.com | ログイン欄（auth.chatwork.com） |
| discord.com/login | ログイン欄と QR コード |
| facebook.com/messages | ログイン欄（login.php へ転送） |

Slack を `curl` で比べると、既定の UA は 403 と非対応の画面、末尾に `Version/27.0.1 Safari/605.1.15` を足した UA は 200 だった。アプリの UA は変えていない。

## 外部リンクの判別

テスト用のページで、開く先を記録するだけの設定で確かめた。

| 操作 | 結果 |
|---|---|
| 同じ窓で、別サイトへのリンクをクリック | 外部として渡す。元のページは動かない |
| 別サイトを新しい窓で開く | 外部として渡す |
| 小窓が、自分のサイトからの転送やスクリプトで別サイトへ移る | 外部として渡す |
| 小窓の中で、別サイトへのリンクをクリック | 外部として渡す。小窓は残る |
| 本体のページが、スクリプトや転送で別サイトへ移る | **アプリの中で開く**。サインインの転送と区別できないため |
| 本体が自分のホストを離れている間（サインイン中）の移動と新しい窓 | アプリの中で開く |

外部のサインイン画面を直接リンクや小窓で開くサービスは、そのドメインを `internalHosts` に書かないと、サインインが既定のブラウザに出てしまう。実サービスでは未検証。

## 日本語入力の注意

変換を確定する Enter の `keydown` は、`compositionend` のあとに `isComposing: false`、`keyCode: 229` で届く。
`isComposing` だけを見るサイトでは、確定の Enter で送信される可能性がある。
ユーザースクリプトで `keyCode === 229` のときに `isComposing` を `true` と返すと直せた。実サービスでの動きは未検証。

## 公開 API ではできないこと

- 素の `Notification` と Service Worker の通知の許可: `_webView:requestNotificationPermissionForSecurityOrigin:decisionHandler:`
- 保存領域の置き場所の指定: `_WKWebsiteDataStoreConfiguration`
- 隠れたページの抑制を切る設定: `_pageVisibilityBasedProcessSuppressionEnabled`
- 描画プロセスが落ちた理由の取得

名前は WebKit の公開ソースと知識によるもので、呼んで確かめてはいない。

## Gmail のログイン

持ち主が、UA を変えていない試作 A で Gmail にログインした。結果は 2026-12-25 の 15:28 と 15:32 に、親のエージェントが画面で確かめた。

| 確かめたこと | 結果 |
|---|---|
| ログイン | できた。埋め込みブラウザとして断られなかった |
| `SIGKILL` で止まったあとに開き直す | ログインが残った |
| 普通に終了して開き直す | ログインが残った |
| Gmail が出した帯 | **「This browser version is no longer supported. Please upgrade to a supported browser.」** |

帯が出た状態で使えない機能があるか、今後ログインや表示を断られるようになるかは未検証。

### 試した版

`experiments/a-webkit/gmail-setup` が `~/multichat-lab/a/gmail/open` を作る。引数なしで起動か前面表示、`--status` と `--quit` もある。

| 条件 | 確かめた結果 |
|---|---|
| Gmail のログイン画面 | 出た（`to continue to Gmail`） |
| 終了して起動し直す | 同じ識別子の保存領域で開いた。値が残ることはテスト用のページで確かめた |
| UA | 既定のまま。サーバーに届いたヘッダーと `--status` の表示が一致 |
| 遠隔操作の口 | TCP の待ち受けも `control.sock` もない。Web インスペクタは無効 |
| ログ | `launched`、`loaded`、`quit` だけだった。ほかは、許した種類と項目しか書けない |
| 別ドメインの窓 | ログイン中は、どのドメインの窓も同じ保存領域でアプリの中に開く（テスト用のページで確認） |
| ページから見える差 | ログイン画面には何も差し込まない。`window.webkit` も見えない |
| フォルダの権限 | `gmail/`、`gmail/data/`、WebKit の保存先とも 0700 |

- 本物の Cookie は `gmail/data` ではなく `~/Library/WebKit/dev.yshrkume.multichat.proto-a/` に入る。公開 API では変えられない。確認用のアプリが同じ場所に触れないよう、`build` は別の bundle identifier（`dev.yshrkume.multichat.proto-a.test`）で作る。
- パスキーとセキュリティキーは、ブラウザ用の entitlement がないと使えない可能性がある（知識によるもので未検証）。

この版に合わせて橋渡しを作り直した。作り直したあとに確かめたのは、ページから呼ぶ通知が macOS に渡ることだけ。`registration.showNotification` とクリックの結果は、作り直す前のもの。

## 要る設定

| 場所 | 項目 | 要る理由 |
|---|---|---|
| entitlement | `com.apple.security.device.audio-input`、`com.apple.security.device.camera` | hardened runtime でマイクとカメラを使うため（機器がなく未検証） |
| Info.plist | `NSMicrophoneUsageDescription`、`NSCameraUsageDescription` | 同上 |
| Info.plist | `NSExceptionDomains` の `localhost` | テストサービスだけのため。`NSAllowsLocalNetworking` は `*.localhost` に効かなかった |

画面共有の選択画面は、追加の entitlement も画面収録の許可もなしで出た。

## 画面共有の選択画面が残る（macOS の性質）

選択画面を開いたままアプリを終えると、選択画面が残り、ほかのアプリの窓が前に出られなくなる。

- WKWebView から開いた場合も、WebKit を使わない最小アプリ（`SCContentSharingPicker` を呼ぶだけ）で開いた場合も同じだった。`SIGTERM` と通常の終了の両方で、終了の8秒後も開いていた。
- したがって **WKWebView だけの性質ではなく、macOS の選択画面の性質**。`SCContentSharingPicker` を使うほかの方式でも起こりうる。
- 終了前に `SCContentSharingPicker.shared.isActive = false` とすれば閉じるかは未検証。

この性質に気づかず、13:35:45〜14:13:39 に選択画面を残し、ほかの試作の確認を止めた。この間に取ったテストサービスの結果は捨て、取り直した。

## 証拠

生のログと画面は、この Mac の `~/multichat-lab/a/raw/` にある（リポジトリには入れない）。

| ファイル | 中身 |
|---|---|
| `basic.jsonl`、`notify.png` | 素の通知と橋渡しした通知 |
| `matrix-all.md`、`m-*.jsonl` | 4つの窓の状態 × 10ページ、16分間 |
| `sessA.txt` | Service Worker、強制終了 |
| `sessB.txt`、`real-*.png` | 実サービスの未ログイン画面 |
| `sessC.txt`、`caps.jsonl` | 保存、小窓、外部リンク、通知のクリック |
| `sessD.txt` | CPU 負荷の下での遅れ、`beginActivity` |
| `sessE.txt` | ファイルの選択、日本語入力 |
| `sessH.txt` | `active` の負荷、`policy` 3種類、Web Push、選択画面が残る条件 |
| `sessI.txt` | `isComposing` の補正、窓を戻した直後の入力 |
| `gate.txt`、`gmail-1.png`、`gmail-2.png` | Gmail だけの試作のログイン画面、UA、ログの中身 |
| `fix.txt`、`fix2.txt`、`fix-*.jsonl` | 窓が見えない間の切り替えと外部リンクの、直す前と後の比較 |
| `sessF-invalid-picker-open.txt` | 捨てた結果 |
