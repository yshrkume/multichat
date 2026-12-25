'use strict'
// 項目1と8。1回目は印を書き、2回目以降は読むだけ。
const fs = require('node:fs')
const path = require('node:path')
const { js, loaded } = require('./lib')
exports.main = async ({ services, config, electron: { app } }) => {
  const flag = path.join(config.dataDir, 'marked')
  const first = !fs.existsSync(flag)
  const marks = {}
  for (const s of services) {
    await loaded(s)
    marks[s.id] = await js(s, `mark(${first ? JSON.stringify(`${s.id}-value`) : ''})`)
    await s.session.cookies.flushStore()
  }
  fs.writeFileSync(flag, '1')
  return {
    first, marks,
    pids: Object.fromEntries(services.map((s) => [s.id, s.view.webContents.getOSProcessId()])),
    processes: app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.serviceName ?? m.name, sandboxed: m.sandboxed })),
    ua: services[0].view.webContents.getUserAgent(),
    versions: { electron: process.versions.electron, chrome: process.versions.chrome }
  }
}
