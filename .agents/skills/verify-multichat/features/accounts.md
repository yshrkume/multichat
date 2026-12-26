# サービス一覧

## Sub-features
選択、追加、並べ替え、表示名、ミュート、幅、検索、ズーム、再起動時の復元。

## How to get to it (user POV)
左下から Gmail を追加し、並べ替えボタンかドラッグで5番目へ移動する。右クリックで「仕事用」と名付けて通知をミュートし、Slack を追加。幅を縮めて ⌥⌘K →「仕事」→ Enter で切り替える。⌘数字、Control+Tab、矢印キー、Esc も試す。

## Driving it with scripts/verify-app
初回5件と再起動後7件のセッションと PID が別で、order.json の順序、5番目の選択、名前、ミュートが残ることを確認する。通常幅216、縮小幅64。sidebar.png、dark.png、compact.png で選択・未読・ミュートとアイコンの重なりを見る。拡大が別の Gmail に波及しないことを確認する。

## Gotchas
検索中は並べ替えできない。自動検証は移動ボタンを使う。ドラッグ、日本語変換中のキー操作、実際のログイン維持は別に確認する。

## 最新の描画を測る
`bench/daily/run current` は署名した検証版を使い、7件、12件を順に測る。出力されたディレクトリを指定して `PYTHONPATH=bench python3 bench/daily/report.py RUN_DIRECTORY` を実行する。各30回の更新後の色を確認し、欠測、集計との違い、p95が100msを超える回を成功としない。競合とのメモリ比、実サービスの描画、通知は別に測る。
