# 試作 D：Chrome のアプリモードを束ねるランチャー

Chrome の `--app=<URL>` の窓をサービスごとに開き、同じ位置に重ねて、横の帯と Cmd+1〜9 で前後を入れ替える。方式を選ぶための使い捨ての試作で、製品には使わない。結果は [evidence/proto-d/summary.md](../../evidence/proto-d/summary.md)、判断の記録は [docs/decisions/proto-d.tsv](../../docs/decisions/proto-d.tsv)。

## 動かし方

```sh
experiments/d-chrome/build.sh
open -n experiments/d-chrome/build/ProtoD.app --args --config /絶対パス/config.json
```

`config.json` は [共通の形](../../docs/prototypes.md)に、次の D 専用の項目を足せる。

| 項目 | 値 | 既定 |
|---|---|---|
| `isolation` | `dataDir`（サービスごとに Chrome を1つ）、`profile`（1つの Chrome にプロファイルを5つ）、`window`（1つのプロファイルに窓を5つ） | `dataDir` |
| `chrome` | 使う Chrome の実行ファイル | `/Applications/Google Chrome.app` |
| `chromeArgs` | 追加の起動引数 | なし |
| `external` | 外部サイトの新しい窓の扱い。`open`（既定ブラウザへ渡す）、`log`（閉じて記録だけ）、`ignore`（Chrome に任せる） | `open` |
| `disclaim` | プライバシーの許可を ProtoD ではなく Chrome の名義にする | `false` |
| `hooks` | ページの `Notification` を包み、表示とクリックを記録する | `true` |
| `grantNotifications` | 通知をページに許可する。模擬サービス専用 | `false` |
| `hideOthers` | 選んでいない Chrome を隠す。`dataDir` 専用 | `false` |

- Chrome には必ず `dataDir` の下の専用フォルダと `--use-mock-keychain` を渡す。ログインを試すときは、このスイッチの扱いを決め直す必要がある。
- 既定の Chrome は持ち主と同じ実行ファイルなので、終了時は自分が起動した PID だけを SIGKILL で止める。ほかの Chrome は `Browser.close` で閉じる。

## 共通条件と違うところ

| 共通条件 | 試作 D | 理由 |
|---|---|---|
| 1つの窓に、選んだサービスだけを出す | サービスの数だけ窓があり、同じ位置に重ねる | ほかのアプリの窓は、自分の窓に入れられない |
| 本文は 1280×800 | 本文は合うが、窓の外形は 1280×832 | Chrome のアプリの窓には 32px の題名の帯が残る |
| `notification` は macOS に渡せたとき | ページで `Notification` の `show` が発火したとき | macOS へ渡すのは Chrome で、外から時刻を取れない |
| `unread` は変わったとき | 題名を1秒ごとに読むので、最大約1秒遅れる | 題名の変化を知らせる CDP のイベントが来なかった |
| 裏のサービスは見えない | 重なった裏のページも `visible` のまま | 別の Chrome の窓に覆われても、隠れたと見なされなかった |

合計メモリは、ProtoD と、`--user-data-dir` が `dataDir` の下にある Chrome の全プロセスを足す。`crashpad` の補助プロセスは launchd の子になるので、親子関係だけで拾うと漏れる。

## Gmail のログインを試す

`gmail-open` は、ProtoD を通さずに、実 Chrome のアプリの窓で Gmail だけを開く。`~/multichat-lab/d/gmail/open` に置いて使う。`--quit` で終了、`--status` で PID、版、UA を出す。

- CDP も `--use-mock-keychain` も使わない。Cookie の暗号化には、Chrome が持ち主の Chrome と同じキーチェーンの項目（Chrome Safe Storage）を使う見込み。許可画面は出なかった。
- UA は、同じ実行ファイルを空のプロファイルで動かし、模擬サービスで受けた値。動いている窓に直接は聞けない。
- 窓の題名はページの題名になり、方式の名前は出せない。`--window-name` は効かなかった。
- 開いている間に Dock の Chrome やほかのアプリのリンクを押すと、この窓の Chrome が受け取るおそれがある。先に自分の Chrome を起動しておくと避けられる見込み。

## 確認用の Chrome

`probe/` は、持ち主の Chrome と名義を分けるために、Chrome for Testing の複製を使う。Google の配布元から取り、公開されている md5 と照合した。

```sh
cd ~/multichat-lab/d/cft
cp -Rc "v112/chrome-mac-arm64/Google Chrome for Testing.app" "own/ProtoD Chrome.app"
P="own/ProtoD Chrome.app/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string dev.yshrkume.multichat.proto-d.browser "$P"
plutil -replace CFBundleDisplayName -string "ProtoD Chrome" "$P"
plutil -replace CFBundleName -string "ProtoD Chrome" "$P"
codesign --force --deep --sign - "own/ProtoD Chrome.app"
```

最初の1回だけ `run.py allow` で通知を許可する。

## 確認の実行

```sh
scripts/machine-lock measure -- experiments/d-chrome/probe/run.py <名前> [引数]
scripts/machine-lock measure -- experiments/d-chrome/probe/web.py <名前> [引数]
```

- `run.py`：`allow`、`isolation`、`shell`、`notify`、`wipe`、`recovery`
- `web.py`：`pwa`、`occlusion`、`sites`、`automation`、`media`、`typing`、`windows`、`routing`、`upgrade`、`update-notice`、`owners`
- 模擬サービスは `feat/bench` の `bench/serve` を `~/multichat-lab/d/benchsrc` に置き、ポート 47140 で動かす。
- キーとクリックは、対象のプロセスへ直接送るか、自分の窓が前面にあるときだけ送る。前面が違えば、何も送らずに止まる。
