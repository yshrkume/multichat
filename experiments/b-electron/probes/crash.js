'use strict'
// 項目4。描画、GPU、Network Service のプロセスを落とし、戻り方と巻き添えを見る。
const { js, loaded, sleep, until } = require('./lib')
exports.main = async ({ services, log, electron: { app } }) => {
  for (const s of services) await loaded(s)
  const state = async () => Object.fromEntries(await Promise.all(services.map(async (s) => [s.id, { pid: s.view.webContents.getOSProcessId(), born: await js(s, 'performance.timeOrigin').catch(() => null), ws: await js(s, 'count.interval').catch(() => null) }])))
  const pidOf = (pred) => app.getAppMetrics().find(pred)?.pid
  const out = {}
  const step = async (label, act, check) => {
    const before = await state()
    const t = Date.now()
    log('kill', { label })
    act()
    await sleep(300)
    await check()
    const ms = Date.now() - t
    await sleep(3000)
    out[label] = { ms, before, after: await state() }
  }
  const [front, back] = services
  const mine = new Set(app.getAppMetrics().map((m) => m.pid))
  const kill = (pid) => { if (!mine.has(pid) && !app.getAppMetrics().some((m) => m.pid === pid)) throw new Error(`not mine: ${pid}`); process.kill(pid, 'SIGKILL') }
  await step('裏の描画 SIGKILL', () => kill(back.view.webContents.getOSProcessId()), () => loaded(back))
  await step('表の描画 SIGKILL', () => kill(front.view.webContents.getOSProcessId()), () => loaded(front))
  await step('表の描画 クラッシュ', () => front.view.webContents.forcefullyCrashRenderer(), () => loaded(front))
  const gpu = pidOf((m) => m.type === 'GPU')
  await step('GPU SIGKILL', () => kill(gpu), () => until(() => { const p = pidOf((m) => m.type === 'GPU'); return p && p !== gpu }))
  const net = pidOf((m) => m.serviceName === 'network.mojom.NetworkService')
  await step('Network Service SIGKILL', () => kill(net), () => until(() => { const p = pidOf((m) => m.serviceName === 'network.mojom.NetworkService'); return p && p !== net }))
  const paint = await front.view.webContents.capturePage()
  out.painted = { empty: paint.isEmpty(), band: [...paint.toBitmap().subarray(40 * 4, 40 * 4 + 4)] }
  return out
}
