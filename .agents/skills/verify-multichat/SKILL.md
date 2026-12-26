---
name: verify-multichat
description: Multichat の署名済み macOS アプリを実際に操作し、切替、追加、未読、復旧、再起動を検証する。
---

リポジトリ直下で実行する。[検証項目](features/README.md) で対象と入口を選ぶ。

1. Apple Silicon のログイン済みデスクトップで `scripts/check` を通す。`node -v`、`npm -v`、`xcrun --find stapler`、`scripts/machine-lock status` を確認する。Developer ID 署名が必要。
2. `scripts/verify-app` を実行する。専用 ID の検証版を一時ディレクトリに作り、画面が空くまで待つ。実サービスへの HTTPS を検証版の中だけで模擬ページに置き換える。OS の既定ブラウザを開く直前で URL を照合する。
3. 表示された `evidence/raw/product/` 以下のフォルダで first.log と restore.log の PASS、rail.png と drawer.png の件数と順序を確認する。終了コードが非ゼロなら build.log と失敗した回のログを調べる。ログと画像はコミットしない。
4. 実サービスは [配布手順](../../../docs/release.md) で署名と公証を確認し、インストールした版を開く。本人が認証する。宛先の指定前にメッセージを送らない。実アカウントの画面や本文を収集しない。
5. 自動検証は検証版だけを終了し、一時データを破棄する。途中で止めた場合は自分が起動したパスと PID を照合してから終了する。証拠は残す。
