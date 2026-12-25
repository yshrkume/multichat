'use strict'
// 隠れたサービスのメモリを減らす案。config.memory に書いたものだけが動く。秒で指定する。
//   trim: 隠れてからこの秒数で、描画プロセスに GC とキャッシュの破棄をさせる
//     隠れている間に通知か未読が来るか、読み直されたら、この秒数のあとでもう一度やる
//   gpu: trim のあと、本体と GPU とネットワークのプロセスにもキャッシュを捨てさせる
//   detach: 隠した View を窓から外す
//   layout: true なら、trim のときにレイアウトも捨てさせる。次に見せるか、ページが寸法を読むまで作り直さない
//   freeze: { after, every, awake } after 秒で凍結し、every 秒ごとに awake 秒だけ解く
//   keep: 常駐させるサービスの id。ほかは discard 秒で破棄する
//   wake: { every, awake } 破棄したサービスを every 秒ごとに裏で開き、読み込みのあと awake 秒で破棄する
module.exports = (ctx, options) => {
  if (!options) return { hidden() {}, shown() {}, start() {}, touched() {} }
  const { log, services, open, discard, current, notify } = ctx
  const timers = new Map(services.map((s) => [s, new Set()]))
  const after = (svc, seconds, run) => {
    const id = setTimeout(() => { timers.get(svc).delete(id); run() }, seconds * 1000)
    timers.get(svc).add(id)
    return id
  }
  const nextTrim = new Map()
  function trimLater(svc) {
    clearTimeout(nextTrim.get(svc))
    timers.get(svc).delete(nextTrim.get(svc)) // 残すと、隠れたまま通知が来るたびに増える
    nextTrim.set(svc, after(svc, options.trim, () => trim(svc)))
  }
  const sleep = (seconds) => new Promise((r) => setTimeout(r, seconds * 1000))
  const failed = (what, svc) => (error) => log('memory-failed', { service: svc.id, what, error: String(error) })
  const cdp = (svc, method, params) => {
    const d = svc.view.webContents.debugger // 本体の中だけでつながる。ポートは開かない
    if (!d.isAttached()) d.attach()
    return d.sendCommand(method, params)
  }

  function trim(svc) {
    if (!svc.view) return
    for (const frame of svc.view.webContents.mainFrame.framesInSubtree) frame.send('trim', Boolean(options.layout))
    if (options.gpu) after(svc, 1, () => pressure(svc))
  }
  // macOS の Chromium は、この通知を描画プロセスには回さない。描画プロセスは trim で別に頼む。
  const pressure = (svc) => cdp(svc, 'Memory.simulatePressureNotification', { level: 'critical' })
    .then(() => { if (!options.freeze) svc.view?.webContents.debugger.detach() }).catch(failed('pressure', svc))

  const lifecycle = (svc, state) => cdp(svc, 'Page.setWebLifecycleState', { state })
    .then(() => log('lifecycle', { service: svc.id, state })).catch(failed('lifecycle', svc))
  function freeze(svc) {
    lifecycle(svc, 'frozen')
    if (options.freeze.every) after(svc, options.freeze.every, () => { lifecycle(svc, 'active'); after(svc, options.freeze.awake, () => freeze(svc)) })
  }

  function drop(svc) {
    log('discard', { service: svc.id })
    discard(svc)
  }
  const kept = (svc) => !options.keep || options.keep.includes(svc.id)

  // 1つずつ起こす。並べて開くと、その間だけメモリが増えるため。
  async function wakeAll() {
    for (;;) {
      await sleep(options.wake.every)
      for (const svc of services.filter((s) => !kept(s))) {
        if (svc.view) continue
        const before = ctx.unreadOf(svc)
        open(svc)
        await new Promise((done) => { for (const e of ['did-stop-loading', 'destroyed']) svc.view.webContents.once(e, done) })
        await sleep(options.wake.awake)
        const unread = ctx.unreadOf(svc)
        log('woke', { service: svc.id, before, unread })
        if (unread > before) notify(svc, unread)
        if (svc.view && svc !== current()) drop(svc)
      }
    }
  }

  return {
    start() { if (options.wake) wakeAll() },
    touched(svc) { if (options.trim !== undefined && svc.view && svc !== current()) trimLater(svc) },
    hidden(svc) {
      if (!kept(svc)) return after(svc, options.discard ?? 0, () => drop(svc))
      if (options.detach) ctx.win.contentView.removeChildView(svc.view)
      if (options.trim !== undefined) trimLater(svc)
      if (options.freeze) after(svc, options.freeze.after, () => freeze(svc))
    },
    shown(svc) {
      for (const id of timers.get(svc)) clearTimeout(id)
      timers.get(svc).clear()
      if (!svc.view) return
      if (options.freeze) lifecycle(svc, 'active')
    }
  }
}
