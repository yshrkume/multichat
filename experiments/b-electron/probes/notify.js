'use strict'
// 項目2。裏のサービスへ送り、通知がどこまで届くかを見る。
const { js, loaded, sleep, get } = require('./lib')
exports.main = async ({ services, config, log, electron: { Notification } }) => {
  for (const s of services) await loaded(s)
  const [, back, twin] = services
  const host = new URL(back.url)
  const name = host.hostname.split('.')[0]
  const out = { permission: await js(back, 'Notification.permission'), supported: Notification.isSupported() }
  const vapid = require('node:crypto').generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(vapid.x, 'base64url'), Buffer.from(vapid.y, 'base64url')]).toString('base64url')
  out.push = await js(back, `navigator.serviceWorker.ready.then(r => r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: '${key}' })).then(s => 'subscribed ' + s.endpoint.slice(0, 40), e => String(e))`)
  // Service Worker は 30 秒ほどで止まる。起き直したあとも二重に届かないか。
  if (config.idle) {
    out.swBefore = await get(host.port, `/send?service=${name}&via=sw`)
    await sleep(config.idle * 1000)
    out.swAfterIdle = await get(host.port, `/send?service=${name}&via=sw`)
    await sleep(2000)
  }
  for (const via of config.vias ?? ['page', 'registration', 'sw']) {
    log('send', { via })
    out[via] = await get(host.port, `/send?service=${name}&n=3&gap=1500&via=${via}`)
    await sleep(3000)
  }
  // 同じ origin を別の保存領域で開いたとき、同じ tag の通知が互いを消さないか。
  if (twin) {
    const pair = async (label, code, gap) => {
      for (const s of [services[0], twin]) { await js(s, code(`${label} ${s.id}`)); await sleep(gap) }
      await sleep(2000)
    }
    await pair('page', (title) => `new Notification('${title}', { tag: 'same-page' }); 1`, 3000)
    await pair('bridge', (title) => `navigator.serviceWorker.ready.then((r) => r.showNotification('${title}', { tag: 'same-bridge' })).then(() => 1)`, 0)
  }
  out.delivered = (await Notification.getHistory()).map((n) => ({ title: n.title, body: n.body, group: n.groupId }))
  return out
}
