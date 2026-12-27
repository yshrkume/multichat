# Multichat の更新と配布

macOS 27 の Apple Silicon、Node.js 26 と npm、Python 3、Xcode 26 以降、キーチェーンの Developer ID Application 証明書を使う。リポジトリのルートから実行する。同じ作業ツリーで配布コマンドを重ねない。各コマンドの `--dry-run` は変更、署名、公証送信を行わない。

## 更新と脆弱性を検出する

GitHub Actions の [Release audit](../.github/workflows/release-audit.yml) は毎日 8 時 17 分（日本時間）に実行を予約している。Actions から手動でも実行できる。手元で同じ結果を確認するには次の二つを実行する。

```sh
release/run check-update
(cd release && npm audit --package-lock-only --include=dev --ignore-scripts --audit-level=low)
```

`check-update` は Electron の最新安定版と固定版の差、同じ版の arm64 用 SHA-256 の不一致、取得失敗をエラーにする。版が違えば下の手順で更新する。照合できない場合は配布元と通信状況を調べる。npm の監査は配布ツールの間接依存も含む。指摘があれば修正版を確認し、依存とロックファイルを更新して再監査する。どちらもファイルを自動更新しない。

必須チェック `ci` と手元の `scripts/check` では外部への照会を行わない。固定値と依存の整合性を確認し、一時フォルダ内の模擬アプリで交換と復旧を試す。署名、公証、画面操作は別途確認する。

## Electron を更新して検証する

```sh
release/run update --dry-run
release/run update
scripts/check
```

`update` は npm の Electron の latest と公式 GitHub Releases の SHASUMS256.txt を取得する。arm64 の zip を SHA-256 で照合し、検証版のビルドと署名検証に成功したら [electron.json](../release/electron.json) を更新する。差分をアプリの変更と一緒にレビューする。固定版を再ビルドするときは `release/run build --verify` を使う。zip は `release/dist/` にキャッシュする。ビルドツールは毎回 npm ci でロックファイルから復元する。

| 用途 | 出力 | bundle identifier | 既定のデータフォルダ名 |
|---|---|---|---|
| 検証 | `release/dist/Multichat Verify.app` | `com.yshrkume.multichat.verify` | `Multichat Verify` |
| 製品 | `release/dist/Multichat.app` | `com.yshrkume.multichat` | `Multichat` |

アイコンは両方とも [release/icon.icon](../release/icon.icon) から作る。標準、ダーク、色合い、透明の表示は macOS が描き分ける。編集には Xcode に付属する Icon Composer を使う。`release/icon.icns` はその書き出しで、新しい形式を読めないソフト向けに同梱する。

どちらの版も asar の整合性検証、Cookie 暗号化、hardened runtime を有効にし、署名を `codesign --verify --deep --strict` で検査する。検証版はコピーした package.json の name と productName も分ける。画面の動きは `scripts/verify-app` で、模擬サービスにつないだ検証版を起動して終了まで確かめる。自動更新は `scripts/verify-update` で、検証版の古い版が新しい版に入れ替わって開き直すことと、古い版には戻らないことを確かめる。Electron を更新したら両方を動かす。自動更新が壊れた版を配ると、その後の版が届かない。

## 製品版を公証する

```sh
release/run build
release/run notarize --dry-run
release/run notarize
release/run assess
```

公証の前に `xcrun notarytool store-credentials` で登録したプロファイル名を環境変数 `NOTARY_PROFILE` に指定しておく。秘密はコマンドやリポジトリに書かない。`notarize` は同梱した Electron が最新安定版であることを確認し、Apple に製品版を送信する。Accepted のときだけチケットを添付し、`stapler validate`、署名、`spctl --assess --type execute` を確認する。`assess` は送信せず手元の製品版を再検査する。

## 公開する

`app/package.json` の版を上げる変更を main に入れ、上の手順で公証してから行う。`gh` にログインしておく。

```sh
release/run publish --dry-run
release/run publish
```

`publish` は、ビルドしたアプリの中身とアプリのコードが origin/main と同じことと、アプリの権限、fuse、検疫の設定を確かめる。公証済みのアプリを ZIP にし、`unzip` で展開したものの署名と公証を検査する。続けて origin/main に `v<版>` のタグを付けて GitHub Releases に出し、[cask](../Casks/multichat.rb) の版と SHA-256 を書き換える。リリースには、インストール済みのアプリが自動更新のために読む `update.json` も置く。公開すると、0.8.0 以降を使っている全員に届く。途中で止まったら、もう一度実行すると続きから進む。`--dry-run` は ZIP の検査までで止まる。

最後に cask の変更を PR で main に入れる。cask が変わる PR では、CI が macOS 27 の新しい環境で `scripts/check-cask` を動かし、Homebrew でのインストール、起動、入れ直し、前の版からの更新、削除を試す。リリースの説明は GitHub で直す。

## インストールと復旧

Multichat を終了してから、`/Applications` に書き込めるアカウントで行う。

```sh
release/run install --dry-run
release/run install
```

インストール時にも npm に最新安定版を照会する。署名と公証を確認してから `/Applications/Multichat.app` に配置する。既存のアプリと署名チームが違う場合や、既存のアプリが公証の検査に通らない場合は中止する。退避フォルダはインストールしたユーザー専用（権限 700）で、交換中はほかの作業ツリーからのインストールと復旧を受け付けない。

同一ボリューム上で交換し、配置後の検査に失敗したら元に戻す。元に戻す操作も失敗した場合は、表示された場所の旧版を消さずに配置先と両方の署名を確認する。通常の更新に成功すると直前の版が `/Applications/.Multichat-rollback/Multichat.app` に残る。同じ署名の再インストールでは退避版を上書きしない。

起動後に問題があれば、先に GitHub で前のリリースを「latest」にする。問題のある版がほかの Mac へ届くのを止め、戻したアプリが自動更新でまた新しくなるのも防ぐ。それから終了して `release/run rollback --dry-run` で確認し、`release/run rollback` で退避版と交換する。復旧時は npm に照会しない。初回のインストールには退避版がない。復旧するのはアプリ本体だけで、ユーザーデータは読み書きしない。新しいエンジンが変更したデータ形式までは戻せない。
