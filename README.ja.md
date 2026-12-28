<p align="center"><img src=".github/assets/icon.png" width="96" alt=""></p>

<h1 align="center">Multichat</h1>

<p align="center">
  <strong>Slack、Gmail、Chatwork、Discord、Messenger を1つの窓で使う Mac アプリ</strong><br>
  アカウントごとにプロセスとログインを分ける。サイドバーはアイコン1列だけ。
</p>

<p align="center"><a href="#ソースから動かす">ソースから動かす</a> · <a href="docs/release.md">ビルドと署名</a> · <a href="README.md">English</a></p>

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/window-dark.png">
  <img src=".github/assets/window-light.png" width="800" alt="Multichat の窓。7つのアカウントのアイコンの列と、中身を伏せた Slack のページ">
</picture></p>

非公式のアプリ。Slack、Google、Chatwork、Discord、Meta とは関係がない。

## できること

- **アカウントを分ける。** 2つ目の Slack や Gmail を追加し、別々にログインできる。同じサービスはアイコンの背景の白と黒で見分ける。
- **未読数を出す。** アイコンにバッジを出し、Dock に合計を出す。サイトが変わって数を読めなくなったら、間違った数ではなく小さな丸を出す。
- **自分で復旧する。** ページの異常終了や回線の切断の後に読み直す。入力中と通話中は待つ。
- **Electron の安定版に追従する。** 新しい安定版が出ると、毎日の検査が失敗して知らせる。

## インストール

Apple Silicon の Mac と macOS 27 が要る。

```sh
brew tap yshrkume/multichat https://github.com/yshrkume/multichat.git
brew trust --cask yshrkume/multichat/multichat
brew install --cask yshrkume/multichat/multichat
```

公式の一覧にない cask なので、Homebrew は信頼するかを確かめる。先に [cask の中身](Casks/multichat.rb)を読む。アプリケーションフォルダに Multichat があれば、終了してゴミ箱に移してから入れる。ログインは残る。初めて開くときは、インターネットから入れたアプリを開くかを macOS が確かめる。

Homebrew を使わないなら、[最新のリリース](https://github.com/yshrkume/multichat/releases/latest)から ZIP を取り、開いてアプリケーションフォルダに移す。アプリは署名と Apple の公証を受けている。

0.8.0 からは自動で更新する。6時間ごとに GitHub を確かめ、新しい版を裏でダウンロードし、次に開いたときに切り替わる。アプリケーションフォルダに書き込めるアカウントで動く。すぐ切り替えるには、通知をクリックするか、「Multichat」メニューの「（版）に更新…」を選ぶ。それより古い版の更新は `brew update && brew upgrade --cask yshrkume/multichat/multichat`。開いている Multichat は Homebrew が終了し、新しい版で開き直す。

消すときは `brew uninstall --cask yshrkume/multichat/multichat`。`--zap` を付けると、ログインと設定もゴミ箱に移る。ゴミ箱を空にするまでは読み取れる。

## Ferdium との比較

Mac mini（M4 Pro、macOS 27.0.1）で Multichat 0.8.1 と Ferdium 7.2.3 を交互に起動し、同じ模擬チャット7件を各ページ1280 × 800ピクセルで表示した。表の値は各アプリ5回の中央値。

| | Ferdium | Multichat |
|---|---:|---:|
| メモリ | 2,112 MiB | 1,450 MiB |
| サービスの切替（p95） | 78.7 ms | 50.3 ms |
| 起動 | 2.03 秒 | 0.74 秒 |
| 待機中の CPU（1コア比） | 10.1% | 2.8% |

各回でサービスを100回切り替え、切替時間の95パーセンタイル（p95）を求めた。その後30秒待ち、待機中のCPU使用率を60秒間測った。全7組のうち、ほかの処理の負荷が高かった2組を除いた。実際のアカウントでは結果が変わり得る。

## ソースから動かす

Apple Silicon の Mac と Node.js が要る。

```sh
git clone https://github.com/yshrkume/multichat.git
cd multichat
npx electron@$(node -p 'require("./release/electron.json").version') app --user-data-dir="$HOME/multichat-dev"
```

`--user-data-dir` は、インストール済みの Multichat とデータを分けるために付ける。このフォルダを消すとログインも消える。配布版と違って Cookie を暗号化せずに保存するので、試験用のアカウントを使う。

`/Applications` に置くアプリを作るには、macOS 27 と Developer ID Application 証明書が要る。[更新と配布の手順](docs/release.md)に従う。

## 使い方

| すること | 操作 |
|---|---|
| サービスを開く | ⌘1〜9 |
| 次、前のサービスへ移る | ⌥⌘→、⌥⌘←。⌃Tab、⌃⇧Tab でもよい |
| 名前で探す | ⌥⌘K |
| ページを読み直す | ⌘R |
| アカウントを足す | サイドバー下の「＋」 |
| 名前、ミュート、順序、アイコンの背景を変える | アイコンを右クリック |
| アカウントを消す | アイコンを右クリックして「削除…」。消えるのは、この Mac に保存したログインと設定だけ |
| 窓を動かす | アイコンの列の空き、またはページの周りの細い縁をドラッグ。0.4.3 までは題名の帯をドラッグ |
| ログインを別の Mac へ移す | 「サービス」メニューの「ログインを別の Mac へ書き出す…」。移す先では「別の Mac のログインを取り込む…」 |
| Mac の起動時に自動で開く | 「Multichat」メニューの「ログイン時に開く」 |
| 終了する | ⌘Q。窓を閉じても受信は続く |

書き出したファイルは暗号化してあり、開くためのコードは一度だけ表示する。両方がそろうと誰でもログインできるので、取り込んだらファイルを消す。取り込むと、その Mac のアカウントとログインは置き換わる。Gmail は名前と並び順などの設定だけを移す。旧版のファイルを取り込んだ場合も、新しい Mac で Gmail にログインする。Slack などで Google ログインを使った場合も、Google の Cookie は移さない。ほかのサービスでも、ログインを求められることがある。Messenger では、暗号化された会話の PIN を求められることがある。

検索を開くと、列が広がり、名前とショートカットが出る。

<p align="center"><img src=".github/assets/search.png" width="488" alt="検索の引き出し（ライトとダーク）"></p>

- 最初の Slack を特定のワークスペースで開くには、初回起動の前に、データフォルダの `workspace.txt` にサブドメインだけを書く。
- Discord の件数は、Discord 自身がタイトルに出す数。印だけの未読は0件と扱う。

## プライバシー

サーバーも利用状況の送信もない。インストールした版は、更新を確かめるために GitHub からファイルを取るので、IP アドレスが GitHub に伝わる。各サービスは自分のサイトを開き、ログインは Mac のデータフォルダに保存する。データフォルダは、インストールした版なら `~/Library/Application Support/Multichat`、ソースから動かすなら `--user-data-dir` に指定した場所。Multichat は、ページの題名、未読の表示、接続の状態を Mac の中で読む。メッセージは記録しない。

## 開発

- [開発の手引き](CONTRIBUTING.md)（英語）
- [脆弱性の報告](SECURITY.md)（英語）

[MIT ライセンス](LICENSE)。サービスの名前とロゴは各社のもので、サービスを示すためだけに使う。
