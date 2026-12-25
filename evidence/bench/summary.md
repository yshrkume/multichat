# 計測の道具が正しいことの証拠

2026-12-25 に、Mac mini（M4 Pro、macOS 27.0.1、1920×1080、60Hz）で確かめた。
相手は `bench/targets` の小さなアプリ2つ。WKWebView の `minwk` と、公式の Electron 45.8.2（Chromium 156）を使う `electron`。

方式を比べる数値はここにはない。正式な比較は macOS を 27.3.1 に上げてから取る。
この日の 14:14 より前は、関係のない mysqld が 1コアを使い切っていた。13:35 から 14:46 には共有ピッカーが画面を覆う時間帯があった。その間に取った時間と CPU の値は使っていない。

生の記録は `evidence/raw/bench/<名前>/`（git 対象外）にある。表の「記録」はその名前を指す。

## 結果

| 確かめたこと | 結果 | 記録 |
|---|---|---|
| エンジンのプロセスの数え漏れ | 両アプリ3回ずつで 0 | `leakcheck` |
| ほかのアプリの子の取り込み | 0。ほかのアプリの WebKit と Chromium の子が 16〜28 個、同じ実行ファイルの2つ目のコピー（5ページ）が動いている間に測った | `leakcheck` |
| `/usr/bin/footprint` との差 | 27 回の最大で 0.05% | `selftest-picker` ほか |
| 帯での判定と、本文の画素での判定の差 | 切替 71 回すべてで同じフレーム | `first`、`20261225-112739` ほか |
| キーが効かない対象 | 切替は値なし。メモリは測れる | `selftest-picker` |
| 途中で終わる対象 | そのあとの4項目がすべて値なし | `selftest-picker` |
| 通知の届かない対象 | 10 通中 8 通を失敗と数え、p50 も p95 も値なし | `selftest-picker` |
| 実際の窓の並びでの、隠れの判定 | 一番手前の窓だけを通し、残りの5アプリを理由付きで拒んだ | `live-windows` |
| 1コアを使うプロセスの発見 | 使用率 50% 以上として見つかる。眠っているプロセスは 10% 未満 | `bench/tests/test_probe.py` |

`minwk` のプロセスは 10 個あり、親子関係で見つかるのは本体だけだった。残り9個は responsible pid でしか見つからない。`electron` は 9 個のうち1個だけがそうだった。

## 未検証

次は画面が要るので、まだ確かめていない。`bench/selftest disturbed faults` で取る。

- 計測中に窓を重ねたとき、別のアプリが手前に来たとき、1コアを使うプロセスがいるときに、値が出ないこと
- 100MB、CPU 30%、切替 200ms、通知 300ms、起動 500ms の負荷と遅れを入れたとき、値がその分だけ動くこと
- WindowServer と計測の道具自身が、計測中に使う CPU

## 測れる細かさ

- 画面は 60Hz なので、切替と起動の分解能は 16.7ms。
- 終わりの時刻に使う `displayTime` は、画面の書き換え時刻から 0.52〜0.55ms ずれていた。フレームが道具に届くのは、その時刻より 7〜12ms 前だった。取り込みの遅れは値に入らない。
- キーを送ってから `minwk` と `electron` がショートカットを受け取るまでは 1〜4ms だった。この分は切替の値に入る。

## 試作に関わる発見

- WKWebView は、一度も表示していないページの JavaScript を既定で止める。10 通中 8 通の通知が出なかった。`WKPreferences.inactiveSchedulingPolicy` を `.none` にすると 0 になった。
- `ServiceWorkerRegistration.showNotification()` は、ページから呼んでも Service Worker の中で呼んでも、素の Electron と WKWebView では1通も macOS に届かない（5通ずつ）。Electron は呼び出しが成功を返し、WKWebView は `TypeError` を返す。
