# サービス一覧

## Sub-features
選択、追加、並べ替え、再起動時の復元。

## How to get to it (user POV)
左の一覧で Gmail を選ぶ。「サービスを追加」で Gmail を増やし、「並べ替え」で一つ上げる。⌘数字でも選ぶ。

## Driving it with scripts/verify-app
最初の5件のプロセスと保存領域が別で、6件に増えた後も分離されることを確認する。再起動後は order.json と順番が一致し、5番目を選択している。

## Gotchas
同じサービスの追加は別アカウント用。実ログインの維持は本人が認証した版で再起動して確かめる。
