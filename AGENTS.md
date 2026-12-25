# AGENTS.md

日本語でやり取りする。仕様と合格基準は [docs/brief.md](docs/brief.md)。基準の数値は変えない。

- 変更は worktree と PR で進め、必須チェック `ci` が通ったら squash でマージする。引き渡す前に `scripts/check` を通す。
- 件名は Conventional Commits（`feat(scope): ...`）にする。
- 対象は現在の macOS と Apple Silicon だけ。古い環境への互換は要らない。
- 画面に出る動きは、実際のアプリを操作して確かめる。CI の runner には GUI セッションも署名鍵もないので、CI の合格はその証拠にならない。
- 重いビルドとテストは `scripts/machine-lock build --`、計測と画面操作は `scripts/machine-lock measure --` の下で動かす。計測と試作の共通条件は [docs/prototypes.md](docs/prototypes.md)。
- 検証や試作には専用の bundle identifier とデータフォルダを使う。持ち主が使っている Ferdium、Chrome、Discord の設定やプロファイルを変えない。終了させるのは自分が起動したプロセスだけにする。
- パスワード、Cookie、トークンを読み出さない。ログイン後の画面には他人のメッセージが映る。生の画面とログは `evidence/raw/`（git 対象外）に置き、中身を確かめた要約だけをコミットする。
- 自動レビュー（`claude[bot]`）の指摘は最新の head で確かめてから、直すか、反証を示して退ける。
