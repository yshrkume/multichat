# 基準になる対象

Ferdium 7.1.2、Ferdium 7.2.3、Chrome のタブを、持ち主の環境から切り離して起動する。
共通の条件は [docs/prototypes.md](../../docs/prototypes.md)、判断の記録は [docs/decisions/baseline.tsv](../../docs/decisions/baseline.tsv) にある。

## Ferdium が共有しうるもの

ソースは ferdium-app の `v7.1.2` と `v7.2.3`、Electron の `v37.6.0` と `v43.3.0` で確かめた。両方の版で同じ。

| 共有するもの | そのまま起動した場合 | 防ぎ方 |
|---|---|---|
| `/Applications/Ferdium.app` | `Applications` という名前のフォルダの外だと移動を促す画面が出る。既定のボタンは持ち主のアプリを置き換える（`enforce-macos-app-location.ts`） | `Applications/` の下に置く。移動の呼び出しも、読むだけの呼び出しに替える |
| `ferdium://` の既定のアプリ | bundle identifier が違うと、起動のたびに自分を既定にする（`index.ts:552`） | 登録の呼び出しを、読むだけの呼び出しに替える。`CFBundleURLTypes` も消す |
| ログイン項目 | 初回起動で `Ferdium` という名前の項目を足す（`AppStore.ts:834`） | `osascript` の呼び出しを、何もしない `/bin/test` に替える |
| 単一起動のロック | データフォルダの中にある | `FERDIUM_APPDATA_DIR` で分ける |
| `~/Library/Application Support/Ferdium` | 既定のデータフォルダ | 同上。`LSEnvironment` にも書き、手で開いても持ち主の側を使わない |
| `~/Library/Preferences/org.ferdium.*`、`Caches`、`HTTPStorages`、通知の許可 | bundle identifier で決まる | 本体と4つの Helper に専用の bundle identifier を付ける |
| キーチェーン | Cookie の暗号化が無効な作りで、使わない | 対策は要らない。項目がないことを起動の前後で確かめる |
| カメラ、マイク、画面収録の許可 | 起動の30秒後に尋ねる | カメラとマイクを尋ねる呼び出しを空白で消し、entitlement も外す。画面収録は、尋ね終えた印を置く |
| 集中モードの許可 | 7.2.3 は起動時に尋ねる。画面には起動元のアプリの名前が出ることがある | 集中モードの確認を飛ばす。7.1.2 は配布物に部品が入っておらず、もともと動かない |
| 内部サーバーのポート 46569 | 使用中なら次の番号を選ぶ | 対策は要らない |

防げないもの: LaunchServices の一覧、通知の設定、Dock の「最近使った項目」に、専用の名前の項目が増える。持ち主の項目は変わらない。

`build-ferdium` は公式の dmg の sha256 と公証を確かめてから、上の変更だけを加えて署名し直す。実行ファイルのコードと Electron は公式のままで、`app.asar` は上の表の呼び出しを同じ長さで書き換えただけ。変えた内容は `~/multichat-lab/ferdium-<版>/build.json` に残る。

## 使い方

```sh
scripts/machine-lock build -- bench/targets/build-ferdium 7.1.2     # 先に公式の dmg を ~/multichat-lab/ferdium-7.1.2/ に置く
bench/targets/owner-state save ~/multichat-lab/owner-state/before.json
scripts/machine-lock measure -- bench/targets/target audit ferdium-7.1.2   # 初めての版だけ。持ち主のデータに触れたプロセスを殺し、あれば失敗で終わる
scripts/machine-lock measure -- bench/targets/target start ferdium-7.1.2 --policy active
bench/targets/target stop ferdium-7.1.2
bench/targets/owner-state diff ~/multichat-lab/owner-state/before.json ~/multichat-lab/owner-state/after.json
```

名前は `ferdium-7.1.2`、`ferdium-7.2.3`、`chrome`。データは `~/multichat-lab/<名前>/data/<test か real>/` に分かれる。
5サービスの本文はどれも 1280×800 で、起動のたびに先頭のサービスが開く。切替は Cmd+1 から Cmd+5。

計測は [bench/README.md](../README.md) の道具で行う。設定はこのフォルダの `ferdium-*.json` と `chrome*.json`。
`prepare` が起動の前に毎回設定を書き直し、版が違えば止まる。計測では `--debug` を使わない。

## 裏のサービスの3条件

| 条件 | Ferdium | Chrome |
|---|---|---|
| `active` | 既定のまま。休止しない。裏のサービスも表示中として扱われ、タイマーは遅くならない | 裏のタブを遅くする仕組みを3つの起動引数で止める |
| `throttled` | 使わないまま5分で破棄し、5分後に読み込み直す。これを繰り返す | 既定のまま。裏のタブのタイマーは1秒に1回になる |
| `suspended` | 起動時は先頭だけを読み込む。裏に回って10秒たつと、10秒ごとの点検で破棄し、開くまで戻さない | 5つのタブを開いたあと、裏の4つを `chrome://discards` から破棄する |

