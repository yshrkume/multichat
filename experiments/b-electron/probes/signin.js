'use strict'
// 本物のログインに使う設定（private、status）を、テストページで確かめる。s1 をサービス、s2 をログイン画面、s3 を会社の認証画面に見立てる。
// private ではログに結果を残せないので、result.json に書く。
const fs = require('node:fs')
const path = require('node:path')
const { js, loaded, sleep, until, get } = require('./lib')
exports.main = async (ctx) => {
  const { services: [s], config, electron: { BrowserWindow, app } } = ctx
  const { port } = new URL(s.url)
  const at = (name) => `http://${name}.localhost:${port}/`
  const external = []
  ctx.openExternal = (url) => external.push(url)
  await loaded(s)
  const out = { webdriver: await js(s, 'navigator.webdriver'), received: await js(s, `fetch('/headers').then((r) => r.json()).then((h) => h['user-agent'])`) }
  await get(port, '/send?service=s1&n=2')
  await sleep(1000)

  await s.view.webContents.loadURL(at('s2'))
  await js(s, `window.open('${at('s3')}'); 1`)
  const child = await until(() => BrowserWindow.getAllWindows()[0])
  await until(() => child.webContents.getURL() === at('s3') && !child.webContents.isLoading())
  out.signingIn = { child: child.webContents.getURL(), sameSession: child.webContents.session === s.session, external: [...external] }
  child.close()

  await s.view.webContents.loadURL(s.url)
  await js(s, `window.open('${at('s3')}'); 1`)
  await sleep(1000)
  out.signedIn = { windows: BrowserWindow.getAllWindows().length, external: [...external] }
  out.status = JSON.parse(fs.readFileSync(config.status, 'utf8'))
  out.sameUA = out.status.userAgent === out.received && out.received === app.userAgentFallback
  fs.writeFileSync(path.join(path.dirname(config.log), 'result.json'), JSON.stringify(out, null, 2))
}
