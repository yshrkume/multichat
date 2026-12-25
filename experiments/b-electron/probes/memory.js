'use strict'
// 項目7。設定の候補が効いているかと、footprint が動く向きだけを見る。正式な数値は bench/ で測る。
const { execFileSync } = require('node:child_process')
const { js, sleep } = require('./lib')
exports.main = async ({ services, config, log, electron: { app } }) => {
  await sleep((config.seconds ?? 60) * 1000)
  const metrics = app.getAppMetrics()
  const raw = execFileSync('/usr/bin/python3', ['-I', `${__dirname}/footprint.py`, ...metrics.map((m) => String(m.pid))], { encoding: 'utf8' })
  const mb = JSON.parse(raw)
  const pages = {}
  for (const s of services) {
    pages[s.id] = s.view && { pid: s.view.webContents.getOSProcessId(), ...(await js(s, `({ url: location.origin, heapLimitMB: Math.round(performance.memory.jsHeapSizeLimit / 1048576), usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), wasm: typeof WebAssembly, spell: document.documentElement.spellcheck })`).catch(String)) }
  }
  log('memory', {
    total: +Object.values(mb).reduce((a, b) => a + b, 0).toFixed(1),
    processes: metrics.map((m) => ({ type: m.type, name: m.serviceName, pid: m.pid, mb: mb[m.pid] })).sort((a, b) => b.mb - a.mb),
    pages
  })
}
