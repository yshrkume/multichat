'use strict'
// 使い捨ての試作。起動方法とログの形は docs/prototypes.md。
const { app, BaseWindow, BrowserWindow, Menu, Notification, WebContentsView, ipcMain, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const at = process.argv.indexOf('--config')
if (at < 0) { console.error('usage: --config <config.json>'); app.exit(2) }
const config = JSON.parse(fs.readFileSync(process.argv[at + 1], 'utf8'))
const policy = config.policy ?? 'active'

const logFd = fs.openSync(config.log, 'a')
// 本物のログインで使うときは config.private を true にする。ここにある項目しか残らないので、
// URL、題名、通知の tag や本文はログに入らない。
const PRIVATE = { launched: ['pid'], loaded: ['service'], gone: ['service', 'reason'], 'child-gone': ['type', 'reason'], quit: [], notification: ['service', 'count'], unread: ['service', 'count'] }
let notified = 0
const log = (event, fields = {}, t = Date.now()) => {
  if (config.private) {
    if (!PRIVATE[event]) return
    if (event === 'notification') fields = { ...fields, count: ++notified }
    fields = Object.fromEntries(PRIVATE[event].map((k) => [k, fields[k]]))
  }
  fs.writeSync(logFd, JSON.stringify({ t, event, ...fields }) + '\n')
}
const launchedAt = Date.now()
for (const type of ['uncaughtException', 'unhandledRejection']) process.on(type, (error) => log('error', { error: String(error?.stack ?? error) }))

app.setPath('userData', config.dataDir)
app.setPath('crashDumps', path.join(config.dataDir, 'Crashpad'))
app.setAppLogsPath(path.join(config.dataDir, 'logs'))
// 常駐は「隠れているが、タイマーは絞らない」にする。backgroundThrottling: false だと、
// 隠したページが visible のままになり、描画も 60fps で続く（evidence/proto-b）。
if (policy === 'active') {
  app.commandLine.appendSwitch('disable-background-timer-throttling')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}
// probe 用の追加項目。計測では使わない。
for (const [name, value] of Object.entries(config.switches ?? {})) app.commandLine.appendSwitch(name, value)
if (app.requestSingleInstanceLock()) {
  log('launched', { pid: process.pid }, launchedAt)
  writeStatus()
  app.on('second-instance', () => { if (win) { win.restore(); win.show(); app.focus({ steal: true }) } })
  if (config.private) app.on('will-quit', () => log('quit')) // 探針は最後の行を結果として読むので、ふだんは書かない
} else { // すぐ終わるとは限らないので、起動中の本体の記録に触らない
  log('duplicate')
  app.exit(3)
}

function writeStatus(sent) {
  if (!config.status) return
  const { electron, chrome } = process.versions
  fs.writeFileSync(config.status, JSON.stringify({ pid: process.pid, electron, chromium: chrome, ...sent }, null, 2) + '\n', { mode: 0o600 })
}

let win
let current
const services = config.services.map((s) => ({ ...s, view: null, unread: 0, gone: false, tries: 0 }))
const ctx = { electron: require('electron'), config, log, services, select, open, discard, openExternal: (url) => shell.openExternal(url) }

// 探針（probes/）は config の probe で渡す。ふだんは動かない。
const run = config.probe && require(config.probe)
if (run) setTimeout(() => { log('probe-timeout'); app.exit(4) }, (config.timeout ?? run.timeout ?? 280) * 1000)
run?.before?.(ctx)

const sameSite = (a, b) => {
  const site = (u) => { try { return new URL(u).hostname.split('.').slice(-2).join('.') } catch { return u } }
  return site(a) === site(b)
}

// サービス本体のホストを離れているのはログインの途中。会社の認証画面など別ドメインの窓も、同じ保存領域で開く。
// 開いた窓の URL では決めない。窓が外のサイトに残ると、ログインが終わっても続いて見えるため。
function signingIn(svc) {
  const at = svc.view?.webContents.getURL()
  return Boolean(at) && new URL(at).hostname !== new URL(svc.url).hostname
}
const LOGIN_URL = /^(https:|http:\/\/[^/]+\.localhost[:/])/i // localhost は探針用

function setUnread(svc, count) {
  if (count === svc.unread) return
  svc.unread = count
  log('unread', { service: svc.id, count })
  app.setBadgeCount(services.reduce((sum, s) => sum + s.unread, 0))
}

function wire(svc, wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.meta || input.shift || input.alt || input.control || !/^[1-9]$/.test(input.key)) return
    event.preventDefault()
    if (!input.isAutoRepeat) switchTo(Number(input.key) - 1)
  })
  wc.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || sameSite(url, svc.url) || (signingIn(svc) && LOGIN_URL.test(url))) {
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: webPreferences(svc) } }
    }
    // file: や独自のスキームを macOS に渡すと、ページが好きなアプリやファイルを開けてしまう。
    if (/^(https?|mailto):/i.test(url)) ctx.openExternal(url)
    else log('blocked', { service: svc.id, what: 'open', from: url })
    return { action: 'deny' }
  })
  wc.on('did-create-window', (child) => wire(svc, child.webContents))
}

