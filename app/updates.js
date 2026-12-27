'use strict'

const { app, autoUpdater } = require('electron')
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { bundleId } = require('./package.json')

// release/run publish が、公開する ZIP と一緒に置く。
const FEED = 'https://github.com/yshrkume/multichat/releases/latest/download/update.json'

// 新しい版があれば裏でダウンロードし、署名を確かめて ready に版を渡す。次に終了したとき、macOS 側の部品が入れ替える。
module.exports = function updates(ready) {
  const bundle = path.resolve(app.getPath('exe'), '../../..')
  // 書き込めない場所では、ダウンロードのたびに管理者のパスワードを聞かれる。
  try {
    for (const target of [bundle, path.dirname(bundle)]) fs.accessSync(target, fs.constants.W_OK)
  } catch {
    return
  }
  const check = () => autoUpdater.checkForUpdates()
  const timer = setInterval(check, 6 * 3600000)
  autoUpdater.on('error', error => console.error('Update failed:', error.message)) // 次の確認でやり直す。
  autoUpdater.on('update-downloaded', (_event, _notes, version) => {
    clearInterval(timer)
    // このアプリが保存するものには検疫印が付く。新しい版は署名を確かめ終えたので、開くときに macOS が聞かないよう外す。
    const staged = path.join(app.getPath('home'), 'Library/Caches', bundleId + '.ShipIt')
    execFile('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', staged], () => ready(version))
  })
  autoUpdater.setFeedURL({ url: FEED, serverType: 'json' })
  check()
}
