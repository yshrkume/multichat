'use strict'
// GPU のプロセスだけを見る。設定が本当に効いたかを、Electron の報告と一緒に残す。
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
module.exports = async ({ sleep, snapshot, log, config, electron: { app } }) => {
  await sleep(20000)
  await snapshot('0-idle')
  const gpu = app.getAppMetrics().find((m) => m.type === 'GPU')
  fs.writeFileSync(`${config.out}/gpu.vmmap.txt`, execFileSync('/usr/bin/vmmap', [String(gpu.pid)], { encoding: 'utf8', maxBuffer: 1 << 28 }))
  log('gpu', { status: app.getGPUFeatureStatus() })
}
