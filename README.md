# multichat

Slack、Gmail、Chatwork、Discord、Facebook Messenger を1つの窓で使う、Mac 用のチャットアプリ。
Ferdium より速く、省メモリで、長く安定し、ブラウザエンジンが古くならないことを目指す。

- 仕様と合格基準: [docs/brief.md](docs/brief.md)
- 開発のルール: [AGENTS.md](AGENTS.md)
- 検査: `scripts/check`（CI も同じものを動かす）
- CI の runner の設置と修復: `scripts/runner-setup`

## 使い方

[署名と公証を済ませた版](docs/release.md) を `/Applications` から開く。左の一覧で各サービスを選び、初回だけそれぞれログインする。Slack を特定のワークスペースで開くには、初回起動前に `~/Library/Application Support/Multichat/workspace.txt` にサブドメインだけを保存する。

- ⌘1〜9 で一覧の順に選ぶ。前後の移動は ⌘⇧[ と ⌘⇧]、再読み込みは ⌘R。
- 左下の「＋」で別アカウントを開く。順序はドラッグか、右クリックの「上へ移動」「下へ移動」で変える。
- 同じサービスはアイコンの背景の白と黒で見分ける。背景、表示名、ミュートは右クリックで変える。⌥⌘K で名前から探す。
- 未読数が判定できないときはアイコンの右上に小さな丸を出す。Dock は取得できた件数だけを合計する。Discord の件数は Discord 自身がタイトルに出す数で、印だけの未読は0件と扱う。
- ウィンドウを閉じてもバックグラウンドで受信を続ける。終了は ⌘Q。次回起動時は直前のサービスを選択する。

実機での確認手順は [verify-multichat](.agents/skills/verify-multichat/SKILL.md) にある。
