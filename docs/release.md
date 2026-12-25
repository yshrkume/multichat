# Multichat の更新と配布

macOS 27 の Apple Silicon、Node.js 26 と npm、Python 3、Xcode のコマンドラインツール、キーチェーンの Developer ID Application 証明書を使う。リポジトリのルートから実行する。`release/run` は自分で `scripts/machine-lock build --` を取る。同じ作業ツリーで配布コマンドを重ねない。各コマンドの `--dry-run` は変更、署名、公証送信を行わない。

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

`release/icon.icns` があれば両方に使う。どちらも asar の整合性検証、Cookie 暗号化、hardened runtime を有効にし、署名を `codesign --verify --deep --strict` で検査する。検証版はコピーした package.json の name と productName も分ける。画面操作は [共通条件](prototypes.md) に従い、`scripts/machine-lock measure --` 内で検証版を起動して終了まで確認する。[合格基準](brief.md) の実測は署名検証と別に行う。

## 製品版を公証する

```sh
release/run build
release/run notarize --dry-run
release/run notarize
release/run assess
```

公証の前に `xcrun notarytool store-credentials` で登録したプロファイル名を環境変数 `NOTARY_PROFILE` に指定しておく。秘密はコマンドやリポジトリに書かない。`notarize` は同梱した Electron が最新安定版であることを確認し、Apple に製品版を送信する。Accepted のときだけチケットを添付し、`stapler validate`、署名、`spctl --assess --type execute` を確認する。配布用に添付後のアプリを圧縮し、`release/dist/Multichat-<提出ID>.zip` のパスと SHA-256 を表示する。`assess` は送信せず手元の製品版を再検査する。

## インストールと復旧

Multichat を終了してから、`/Applications` に書き込めるアカウントで行う。

```sh
release/run install --dry-run
release/run install
```

署名と公証を確認してから `/Applications/Multichat.app` に配置する。既存のアプリと署名チームが違えば中止する。更新は同一ボリューム上で交換し、配置後の検査に失敗したら元に戻す。成功時は直前の版を `/Applications/.Multichat-rollback/Multichat.app` に残す。同じ署名の再インストールでは退避版を上書きしない。

起動後に問題があれば終了して `release/run rollback` で退避版と交換する。初回のインストールには退避版がない。復旧するのはアプリ本体だけで、ユーザーデータは読み書きしない。新しいエンジンが変更したデータ形式までは戻せない。
