'use strict'
// サービスに埋め込まれた別サイトの iframe と、危ない URL が止まるかを見る。同じことを本体のページでもして比べる。
// 偽の装置を使うため、switches に use-fake-device-for-media-stream を渡す。
const { js, loaded, sleep, until } = require('./lib')
exports.main = async (ctx) => {
  const [s, other] = ctx.services
  await loaded(s)
  const opened = []
  ctx.openExternal = (url) => opened.push(url)
  await js(s, `document.body.append(Object.assign(document.createElement('iframe'), { src: '${other.url}', allow: 'camera; microphone; display-capture' })); 1`)
  const main = s.view.webContents.mainFrame
  const frame = await until(() => main.frames.find((f) => f.url === other.url))
  await sleep(2000)
  const attempt = async (f, tag) => ({
    media: await f.executeJavaScript(`navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then((m) => { m.getTracks().forEach((t) => t.stop()); return 'granted' }, String)`),
    registration: await f.executeJavaScript(`navigator.serviceWorker.ready.then((r) => r.showNotification('${tag}', { tag: '${tag}-registration' })).then(() => 'sent', String)`),
    worker: await f.executeJavaScript(`navigator.serviceWorker.ready.then((r) => r.active.postMessage({ id: '${tag}-worker' })).then(() => 'sent', String)`),
    page: await f.executeJavaScript(`new Promise((r) => { const n = new Notification('${tag}', { tag: '${tag}-page' }); n.onshow = () => r('show'); n.onerror = () => r('error'); setTimeout(() => r('nothing'), 2000) })`)
  })
  const out = { frame: { url: frame.url, origin: frame.origin }, service: await attempt(main, 'service'), foreign: await attempt(frame, 'foreign') }
  for (const url of ['https://example.com/', 'mailto:a@example.com', 'file:///etc/hosts', 'multichat-proto-b://handoff', 'x-apple.systempreferences:']) {
    await js(s, `window.open(${JSON.stringify(url)}); 1`)
  }
  await sleep(1000)
  out.opened = opened
  return out
}
