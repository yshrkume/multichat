# 試作 B: Electron と WebContentsView

使い捨ての試作。結果は [evidence/proto-b/summary.md](../../evidence/proto-b/summary.md)、判断の理由は [docs/decisions/proto-b.tsv](../../docs/decisions/proto-b.tsv) にある。

## 作る

```sh
cd experiments/b-electron && npm ci && cd ../..
scripts/machine-lock build -- node experiments/b-electron/build.mjs
```

`build.mjs` は、`~/multichat-lab/b/dist/` に置いた公式の zip を SHASUMS256.txt と照合し、asar、fuse、hardened runtime、Developer ID 署名まで済ませた .app を作る。zip は Electron の GitHub Releases（v45.8.2 の `electron-v45.8.2-darwin-arm64.zip`）から取る。

出力: `~/multichat-lab/b/build/multichat-proto-b-darwin-arm64/multichat-proto-b.app`

## 動かす

起動方法とログは [docs/prototypes.md](../../docs/prototypes.md) のとおり。

```sh
open -n ~/multichat-lab/b/build/multichat-proto-b-darwin-arm64/multichat-proto-b.app --args --config <config.json の絶対パス>
```

| `policy` | 裏のサービスの扱い |
|---|---|
| `active` | 読み込んだまま隠す。タイマーは絞らない。描画は止まる |
| `throttled` | 読み込んだまま隠す。Chromium の既定どおりタイマーを絞る。描画は止まる |
| `suspended` | View とページを破棄する。選んだときに読み直す |

`active` の設定はプロセス全体に効くスイッチなので、サービスごとには切り替えられない。

`private` はログを絞り、`status` は版と実際に送った UA を書き出し、`size` は窓の大きさを変える。`probe`、`switches`、`webPreferences`、`timeout`、`keep`、`hidden` は探針だけが使う項目で、計測では渡さない。

## Gmail のログインを試す

持ち主が本物のアカウントで試すための入口。テスト用のデータとは分ける。

```sh
mkdir -p -m 700 ~/multichat-lab/b/gmail
scripts/machine-lock build -- env APP_NAME=multichat-b-login OUT=$HOME/multichat-lab/b/gmail/app node experiments/b-electron/build.mjs
install -m 700 experiments/b-electron/gmail-open ~/multichat-lab/b/gmail/open
~/multichat-lab/b/gmail/open            # Gmail だけの窓を前面に出す
~/multichat-lab/b/gmail/open --status   # PID、版、実際に送った UA
~/multichat-lab/b/gmail/open --quit     # 正常に終了する
```

- 名前と bundle identifier を分けるので、キーチェーンの項目も試験用の .app とは別になる。
- データは `~/multichat-lab/b/gmail/data`（0700）。ログインが入るので、中を読まない、消さない、コピーしない。
- `private: true` で動くので、ログには起動、読み込み完了、プロセスの終了、通知の件数、未読の数、そのとき裏にいたかしか残らない。URL、題名、通知の中身は残らない。
- 使っているあいだは作り直さない。先に `open --quit` で終える。

## 5つのサービスのログインを試す

Slack、Gmail、Chatwork、Discord、Messenger を1つの窓に並べる入口。Cmd+1〜5 か、メニューの Services で切り替える。いまのサービス、番号、未読、次に押す番号は窓の題名に出る。

```sh
mkdir -p -m 700 ~/multichat-lab/b/real
scripts/machine-lock build -- env APP_NAME=multichat-b-login OUT=$HOME/multichat-lab/b/real/app node experiments/b-electron/build.mjs
install -m 700 experiments/b-electron/real-open ~/multichat-lab/b/real/open
~/multichat-lab/b/real/open            # 5つを並べた窓を前面に出す
~/multichat-lab/b/real/open --status   # PID、版、送った UA、サービスごとの未読と通知の件数
~/multichat-lab/b/real/open --quit     # 正常に終了する
```

- データは `~/multichat-lab/b/gmail/data` を使う。Gmail はログイン済みのまま開き、ほかの4つのログインも同じフォルダに残る。扱いは Gmail の入口と同じ。
- `--status` の「裏」は、別のサービスを見ているあいだに届いた分。題名と、ページが出すバッジの数を分けて出す。Gmail の題名が「読めていない」なら、題名の形が想定と違う。
- 2つの入口は同時に開けない。`gmail/open` の窓が開いていると、`real/open` は閉じ方を示して止まる。
- Slack のワークスペース名は `~/multichat-lab/services.json` の `slackTeam` から読む。
- サービスごとの決まりは `app/services.js` にまとめた。
  - 本体の場所（`origin` と `path`）。通知、マイク、カメラ、画面共有は、この `origin` にだけ許す。通知の橋渡しは、この `path` の画面にだけ入れる。
  - 題名から未読を読む形。ページが `navigator.setAppBadge` で出す数も受け取る。

## 確かめる

```sh
swiftc -o ~/multichat-lab/b/bin/drive experiments/b-electron/probes/drive.swift # キー入力と窓の番号を扱う道具
scripts/machine-lock measure -- experiments/b-electron/probes/contract active   # 取り決めのログが出るか
scripts/machine-lock measure -- experiments/b-electron/probes/run crash         # 探針を1つ動かす
```

`probes/real.js` は、5つのサービスを並べる設定をテストページで確かめる。使う config は、`services` に `origin` を書いて本体の場所を差し替える。

`contract` は `bench/serve` を使う。場所は環境変数 `SERVE` で渡す。出力は `~/multichat-lab/b/runs/<名前>/` に残る。

### 版を上げたときにデータが残るか

`probes/upgrade` は、版と fuse の違う .app を順に開き、前の版が書いた Cookie、localStorage、IndexedDB を読む。.app は名前を分けて、使う版と on、off の組だけ先に作る。

```sh
# 45.8.1、45.8.2、46.0.0-beta.8 のそれぞれで、COOKIE_ENCRYPTION=1（on）と 0（off）を作る。ZIP_DIR にはその版の zip と SHASUMS256.txt を置く
scripts/machine-lock build -- env APP_NAME=multichat-b-upgrade ELECTRON_VERSION=46.0.0-beta.8 COOKIE_ENCRYPTION=1 \
  ZIP_DIR=$HOME/multichat-lab/b/dist-46.0.0-beta.8 OUT=$HOME/multichat-lab/b/upgrade/on-46.0.0-beta.8 node experiments/b-electron/build.mjs
scripts/machine-lock measure -- experiments/b-electron/probes/upgrade
```