// 埋め込まれた別サイトのページと、その Service Worker には、通知も通話も渡さない。
function fromService(svc, url, what) {
  const ok = sameSite(url, svc.url)
  if (!ok) log('blocked', { service: svc.id, what, from: url })
  return ok
}

const webPreferences = (svc) => ({
  session: svc.session,
  preload: path.join(__dirname, 'preload.js'),
  nodeIntegrationInSubFrames: true, // preload を iframe でも動かすため。Node は渡らない（sandbox のまま）
  focusOnNavigation: false, // 裏の View が読み込みのたびに入力の焦点を奪うため
  ...config.webPreferences
})

function open(svc) {
  if (svc.view) return svc
  const view = svc.view = new WebContentsView({ webPreferences: webPreferences(svc) })
  const wc = view.webContents
  wire(svc, wc)
  wc.on('page-title-updated', (_e, title) => setUnread(svc, Number(/^\((\d+)\)/.exec(title)?.[1] ?? 0)))
  wc.on('did-finish-load', () => {
    log('loaded', { service: svc.id })
    svc.tries = 0
    if (svc.gone) { svc.gone = false; log('recovered', { service: svc.id }) }
  })
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return
    log('failed', { service: svc.id, code, description })
    retry(svc, wc)
  })
  wc.on('render-process-gone', (_e, { reason, exitCode }) => {
    svc.gone = true
    log('gone', { service: svc.id, reason, exitCode })
    retry(svc, wc)
  })
  view.setVisible(false)
  win.contentView.addChildView(view)
  view.setBounds({ x: 0, y: 0, ...contentSize() })
  wc.loadURL(svc.url).catch(() => {}) // 失敗は did-fail-load で扱う
  return svc
}

function retry(svc, wc) {
  const wait = [0, 1000, 5000, 15000][Math.min(svc.tries++, 3)]
  setTimeout(() => { if (!wc.isDestroyed()) wc.reload() }, wait)
}

function discard(svc) {
  if (!svc.view) return
  win.contentView.removeChildView(svc.view)
  svc.view.webContents.close()
  svc.view = null
}

const contentSize = () => { const [width, height] = win.getContentSize(); return { width, height } }

function select(svc) {
  const previous = current
  current = svc
  open(svc)
  win.contentView.addChildView(svc.view) // 一番上に出してから前の View を隠す
  svc.view.setVisible(true)
  svc.view.webContents.focus()
  win.setTitle(svc.name)
  if (previous && previous !== svc) {
    if (policy === 'suspended') discard(previous)
    else previous.view?.setVisible(false)
  }
}

function switchTo(index) {
  const svc = services[index]
  if (!svc) return
  log('switch', { service: svc.id })
  select(svc)
}

