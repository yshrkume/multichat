'use strict'
// メモリの内訳を1回の起動で出す。中身の違うページを並べ、差で割り当てる。get-task-allow 付きの .app で動かす。
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { js, sleep } = require('../probes/lib')

exports.timeout = 560
exports.main = async (ctx) => {
  const { services, config, log, select, electron: { app, contentTracing } } = ctx
  const out = config.out
  const steps = require(config.steps)
  const cdp = async (svc, method, params) => {
    const d = svc.view.webContents.debugger
    if (!d.isAttached()) d.attach()
    return d.sendCommand(method, params)
  }
  async function snapshot(label, deep) {
    const metrics = app.getAppMetrics()
    const owner = Object.fromEntries(services.filter((s) => s.view).map((s) => [s.view.webContents.getOSProcessId(), s.id]))
    const rows = metrics.map((m) => ({ pid: m.pid, type: m.type, name: owner[m.pid] ?? m.serviceName ?? m.type }))
    const text = execFileSync('/usr/bin/footprint', ['-f', 'bytes', ...rows.flatMap((r) => ['-p', String(r.pid)])], { encoding: 'utf8', maxBuffer: 1 << 26 })
    fs.writeFileSync(path.join(out, `${label}.footprint.txt`), text)
    if (deep) {
      for (const r of rows) {
        try {
          fs.writeFileSync(path.join(out, `${label}.${r.name}.vmmap.txt`), execFileSync('/usr/bin/vmmap', ['-summary', String(r.pid)], { encoding: 'utf8', maxBuffer: 1 << 26 }))
        } catch (error) { log('vmmap-failed', { name: r.name, error: String(error).slice(0, 200) }) }
      }
      const pages = {}
      for (const s of services.filter((s) => s.view)) {
        await cdp(s, 'Performance.enable')
        const { metrics: perf } = await cdp(s, 'Performance.getMetrics')
        pages[s.id] = { heap: await cdp(s, 'Runtime.getHeapUsage'), dom: await cdp(s, 'Memory.getDOMCounters'), perf: Object.fromEntries(perf.map((m) => [m.name, m.value])) }
        s.view.webContents.debugger.detach()
      }
      fs.writeFileSync(path.join(out, `${label}.pages.json`), JSON.stringify(pages, null, 2))
    }
    fs.writeFileSync(path.join(out, `${label}.pids.json`), JSON.stringify(rows))
    log('snapshot', { label })
  }
  async function trace(label) {
    await contentTracing.startRecording({
      included_categories: ['disabled-by-default-memory-infra'], excluded_categories: ['*'],
      memory_dump_config: { triggers: [{ mode: 'detailed', periodic_interval_ms: 8000, type: 'periodic_interval' }] }
    })
    await sleep(12000)
    await contentTracing.stopRecording(path.join(out, `${label}.trace.json`))
    log('traced', { label })
  }
  while (services.some((s) => !s.view || s.view.webContents.isLoading())) await sleep(200)
  for (const s of [...services.slice(1), services[0], ...services.slice(1), services[0]]) { select(s); await sleep(1200) }
  await steps({ ...ctx, cdp, js, sleep, snapshot, trace, hidden: () => services.slice(1).filter((s) => s.view) })
  return 'done'
}
