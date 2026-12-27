// release/run が照合した Electron と、依存のない app/ だけを配布する。
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import path from 'node:path'
import { flipFuses, getCurrentFuseWire, FuseState, FuseV1Options as F, FuseVersion } from '@electron/fuses'
import { sign } from '@electron/osx-sign'
import { packager } from '@electron/packager'

const [out, electronVersion, name, appBundleId] = process.argv.slice(2)
const here = import.meta.dirname
const [dir] = await packager({
  dir: path.resolve(here, '../app'), out, name, appBundleId,
  platform: 'darwin', arch: 'arm64', electronVersion, electronZipDir: path.join(here, 'dist'),
  icon: path.join(here, 'icon.icon'), quiet: true, asar: true, prune: false,
  afterCopy: [({ buildPath }) => {
    // Electron の保存先とキーチェーンの項目名も検証用に分ける。
    const file = path.join(buildPath, 'package.json')
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    if (appBundleId.endsWith('.verify')) pkg.name = 'multichat-verify'
    pkg.productName = name
    pkg.bundleId = appBundleId
    writeFileSync(file, JSON.stringify(pkg))
  }],
  extendInfo: {
    LSMinimumSystemVersion: '27.0',
    // Electron は保存したファイルに検疫印を付けない。印がないと、開くときに Gatekeeper が確認しない。
    LSFileQuarantineEnabled: true,
    // 署名の正しい古い版を配られても、自動更新で戻らない。
    ElectronSquirrelPreventDowngrades: true,
    NSMicrophoneUsageDescription: '音声通話でマイクを使います。',
    NSCameraUsageDescription: 'ビデオ通話でカメラを使います。'
  }
})
const app = path.join(dir, name + '.app')
for (const file of ['LICENSE', 'LICENSES.chromium.html']) {
  copyFileSync(path.join(dir, file), path.join(app, 'Contents/Resources', file))
}
const fuses = {
  [F.RunAsNode]: false,
  [F.EnableCookieEncryption]: true,
  [F.EnableNodeOptionsEnvironmentVariable]: false,
  [F.EnableNodeCliInspectArguments]: false,
  [F.EnableEmbeddedAsarIntegrityValidation]: true,
  [F.OnlyLoadAppFromAsar]: true,
  [F.GrantFileProtocolExtraPrivileges]: false
}
await flipFuses(app, { version: FuseVersion.V1, ...fuses })
const wire = await getCurrentFuseWire(app)
for (const [key, enabled] of Object.entries(fuses)) {
  if (wire[key] !== (enabled ? FuseState.ENABLE : FuseState.DISABLE)) throw Error(F[key])
}

try {
  await sign({
    app, preEmbedProvisioningProfile: false,
    optionsForFile: () => ({ hardenedRuntime: true, entitlements: path.join(here, 'entitlements.plist') })
  })
} catch {
  // osx-sign の例外に証明書の識別情報が含まれる。
  throw Error('Developer ID Application 署名に失敗しました。キーチェーンとタイムスタンプ接続を確認してください。')
}
