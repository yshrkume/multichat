'use strict'
// 項目3。裏のページのタイマー、rAF、WebSocket を、隠し方と設定の組み合わせで比べる。
const { js, loaded, sleep, get } = require('./lib')
exports.main = async ({ services, config, log, win, electron: { app, BaseWindow } }) => {
  for (const s of services) await loaded(s)
  const front = services[0]
  const rest = services.slice(1)
  const watch = [front, ...rest]
  async function sample(label, secs = config.seconds ?? 10) {
    await sleep(1500)
    await Promise.all(watch.map((s) => js(s, 'Object.assign(count, { interval: 0, raf: 0, ws: 0, maxGap: 0 }); 1')))
    const t0 = Date.now()
    for (const s of watch) get(new URL(s.url).port, `/send?service=${s.id}&n=3&gap=1000`)
    await sleep(secs * 1000)
    const row = {}
    for (const s of watch) row[s.id] = await js(s, `({ ...count, visible: document.visibilityState, focus: document.hasFocus() })`)
    const dt = (Date.now() - t0) / 1000
    for (const r of Object.values(row)) { r.intervalPerSec = +(r.interval / dt).toFixed(1); r.rafPerSec = +(r.raf / dt).toFixed(1); r.maxGap = Math.round(r.maxGap); delete r.interval; delete r.raf }
    log('sample', { label, row })
  }
  const all = (fn) => rest.forEach((s) => fn(s))
  for (const throttle of config.throttling ?? [true, false]) {
    all((s) => s.view.webContents.setBackgroundThrottling(throttle))
    const p = `throttling=${throttle}`
    await sample(`${p} setVisible(false)`)
    all((s) => { win.contentView.removeChildView(s.view); s.view.setVisible(true) })
    await sample(`${p} 外す`)
    all((s) => win.contentView.addChildView(s.view, 0))
    await sample(`${p} 重ねて下に置く`)
    all((s) => s.view.setVisible(false))
    win.minimize(); await sample(`${p} setVisible(false) + 窓を最小化`); win.restore()
    await sleep(1500)
    const b = win.getBounds() // 角丸の隙間が残ると隠れたと見なされないので、ひと回り大きくする
    const cover = new BaseWindow({ x: b.x - 40, y: b.y - 40, width: b.width + 80, height: b.height + 80, frame: false, roundedCorners: false, backgroundColor: '#222', alwaysOnTop: true })
    await sample(`${p} setVisible(false) + 窓を別の窓で覆う`)
    cover.close()
    app.hide(); await sample(`${p} setVisible(false) + アプリを隠す`); app.show()
    await sleep(1000)
  }
}
