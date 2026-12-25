// 本番と同じ形（asar、fuse、hardened runtime、Developer ID 署名）の .app を作る。
//   scripts/machine-lock build -- node experiments/b-electron/build.mjs
// Electron の zip は、公式リリースの SHASUMS256.txt と照合したものを ZIP_DIR に置いておく。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { flipFuses, FuseV1Options as F, FuseVersion } from '@electron/fuses'
import { sign } from '@electron/osx-sign'
import { packager } from '@electron/packager'

const ELECTRON = process.env.ELECTRON_VERSION ?? '45.8.2'
// アプリ名はキーチェーンの項目名にもなる。本物のログインに使う .app は、別の名前で作って鍵を分ける。
const NAME = process.env.APP_NAME ?? 'multichat-proto-b'
const ZIP_DIR = process.env.ZIP_DIR ?? path.join(homedir(), 'multichat-lab/b/dist')
const OUT = process.env.OUT ?? path.join(homedir(), 'multichat-lab/b/build')
const COOKIE_ENCRYPTION = process.env.COOKIE_ENCRYPTION !== '0'
const ENTITLEMENTS = process.env.ENTITLEMENTS // vmmap で中を見るときだけ memory/diagnose.plist を渡す
// 診断用の権限が付くと、同じユーザーのほかのプロセスが中のメモリを読める。本物のログインを入れる .app には付けない。
if (ENTITLEMENTS && NAME !== 'multichat-proto-b') throw new Error('ENTITLEMENTS は、テストページだけを開く multichat-proto-b にしか使えない')
const here = import.meta.dirname

const zip = `electron-v${ELECTRON}-darwin-arm64.zip`
const expected = readFileSync(path.join(ZIP_DIR, 'SHASUMS256.txt'), 'utf8').split('\n').find((l) => l.endsWith(`*${zip}`))?.split(' ')[0]
const actual = createHash('sha256').update(readFileSync(path.join(ZIP_DIR, zip))).digest('hex')
if (actual !== expected) throw new Error(`${zip}: sha256 ${actual} != ${expected}`)

const [dir] = await packager({
  dir: path.join(here, 'app'), out: OUT, overwrite: true, quiet: true,
  name: NAME, appBundleId: `dev.yshrkume.${NAME.replace('-', '.')}`, appVersion: process.env.APP_VERSION ?? '0.0.1',
  platform: 'darwin', arch: 'arm64', electronVersion: ELECTRON, electronZipDir: ZIP_DIR, asar: true,
  afterCopy: [({ buildPath }) => { // app.getName() は package.json の名前を使う
    const file = path.join(buildPath, 'package.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), name: NAME, productName: NAME }, null, 2))
  }],
  protocols: [{ name: NAME, schemes: [NAME] }],
  extendInfo: {
    LSMinimumSystemVersion: '27.0',
    NSMicrophoneUsageDescription: '通話の試験に使います。',
    NSCameraUsageDescription: '通話の試験に使います。'
  }
})
const app = path.join(dir, `${NAME}.app`)

await flipFuses(app, {
  version: FuseVersion.V1,
  [F.RunAsNode]: false,
  [F.EnableCookieEncryption]: COOKIE_ENCRYPTION,
  [F.EnableNodeOptionsEnvironmentVariable]: false,
  [F.EnableNodeCliInspectArguments]: false,
  [F.EnableEmbeddedAsarIntegrityValidation]: true,
  [F.OnlyLoadAppFromAsar]: true,
  [F.GrantFileProtocolExtraPrivileges]: false
})
await sign({
  app, identity: 'Developer ID Application: Yasuhiro Kume (PA6YASKM84)',
  optionsForFile: () => ({ hardenedRuntime: true, entitlements: ENTITLEMENTS ?? path.join(here, 'entitlements.plist') })
})
execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
console.log(app)