Ferdium には「遅くするだけ」の設定がない。`throttled` は休止と復帰を繰り返す形で代えていて、Chrome の `throttled` とは仕組みが違う。
`bench/bench` の1回は最初の休止より先に終わり、`active` と同じ値になるので、設定を置いていない。`target start ferdium-7.1.2 --policy throttled` で起動し、`bench/bench memory <PID>` を時間をおいて何度か読む。
Chrome の `suspended` は起動後の操作とデバッグ用のポートが要るので、`bench/bench` の設定はない。`target start chrome --policy suspended` のあと `bench/bench memory <PID>` で読む。

`suspended` の値の読み方:

- 休止中のサービスはページがないので、通知は届かない。計測では5通のうち、先頭のサービスの1通だけが届いた。
- 切替は短い間隔で続くため、Ferdium では休止に入る前のページを測っていることが多い。**読み直しにかかる時間ではない。**

## 自動更新

Ferdium は3つの方法で止める。設定の `automaticUpdates: false`（レシピの更新も止まる）、`app-update.yml` の削除、公式と違う署名。
起動のたびに版を照合し、違えば止まる。`target start` は `~/multichat-lab/<名前>/launches.jsonl` に、`bench/bench` は `records.jsonl` に版を残す。
Chrome は持ち主と同じ `/Applications/Google Chrome.app` を使うので、版は持ち主の更新に従う。比べる計測の前後で版が同じことを記録で確かめる。

## ログインを1回で済ませる

7.1.2 でログインし、終了してから 7.2.3 へ写す。逆向きは使わない。

```sh
bench/targets/target copy-login ferdium-7.1.2 ferdium-7.2.3 --services real
```

どちらの版も Cookie を暗号化せず、サービスごとの保存場所の名前も両版で揃えてあるので、フォルダを写すだけで読める。写す前の中身は `Partitions.previous` に残る。
次の表は、ログインの要らないテスト用の値で見た結果。**2回とも同じだったが、どちらも別の画面が前面を占めていた時間帯なので、取り直すまでは仮の結果。**

| 写す向き | 期限つきの Cookie | localStorage | IndexedDB |
|---|---|---|---|
| 7.1.2 → 7.2.3 | 残る | 残る | 残る |
| 7.2.3 → 7.1.2 | 残る | 残る | **消える** |

期限のない Cookie は、同じ版で起動し直しただけでも消える。実サービスのログインが写した先でも続くかと、サービスの側が2つの写しを別の端末とみなすかは確かめていない。
Chrome へは写せないので、Chrome では別にログインする。

## 実サービスの構成

`--services real` で Slack、Gmail、Chatwork、Discord、Messenger を並べる。データはテスト用と別のフォルダに入る。

| レシピ | 7.1.2 | 7.2.3 |
|---|---|---|
| slack | 1.6.2 | 1.6.2 |
| gmail | 1.6.3 | 1.6.4 |
| chatwork | 1.3.1 | 1.3.1 |
| discord | 1.8.5 | 1.8.6 |
| messenger | 1.8.6 | 1.8.6 |
| franz-custom-website（テスト用） | 1.5.1 | 1.5.1 |

アプリに同梱された標準のレシピで、起動のたびに `launches.jsonl` に版が残る。UA を書き換えるのは discord（Discord のアプリを名乗る）と messenger（`Ferdium` と `Electron` を除く）。
Slack のワークスペース名は、git に入れず `~/multichat-lab/services.json` に `{"slackTeam": "<名前>"}` と書く（`<名前>.slack.com` の部分）。ないときは仮に `app` とし、Ferdium では Slack の紹介ページが開く。
Gmail は、ログイン前だと紹介ページ（`workspace.google.com`）が開くことがある。

## Chrome の注意

- クラッシュ報告は `--user-data-dir` を付けても持ち主の既定のプロファイルに書かれる。`BREAKPAD_DUMP_LOCATION` で専用のデータに移す。
- `--use-mock-keychain` で、キーチェーンの「Chrome Safe Storage」を読まない。
- メモリセーバーは、版 159 の登録上の既定では無効。有効でも、破棄は最短で2時間後（積極的）、4時間後（中）、6時間後（控えめ）なので、短い計測には現れない。設定で無効にして条件を固定する。
- 通知を許可したタブは、メモリセーバーと同じ理由（`PROACTIVE`）では破棄されない。通知を使うチャットのタブは、実際の Chrome でも裏に残ると考えられる。`suspended` は、メモリ不足のときと同じ理由（`URGENT`）で破棄する。
- **防げない書き込みが2つある。** 計測用の Chrome を起動すると `~/Library/Application Support/Google/` の下で、`GoogleUpdater`（更新の確認の記録）と `RLZ/RlzStore.plist`（配布元の集計用の時刻）が書き換わる。プロファイル、ログイン、設定は入っていない。`GoogleUpdater` は持ち主の Mac で1時間ごとにも動いている。止める起動引数は見つからなかった。`owner-state` は `google_shared` として分けて数える。
- 起動が更新の確認のきっかけになるので、計測の途中で Chrome の版が変わりうる。
- **bundle identifier は持ち主の Chrome と同じ。** 持ち主の Chrome が動いていないあいだに計測用の Chrome を動かすと、ほかのアプリで開いたリンクが計測用の側に届きうる。`machine-lock measure` の下で動かし、終わったらすぐ止める。
