'use strict'
// 使い捨ての試作。起動方法とログの形は docs/prototypes.md。
const { app, BaseWindow, BrowserWindow, Menu, Notification, WebContentsView, ipcMain, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const rules = require('./services')

const at = process.argv.indexOf('--config')
if (at < 0) { console.error('usage: --config <config.json>'); app.exit(2) }
const config = JSON.parse(fs.readFileSync(process.argv[at + 1], 'utf8'))
const policy = config.policy ?? 'active'

const logFd = fs.openSync(config.log, 'a')
// 本物のログインで使うときは config.private を true にする。ここにある項目しか残らないので、
// URL、題名、通知の tag や本文はログに入らない。
const PRIVATE = { launched: ['pid'], loaded: ['service'], gone: ['service', 'reason'], 'child-gone': ['type', 'reason'], quit: [], notification: ['service', 'count', 'hidden'], unread: ['service', 'count', 'mark', 'hidden'], badge: ['service', 'count', 'mark', 'hidden'] }
const log = (event, fields = {}, t = Date.now()) => {
  if (config.private) {
    if (!PRIVATE[event]) return
    fields = Object.fromEntries(PRIVATE[event].map((k) => [k, fields[k]]))
  }
  fs.writeSync(logFd, JSON.stringify({ t, event, ...fields }) + '\n')
}
const launchedAt = Date.now()
// config.status に書き出す。pages はサービスごとの描画プロセスで、メモリをサービスに割り当てるために使う。
const status = { pid: process.pid, electron: process.versions.electron, chromium: process.versions.chrome, userAgent: {}, pages: {} }
for (const type of ['uncaughtException', 'unhandledRejection']) process.on(type, (error) => log('error', { error: String(error?.stack ?? error) }))

app.setPath('userData', config.dataDir)
app.setPath('crashDumps', path.join(config.dataDir, 'Crashpad'))
app.setAppLogsPath(path.join(config.dataDir, 'logs'))
// 常駐は「隠れているが、タイマーは絞らない」にする。backgroundThrottling: false だと、
// 隠したページが visible のままになり、描画も 60fps で続く（evidence/proto-b）。
if (policy === 'active') {
  app.commandLine.appendSwitch('disable-background-timer-throttling')
  // memory.background は、隠れた描画プロセスの優先度を Chromium に下げさせる。1〜4 分後に一度だけ、自分でメモリを返す（memory_purge_manager.cc）。
  if (!config.memory?.background) app.commandLine.appendSwitch('disable-renderer-backgrounding')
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

function writeStatus() {
  if (config.status) fs.writeFileSync(config.status, JSON.stringify(status, null, 2) + '\n', { mode: 0o600 })
}

let win
let current
const services = config.services.map((s) => ({ ...rules(s), view: null, unread: {}, notified: 0, gone: false, tries: 0 }))
// preload が、橋渡しを入れてよい画面かを自分で判断するための表。
process.env.MULTICHAT_HOMES = JSON.stringify(Object.fromEntries(services.map((s) => [s.origin, s.path])))
const ctx = { electron: require('electron'), config, log, services, select, open, discard, openExternal: (url) => shell.openExternal(url), current: () => current, unreadOf: (svc) => unreadOf(svc), notify: notifyUnread }
const memory = require('./memory')(ctx, config.memory)

// 探針（probes/）は config の probe で渡す。ふだんは動かない。
const run = config.probe && require(config.probe)
if (run) setTimeout(() => { log('probe-timeout'); app.exit(4) }, (config.timeout ?? run.timeout ?? 280) * 1000)
run?.before?.(ctx)

const originOf = (url) => { try { return new URL(url).origin } catch { return url } }

// 本体の場所を離れているのはログインの途中。会社の認証画面など別ドメインの窓も、同じ保存領域で開く。
// 開いた窓の URL では決めない。窓が外のサイトに残ると、ログインが終わっても続いて見えるため。
function signingIn(svc) {
  const at = svc.view?.webContents.getURL()
  return Boolean(at) && originOf(at) !== svc.origin
}
const LOGIN_URL = /^(https:|http:\/\/[^/]+\.localhost[:/])/i // localhost は探針用

const unreadOf = (svc) => svc.unread.title?.count || svc.unread.badge?.count || 0
const marked = (svc) => Boolean(svc.unread.title?.mark || svc.unread.badge?.mark)
function setUnread(svc, from, next) {
  // private では、0 と読めたことも1回残す。題名の形が分からないときと区別するため。
  const before = svc.unread[from] ?? (config.private ? {} : { count: 0, mark: false })
  if (next.count === before.count && next.mark === before.mark) return
  svc.unread[from] = next
  log(from === 'title' ? 'unread' : 'badge', { service: svc.id, ...next, hidden: svc !== current })
  memory.touched(svc)
  app.setBadgeCount(services.reduce((sum, s) => sum + unreadOf(s), 0))
  showTitle()
}

// いまのサービスと、次に押す番号を窓の題名に出す。
function showTitle() {
  if (services.length === 1) return win.setTitle(current.name)
  const at = services.indexOf(current)
  const label = (s, i) => {
    const unread = unreadOf(s) ? `（未読 ${unreadOf(s)}）` : marked(s) ? '（未読あり）' : ''
    return s === current ? `【${i + 1} ${s.name}】${unread}` : `${i + 1} ${s.name}${unread}`
  }
  win.setTitle(`${services.map(label).join('・')}　次は Cmd+${(at + 1) % services.length + 1}`)
}

// file: や独自のスキームを macOS に渡すと、ページが好きなアプリやファイルを開けてしまう。
// Slack が slack: でアプリへ移ろうとしても、ここか openExternal の許可で止まり、ブラウザ版に残る。
function leave(svc, url) {
  if (/^(https?|mailto):/i.test(url)) ctx.openExternal(url)
  else log('blocked', { service: svc.id, what: 'open', from: url })
}

function wire(svc, wc) {
  const main = wc === svc.view?.webContents // 開いた窓でなく、本体の View か
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.meta || input.shift || input.alt || input.control || !/^[1-9]$/.test(input.key)) return
    event.preventDefault()
    if (!input.isAutoRepeat) switchTo(Number(input.key) - 1)
  })
  const matches = (pattern, url) => Boolean(pattern) && new RegExp(pattern).test(url)
  const inside = (url) => url === 'about:blank' || originOf(url) === svc.origin || matches(svc.inside, url)
  wc.setWindowOpenHandler(({ url }) => {
    if (main && signingIn(svc) && originOf(url) === svc.origin) {
      wc.loadURL(url).catch(() => {}) // ログインの終わりに本体を別の窓で開かれると、元の画面がログインの途中のまま残る
      return { action: 'deny' }
    }
    if (inside(url) || (signingIn(svc) && LOGIN_URL.test(url))) {
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: webPreferences(svc) } }
    }
    leave(svc, url)
    return { action: 'deny' }
  })
  // 同じサイトの別の場所にはリンクの中継もあるので、サイトが同じだけでは通さない。
  const keep = (event) => {
    const { url } = event
    if (signingIn(svc) || inside(url) || (main && matches(svc.login, url))) return
    event.preventDefault()
    leave(svc, url)
    if (!main && ['', 'about:blank'].includes(wc.getURL())) wc.close() // 空の窓を開いてから外のリンクへ移すページがある
  }
  wc.on('will-navigate', keep)
  wc.on('will-redirect', (event) => { if (event.isMainFrame && wc.mainFrame.url) keep(event) }) // 開いた直後の転送は、ログインへの案内なので通す
  wc.on('did-create-window', (child) => wire(svc, child.webContents))
}