// ページの Notification はそのまま macOS に出し、preload が show を知らせる。
// Service Worker と registration.showNotification は Electron が捨てるので、ここで代わりに出す。
// 手放した Notification は回収されるときに通知センターからも消えるので、持ち続ける。
const live = new Map()
function onNotification(svc, type, data) {
  if (type === 'show') log('notification', { service: svc.id, tag: data.tag })
  else if (type === 'click') focus(svc)
  else if (type === 'error') log('notification-error', { service: svc.id, tag: data.tag })
  else if (type === 'persistent') {
    const id = `${svc.id}#${data.tag || crypto.randomUUID()}`
    const n = new Notification({ id, groupId: svc.id, title: data.title, body: data.body, silent: data.silent })
    n.on('show', () => log('notification', { service: svc.id, tag: data.tag, via: data.from }))
    n.on('failed', (_e, error) => log('notification-error', { service: svc.id, tag: data.tag, error }))
    n.on('click', () => focus(svc))
    live.set(id, n)
    n.show()
  }
}

function focus(svc) {
  log('notification-click', { service: svc.id })
  win.show()
  app.focus({ steal: true })
  select(svc)
}

app.on('child-process-gone', (_e, d) => log('child-gone', { type: d.type, name: d.name, reason: d.reason }))
app.on('window-all-closed', () => app.quit())

app.whenReady().then(async () => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: 'Services', submenu: services.map((s, i) => ({ label: s.name, accelerator: `Cmd+${i + 1}`, click: () => switchTo(i) })) },
    { role: 'windowMenu' }
  ]))
  const [width, height] = config.size ?? [1280, 800]
  win = ctx.win = new BaseWindow({ width, height, center: true, useContentSize: true, show: !config.hidden })
  win.on('resize', () => services.forEach((s) => s.view?.setBounds({ x: 0, y: 0, ...contentSize() })))

  for (const svc of services) {
    const ses = svc.session = session.fromPartition(`persist:${svc.id}`)
    ses.registerPreloadScript({ type: 'service-worker', filePath: path.join(__dirname, 'sw-preload.js') })
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const allowed = ['notifications', 'media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write'].includes(permission) &&
        fromService(svc, details.requestingUrl, permission)
      if (config.probe) log('permission', { service: svc.id, permission, allowed, mediaTypes: details.mediaTypes })
      callback(allowed)
    })
    // macOS の選択画面に任せる。handler は選択画面が使えないときだけ呼ばれる。
    ses.setDisplayMediaRequestHandler((_request, callback) => { log('display-media-fallback', { service: svc.id }); callback(null) }, { useSystemPicker: true })
    ses.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
      if (runningStatus !== 'starting') return
      const worker = ses.serviceWorkers.getWorkerFromVersionID(versionId)
      if (!worker) return
      worker.ipc.removeAllListeners('notification') // 止まった Worker が起き直すと、同じ ipc がまた渡される
      worker.ipc.on('notification', (_e, type, data) => { if (fromService(svc, worker.scope, 'notification')) onNotification(svc, type, data) })
    })
  }
  ipcMain.on('notification', (event, type, data) => {
    const svc = services.find((s) => s.session === event.sender.session)
    if (svc && fromService(svc, event.senderFrame?.origin, 'notification')) onNotification(svc, type, data)
  })

  // 最初の要求で本当に送られた UA を残す。1回読んだら外す。
  if (config.status) {
    const [{ session: { webRequest }, url }] = services
    webRequest.onSendHeaders({ urls: [new URL('/*', url).href] }, ({ requestHeaders: h }) => {
      webRequest.onSendHeaders(null)
      writeStatus({ userAgent: h['User-Agent'], brands: h['sec-ch-ua'] })
    })
  }

  select(services[0])
  if (policy !== 'suspended') {
    // 最初の画面を先に出す。残りはそのあとで読む。
    const rest = () => services.slice(1).forEach(open)
    const timer = setTimeout(rest, 5000)
    services[0].view.webContents.once('did-stop-loading', () => { clearTimeout(timer); rest() })
  }
  if (run?.main) {
    try { log('probe-done', { result: await run.main(ctx) }) } catch (error) { log('probe-failed', { error: String(error.stack) }) }
    if (!config.keep) app.quit()
  }
})
