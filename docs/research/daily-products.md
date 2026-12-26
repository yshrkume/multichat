# 7件を常用する Multichat の切替と未読表示

**7件を左の一覧に並べ、各行に短い表示名と対応する切替キー（⌘1〜7）を示す。** たとえば「Gmail 2」を「Gmail 個人」と名付け、6行目なら「⌘6」を添える。名前はアカウントに、キーは位置に結び付ける。手動で並べ替えたときだけ番号が変わる。着信や選択では動かさない。

[現行の表示名](../../app/state.js#L103)の末尾は同じサービスの通し番号で、[切替キー](../../app/main.js#L87)は一覧の順で決まる。数字を取り違えやすいので、同じサービスを複数登録したときは、それぞれに別名を付けられるようにする。[未読数、取得不能、接続状態](../../app/sidebar.js#L75)は引き続き行ごとに示す。通知を待つ7件は自動休止させない。

## 複数のサービスをまとめる

表の左2列は2026年12月26日に公式資料で確認した提供状況と機能。右列は Multichat に取り入れた場合の代償と判断。7件は[対象5種](../brief.md)に別アカウントを加えた登録数と仮定した。

| 製品と利用可否 | 解決した課題と仕組み | 代償と採否 |
| --- | --- | --- |
| [Ferdium](https://ferdium.org/)・[Mac 版あり](https://ferdium.org/download) | 同じサービスを複数登録し、タブを探さずサイドバーから切り替える。 | 同じアイコンが並ぶと送信元を見分けにくい。一覧を採用し、別名を併記する。 |
| [Franz](https://meetfranz.com/all-in-one-messenger)・Mac 版あり。[無料は3件まで](https://meetfranz.com/pricing) | 仕事と私用をワークスペースに分け、まとめて通知を消せる。 | 別のグループの着信に気付きにくい。7件をグループで隠さない。 |
| [Rambox](https://rambox.app/pricing/)・Mac 版あり。Basic は同一アプリ2件まで | [使わないアプリを休止](https://support.rambox.app/faqs/how-to-hibernate.html)してメモリを空ける。休止中は通知も未読数も届かない。 | 常駐にはメモリが要る。メールとチャットを休止対象から外す方針を採用する。 |
| [Beeper](https://www.beeper.com/faq)・Mac 版あり。通常の無料枠は計5件、同じサービスは1件まで | 複数のネットワークの会話を同じ受信箱で読める。 | 対応一覧に Gmail と Chatwork がない。サービス別に会話を取り込む実装が必要になるため、統合受信箱は見送る。 |
| [Texts](https://texts.com/)・[新規登録終了、Beeper へ移行](https://help.beeper.com/subscriptions-how-legacy-beeper-and-texts-users-are-transitioning-to-the-new-beeper?kb_language=en_US) | 返信するまで未読を保ち、返信忘れを防ぐ。 | 要返信と公式アプリの未読数がずれる。独自の未読判定は設けない。 |

## 一覧の位置と状態を伝える

| 製品・資料と利用可否 | 解決した課題と仕組み | 代償と採否 |
| --- | --- | --- |
| [Arc](https://resources.arc.net/hc/en-us/articles/44412972248471-Arc-Sunset-Key-Dates-and-What-to-Expect)・Mac 版は2026年12月22日に終了 | よく使うタブを固定し、Spaces で用途を分けた。 | 固定枠が増えると縦幅を使う。7件はすべて固定し、Spaces の切替は省く。 |
| [Zen Browser](https://docs.zen-browser.app/user-manual/workspaces)・[Mac 版あり](https://zen-browser.app/download/) | コンテナごとにログインを分離し、同じサイトを複数アカウントで使える。 | コンテナの選び間違いが起きうる。登録ごとの分離を維持し、切替時にコンテナを選ばせない。 |
| [Slack](https://slack.com/help/articles/201374536-Slack-keyboard-shortcuts)・Mac デスクトップ版 | ワークスペースを ⌘＋数字で選ぶ。アイコンにポインタを置くと番号が分かる。 | ホバーだけではキーボード操作中に番号を探しにくい。行にキーを常時示す。 |
| [Ghostty](https://ghostty.org/docs/config/keybind/reference#goto_tab)・[Mac 版あり](https://ghostty.org/download) | `goto_tab` で位置を直接指定できる。タブ数を超えたら末尾を開く。 | 押し間違いで別アカウントに移る。位置指定は採用し、7件時の ⌘8・⌘9 は[現行どおり](../../app/main.js#L222)何もしない。 |
| [Rex](https://www.superlogical.com/rex/docs/reference/mac-settings)・[Superlogical の Mac 版](https://www.superlogical.com/rex/download) | タブに処理の進捗や要対応の印を出し、Dock に要確認のタブ数を示す。 | 要対応の行数と未読件数は単位が違う。障害は行に明記し、Dock の未読合計に加えない。 |
| [Superhuman Mail](https://help.superhuman.com/hc/en-us/articles/46005619081101-Default-Split-Inbox)・[Mac 版あり](https://help.superhuman.com/hc/en-us/articles/46005778798605-Download-Superhuman-Mail) | 受信箱を優先度や相手で分け、各見出しに会話の総数を添える。 | 総数を未読数と誤認しうる。行の右端には未読件数だけを出す。 |
| [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/sidebars)・公開指針 | サイドバーで主要な場所を行き来できる。階層は原則2段までとし、非表示も検討するよう勧める。 | 一覧は本文の幅を使う。7件は1段で見渡せる構成を優先する。 |

## キーボードで移動する

| 製品と利用可否 | 解決した課題と仕組み | 代償と採否 |
| --- | --- | --- |
| [Raycast](https://manual.raycast.com/command-aliases-and-hotkeys)・[Mac 版あり](https://www.raycast.com/new) | コマンドを短い別名で呼び出すか、どのアプリからでもキーで実行できる。 | グローバルキーは他アプリと競合する。数字の割り当ては Multichat 内に限る。 |
| [Alfred](https://www.alfredapp.com/help/getting-started/cheatsheet/)・Mac 版あり | `?hotkeys` で設定済みのキーを調べられる。 | 確認用の操作を覚える必要がある。キーを調べる場所は既存の「サービス」メニューと各行に絞る。 |
| [Linear](https://linear.app/docs/search)・Mac 版あり | 検索を開くだけで最近見た課題に戻れる。 | 履歴順ではキーと移動先の対応が変わる。一覧を履歴順に並べ替えない。 |
| [Things 3](https://culturedcode.com/things/support/articles/2803584/)・Mac 版あり | 文字を打つと Quick Find が開き、リスト名で移動できる。 | チャット本文や日本語の変換中の入力を奪いかねない。文字入力での自動起動は見送る。 |
| [Discord](https://support.discord.com/hc/en-us/articles/115000070311-Quick-Switcher)・Mac で利用可 | ⌘K でチャンネル、DM、サーバーを検索して移動する。 | 同じキーを全体検索に使うと Discord や Slack の操作と衝突する。⌘K は各サービスに渡す。 |

## 未確認の点

実サービスへのログインや実機操作は行っていない。7件の内訳、別名とキーが狭い幅でも読めるか、Web 版でのキーの競合は未確認。常駐時のメモリ、切替時間、通知漏れ、公式アプリとの未読数の一致は[合格基準](../brief.md#3-合格基準)に沿って実測する必要がある。