// 埋め込まれた別サイトのページと、その Service Worker には、通知も通話も渡さない。
function fromService(svc, url, what) {
  const ok = originOf(url) === svc.origin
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
  wc.on('page-title-updated', (_e, title) => {
    const next = signingIn(svc) ? svc.unread.title && { count: 0, mark: false } : svc.read(title)
    if (next) setUnread(svc, 'title', next)
  })
  wc.on('did-finish-load', () => {
    log('loaded', { service: svc.id })
    status.pages[svc.id] = wc.getOSProcessId()
    writeStatus()
    if (svc !== current) svc.settled ? memory.touched(svc) : memory.hidden(svc)
    svc.settled = true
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
  memory.shown(svc)
  open(svc)
  win.contentView.addChildView(svc.view) // 一番上に出してから前の View を隠す
  svc.view.setVisible(true)
  svc.view.webContents.focus()
  showTitle()
  if (previous && previous !== svc) {
    if (policy === 'suspended') discard(previous)
    else {
      previous.view?.setVisible(false)
      memory.hidden(previous)
    }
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
const shown = (svc, tag, via) => {
  log('notification', { service: svc.id, tag, via, count: ++svc.notified, hidden: svc !== current })
  memory.touched(svc)
}
function onNotification(svc, type, data) {
  if (type === 'show') shown(svc, data.tag)
  else if (type === 'badge') setUnread(svc, 'badge', data)
  else if (type === 'click') focus(svc)
  else if (type === 'error') log('notification-error', { service: svc.id, tag: data.tag })
  else if (type === 'persistent') {
    const id = `${svc.id}#${data.tag || crypto.randomUUID()}`
    const n = new Notification({ id, groupId: svc.id, title: data.title, body: data.body, silent: data.silent })
    n.on('show', () => shown(svc, data.tag, data.from))
    n.on('failed', (_e, error) => log('notification-error', { service: svc.id, tag: data.tag, error }))
    n.on('click', () => focus(svc))
    live.set(id, n)
    n.show()
  }
}

// 破棄したサービスを裏で起こしたときは、ページの通知の代わりに未読の数を出す。
function notifyUnread(svc, count) {
  const n = new Notification({ id: `${svc.id}#unread`, groupId: svc.id, title: svc.name, body: `未読 ${count}` })
  n.on('show', () => shown(svc, 'unread', 'wake'))
  n.on('click', () => focus(svc))
  live.set(`${svc.id}#unread`, n)
  n.show()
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
    { label: 'Services', submenu: [
      ...services.map((s, i) => ({ label: s.name, accelerator: `Cmd+${i + 1}`, click: () => switchTo(i) })),
      { type: 'separator' },
      { label: '再読み込み', accelerator: 'Cmd+R', click: () => current.view.webContents.reload() },
      { label: '最初の画面に戻る', click: () => current.view.webContents.loadURL(current.url).catch(() => {}) }
    ] },
    { role: 'windowMenu' }
  ]))
  const [width, height] = config.size ?? [1280, 800]
  win = ctx.win = new BaseWindow({ width, height, center: true, useContentSize: true, show: !config.hidden })
  win.on('resize', () => services.forEach((s) => s.view?.setBounds({ x: 0, y: 0, ...contentSize() })))

  for (const svc of services) {
    const ses = svc.session = session.fromPartition(`persist:${svc.id}`)
    ses.registerPreloadScript({ type: 'service-worker', filePath: path.join(__dirname, 'sw-preload.js') })
    // 空の窓は URL に名前が出ないので、窓の origin で見る。
    const from = (wc, details) => details.securityOrigin ?? (details.isMainFrame ? wc.mainFrame.origin : details.requestingUrl)
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const allowed = ['notifications', 'media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write'].includes(permission) &&
        fromService(svc, from(wc, details), permission)
      if (config.probe) log('permission', { service: svc.id, permission, allowed, mediaTypes: details.mediaTypes })
      callback(allowed)
    })
    // Electron の既定では、尋ねる前の状態がどのサイトにも「許可済み」と見える。
    ses.setPermissionCheckHandler((_wc, permission, origin) => {
      if (permission === 'deprecated-sync-clipboard-read') return false // Electron の既定と同じ
      return !['notifications', 'media', 'display-capture'].includes(permission) || originOf(origin) === svc.origin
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
  ipcMain.on('trimmed', (event, ms) => log('trimmed', { service: services.find((s) => s.session === event.sender.session)?.id, ms: Math.round(ms) }))
  ipcMain.on('notification', (event, type, data) => {
    const svc = services.find((s) => s.session === event.sender.session)
    if (svc && fromService(svc, event.senderFrame?.origin, 'notification')) onNotification(svc, type, data)
  })

  // サービスごとに、最初の要求で本当に送られた UA を残す。1回読んだら外す。
  if (config.status) {
    for (const { id, url, session: { webRequest } } of services) {
      webRequest.onSendHeaders({ urls: [new URL('/*', url).href] }, ({ requestHeaders: h }) => {
        webRequest.onSendHeaders(null)
        status.userAgent[id] = h['User-Agent']
        writeStatus()
      })
    }
  }

  select(services[0])
  if (policy !== 'suspended') {
    // 最初の画面を先に出す。残りはそのあとで読む。
    const rest = () => services.slice(1).forEach(open)
    const timer = setTimeout(rest, 5000)
    services[0].view.webContents.once('did-stop-loading', () => { clearTimeout(timer); rest() })
  }
  memory.start()
  if (run?.main) {
    try { log('probe-done', { result: await run.main(ctx) }) } catch (error) { log('probe-failed', { error: String(error.stack) }) }
    if (!config.keep) app.quit()
  }
})
