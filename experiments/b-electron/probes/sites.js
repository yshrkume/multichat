'use strict'
// 項目6。5つの実サービスを未ログインで開き、何が出るかを見る。何も入力しない。
// config.stripUA が true のときだけ、既定の UA から Electron/ とアプリ名を外して比べる。
const fs = require('node:fs')
const path = require('node:path')
const { js, sleep } = require('./lib')
exports.before = ({ config, electron: { app } }) => {
  if (config.stripUA) app.userAgentFallback = app.userAgentFallback.replace(/ (multichat-proto-b|Electron)\/\S+/g, '')
}
exports.main = async ({ services, config, log, electron: { app } }) => {
  const dir = path.dirname(config.log)
  await sleep(25000)
  for (const s of services) {
    const wc = s.view.webContents
    const info = await js(s, `({ url: location.href, title: document.title, ua: navigator.userAgent, brands: navigator.userAgentData?.brands, text: document.body?.innerText.replace(/\\s+/g, ' ').slice(0, 700), passwordField: !!document.querySelector('input[type=password]'), notification: Notification.permission })`).catch((e) => ({ error: String(e) }))
    s.view.setVisible(true)
    const image = await wc.capturePage()
    fs.writeFileSync(path.join(dir, `${s.id}${config.stripUA ? '-stripped' : ''}.png`), image.toPNG())
    log('site', { service: s.id, asked: s.url, ...info })
  }
  log('processes', { list: app.getAppMetrics().map((m) => ({ type: m.type, name: m.serviceName, pid: m.pid })), mains: Object.fromEntries(services.map((s) => [s.id, s.view.webContents.getOSProcessId()])) })
}
