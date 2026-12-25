'use strict'
// スクロールの滑らかさ。前に出ているページを同じ速さで上下に送り、合成が画面に出せたコマと、落としたコマを数える。
// 使った CPU の時間も、プロセスの種類ごとに残す。
const fs = require('node:fs')
const count = (events) => {
  const frames = events.filter((e) => e.name === 'PipelineReporter' && 'bB'.includes(e.ph)).map((e) => e.args.frame_reporter).filter(Boolean)
  const shown = frames.filter((f) => f.state.startsWith('STATE_PRESENTED') && f.scroll_state === 'SCROLL_COMPOSITOR_THREAD')
  return { shown: shown.length, dropped: frames.filter((f) => f.state === 'STATE_DROPPED').length, incomplete: shown.filter((f) => f.checkerboarded_needs_raster || f.checkerboarded_needs_record).length }
}
module.exports = async ({ services, config, sleep, log, js, electron: { app } }) => {
  const [svc] = services
  const d = svc.view.webContents.debugger
  if (!d.isAttached()) d.attach()
  const events = []
  let finished
  d.on('message', (_e, method, params) => {
    if (method === 'Tracing.dataCollected') events.push(...params.value)
    if (method === 'Tracing.tracingComplete') finished()
  })
  const cpu = () => app.getAppMetrics().reduce((sum, m) => ({ ...sum, [m.type]: (sum[m.type] ?? 0) + m.cpu.cumulativeCPUUsage }), {})
  await sleep(5000)
  const size = await js(svc, '({ width: innerWidth, height: innerHeight, at: main.scrollTop, all: main.scrollHeight })')
  for (const speed of [1000, 8000]) {
    events.length = 0
    const done = new Promise((r) => { finished = r })
    await d.sendCommand('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['cc', 'benchmark', 'input', 'viz'], excludedCategories: ['*'] } })
    const before = cpu()
    const start = Date.now()
    for (let lap = 0; lap < 4; lap++) {
      const yDistance = (lap % 2 ? -1 : 1) * speed * 3 // 3 秒ぶん。最初は上へ
      await d.sendCommand('Input.synthesizeScrollGesture', { x: Math.round(size.width * 0.6), y: Math.round(size.height / 2), yDistance, speed, gestureSourceType: 'mouse', preventFling: true })
    }
    const seconds = (Date.now() - start) / 1000
    const after = cpu()
    await d.sendCommand('Tracing.end')
    await done
    fs.writeFileSync(`${config.out}/scroll-${speed}.json`, JSON.stringify(events))
    log('scrolled', { speed, seconds, ...count(events), size, end: await js(svc, 'main.scrollTop'), cpu: Object.fromEntries(Object.keys(after).map((k) => [k, +(after[k] - (before[k] ?? 0)).toFixed(2)])), events: events.length })
  }
}
