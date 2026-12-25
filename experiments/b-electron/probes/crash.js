'use strict'
// 項目4。描画、GPU、Network Service のプロセスを落とし、戻り方と巻き添えを見る。
const { js, loaded, sleep, until, get } = require('./lib')
exports.main = async ({ services, log, electron: { app } }) => {
  for (const s of services) await loaded(s)
  const state = async () => Object.fromEntries(await Promise.all(services.map(async (s) => [s.id, { pid: s.view.webContents.getOSProcessId(), born: await js(s, 'performance.timeOrigin').catch(() => null) }])))
  // 1件ずつ送り、WebSocket が生きているか（つなぎ直したか）を見る。
  const received = async () => {
    const counts = () => Promise.all(services.map((s) => js(s, 'count.ws')))
    const was = await counts()
    for (const s of services) await get(new URL(s.url).port, `/send?service=${s.id}`)
    await sleep(500)
    return (await counts()).map((n, i) => n - was[i])
  }
  const pidOf = (pred) => app.getAppMetrics().find(pred)?.pid
  const out = {}
  // ms は、落としてから recovered() が成り立つまで。
  const step = async (label, act, recovered) => {
    const before = await state()
    const back = recovered()
    const t = Date.now()
    log('kill', { label })
    act()
    await back
    const ms = Date.now() - t
    await sleep(3000)
    out[label] = { ms, before, after: await state(), received: await received() }
  }
  const reloaded = (svc) => () => new Promise((r) => svc.view.webContents.once('did-finish-load', r))
  const replaced = (pred, old) => () => until(() => { const p = pidOf(pred); return p && p !== old }, 20000, 10)
  const [front, back] = services
  const mine = new Set(app.getAppMetrics().map((m) => m.pid))
  const kill = (pid) => { if (!mine.has(pid) && !app.getAppMetrics().some((m) => m.pid === pid)) throw new Error(`not mine: ${pid}`); process.kill(pid, 'SIGKILL') }
  await step('裏の描画 SIGKILL', () => kill(back.view.webContents.getOSProcessId()), reloaded(back))
  await step('表の描画 SIGKILL', () => kill(front.view.webContents.getOSProcessId()), reloaded(front))
  await step('表の描画 クラッシュ', () => front.view.webContents.forcefullyCrashRenderer(), reloaded(front))
  const isGpu = (m) => m.type === 'GPU'
  const isNet = (m) => m.serviceName === 'network.mojom.NetworkService'
  const [gpu, net] = [pidOf(isGpu), pidOf(isNet)]
  await step('GPU SIGKILL', () => kill(gpu), replaced(isGpu, gpu))
  await step('Network Service SIGKILL', () => kill(net), replaced(isNet, net))
  const paint = await front.view.webContents.capturePage()
  out.painted = { empty: paint.isEmpty(), band: [...paint.toBitmap().subarray(40 * 4, 40 * 4 + 4)] }
  return out
}
