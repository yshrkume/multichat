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
