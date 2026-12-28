'use strict'

const { app, autoUpdater, BrowserWindow, Menu, Notification, WebContentsView, clipboard, dialog, ipcMain, powerMonitor, protocol, safeStorage, screen, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { services, startURL, navigation, allowed } = require('./services')
const { load, save, add, remove, sweep, move, label, rename, tones, paint, toneOf } = require('./state')
const notifications = require('./notifications')
const updates = require('./updates')
const { newCode, seal, unseal, pack, unpack, rollback, interrupted } = require('./transfer')

// Chromium の起動オプションで、外から画面を操作したり通信を記録したりできる。配布版では一つも受け付けない。
// Chromium は前後の空白を除いて読むので、オプションの形を探さず、文字か / で始まる引数だけを通す。
if (app.isPackaged && process.argv.slice(1).some(arg => !/^[\w/]/.test(arg))) process.exit(1)
delete process.env.SSLKEYLOGFILE

protocol.registerSchemesAsPrivileged([
  { scheme: 'multichat', privileges: { standard: true, secure: true } }
])
// 普段はアイコンだけの列にし、検索と入力の間だけ引き出しを開く。
const RAIL = 76
const DRAWER = 232
// ページの右と上下に空ける幅。列と合わせて 160 を超えると、Discord が開発者ツールと誤認してログインを消す。
const INSET = 8
const dir = app.getPath('userData')
fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
app.commandLine.appendSwitch('disable-gpu-rasterization')
app.commandLine.appendSwitch('disable-renderer-backgrounding')

let win
let drawer = false
let state
let quitting = false
let removals = Promise.resolve()
let closed = false
let update
let updateNotice
let sidebarReady = false
let saveTimer
let pauseTimer
const views = new Map()

function persist() {
  clearTimeout(saveTimer)
  try {
    save(dir, state)
  } catch {
    dialog.showErrorBox('設定を保存できません', 'ディスクの空き容量と書き込み権限を確認してください。')
  }
}

function changed() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(persist, 250)
}

function publish() {
  if (quitting || win.isDestroyed()) return
  const items = state.items.map(item => {
    const { unread, status } = views.get(item.id)
    return { id: item.id, kind: item.kind, number: item.number ?? 1, label: label(item), tone: toneOf(item), muted: !!item.muted, unread, status }
  })
  app.setBadgeCount(items.reduce((sum, item) => sum + (item.unread ?? 0), 0))
  if (sidebarReady) win.webContents.send('state', { items, active: state.active, drawer })
}

function layout() {
  const [width, height] = win.getContentSize()
  // 引き出しを開いてもページの幅は変えず、横にずらすだけにする。
  const x = drawer ? DRAWER : RAIL
  for (const { view } of views.values()) view.setBounds({ x, y: INSET, width: width - RAIL - INSET, height: height - INSET * 2 })
}

// 角丸は位置が変わるまで画面に出ないので、1px ずらして戻す。
function round(view, radius) {
  const bounds = view.getBounds()
  view.setBorderRadius(radius)
  view.setBounds({ ...bounds, y: bounds.y + 1 })
  view.setBounds(bounds)
}

function showWindow() {
  if (win.isMinimized()) win.restore()
  win.show()
}

function select(id) {
  const service = views.get(id)
  if (!service || quitting) return
  const previous = views.get(state.active)
  state.active = id
  win.contentView.addChildView(service.view)
  service.view.setVisible(true)
  // 角丸のまま表示すると、切り替えが約 7ms 遅れる。表示してから付ける。
  setTimeout(() => { if (state.active === id) round(service.view, 8) }, 100)
  if (previous !== service) {
    previous.view.setVisible(false)
    round(previous.view, 0)
    changed()
  }
  showWindow()
  service.view.webContents.focus()
  if (drawer) setDrawer(false)
  else publish()
}

function step(direction) {
  const items = state.items
  const index = items.findIndex(item => item.id === state.active)
  select(items[(index + direction + items.length) % items.length].id)
}

function setDrawer(open) {
  drawer = open
  layout()
  publish()
}

function search() {
  showWindow()
  win.webContents.focus()
  win.webContents.send('search')
}

function muted(item) {
  return !!item.muted || state.pauseUntil > Date.now()
}

// ページも期限を参照し、スリープ復帰時に IPC が遅れても通知を再開する。
function muteSetting(item) {
  return item.muted || state.pauseUntil || false
}

function syncMute(item) {
  if (quitting) return
  const wc = views.get(item.id).view.webContents
  if (!wc.isDestroyed() && !wc.isCrashed()) wc.send('mute', muteSetting(item))
}

function scheduleResume() {
  clearTimeout(pauseTimer)
  if (!state.pauseUntil || quitting) return
  const remaining = state.pauseUntil - Date.now()
  if (remaining <= 0) return pauseUntil(0)
  pauseTimer = setTimeout(scheduleResume, Math.min(remaining, 3600000))
}

function pauseUntil(deadline) {
  if (deadline) state.pauseUntil = deadline
  else delete state.pauseUntil
  scheduleResume()
  state.items.forEach(syncMute)
  persist()
  menu()
}

function opensAtLogin() {
  return app.getLoginItemSettings().openAtLogin
}

function toggleOpenAtLogin() {
  const openAtLogin = !opensAtLogin()
  app.setLoginItemSettings({ openAtLogin })
  // システム設定で切ってあると、登録しても許可されるまで開かない。許可する画面を出す。
  if (openAtLogin && app.getLoginItemSettings().status === 'requires-approval') {
    shell.openExternal('x-apple.systempreferences:com.apple.LoginItems-Settings.extension')
  }
  showOpenAtLogin()
}

function showOpenAtLogin() {
  Menu.getApplicationMenu().getMenuItemById('login').checked = opensAtLogin()
}

function updateReady(version) {
  update = version
  menu()
  if (state.pauseUntil > Date.now()) return
  updateNotice = new Notification({
    title: `Multichat ${version} の準備ができました`, body: '次に開いたときに新しくなります。クリックすると、いま更新できます。', silent: true
  })
  updateNotice.on('click', askUpdate)
  updateNotice.show()
}

async function askUpdate() {
  showWindow()
  const { response } = await dialog.showMessageBox(win, {
    message: `Multichat を開き直して ${update} に更新しますか？`,
    detail: '送信していない文章は、消えることがあります。',
    buttons: ['開き直して更新', 'あとで'], cancelId: 1
  })
  if (!response) restart()
}

async function restart() {
  if (quitting) return
  if (!update) {
    app.relaunch()
    return app.quit()
  }
  await closePages()
  autoUpdater.quitAndInstall()
}

// Discord は閉じる直前にログインを書き戻す。応答しないページは待ち続けない。
async function closePages() {
  quitting = true
  clearTimeout(pauseTimer)
  persist()
  await Promise.race([
    new Promise(resolve => setTimeout(resolve, 2000)),
    Promise.all([removals, ...Array.from(views.values(), ({ view: { webContents: wc } }) => new Promise(resolve => {
      if (wc.isDestroyed()) return resolve()
      wc.once('destroyed', resolve)
      wc.on('will-prevent-unload', event => event.preventDefault())
      wc.close({ waitForBeforeUnload: true })
    }))])
  ])
  closed = true
}

function menu() {
  const current = () => views.get(state.active).view.webContents
  const history = () => current().navigationHistory
  function zoom(delta) {
    const wc = current()
    wc.zoomLevel = delta ? Math.max(-3, Math.min(5, wc.zoomLevel + delta)) : 0
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu', submenu: [
      { role: 'about' },
      ...(update ? [{ label: `${update} に更新…`, click: askUpdate }] : []),
      { type: 'separator' },
      {
        id: 'login', label: 'ログイン時に開く', type: 'checkbox', enabled: app.isPackaged,
        checked: opensAtLogin(), click: toggleOpenAtLogin
      },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' }
    ] },
    { role: 'editMenu' },
    { label: '表示', submenu: [
      { label: '拡大', accelerator: 'Cmd+=', click: () => zoom(1) },
      { label: '縮小', accelerator: 'Cmd+-', click: () => zoom(-1) },
      { label: '実際のサイズ', accelerator: 'Cmd+0', click: () => zoom(0) },
      { role: 'togglefullscreen' }
    ] },
    { label: 'サービス', submenu: [
      { label: 'サービスを検索', accelerator: 'Cmd+Alt+K', click: search },
      { type: 'separator' },
      ...state.items.map((item, index) => ({
        label: label(item), accelerator: index < 9 ? `Cmd+${index + 1}` : undefined, click: () => select(item.id)
      })),
      { type: 'separator' },
      { label: '選択中のサービスの設定…', click: () => itemMenu(state.active) },
      { label: '前のサービス', accelerator: 'Cmd+Shift+[', click: () => step(-1) },
      { label: '前のサービス', accelerator: 'Cmd+Alt+Left', visible: false, click: () => step(-1) },
      { label: '次のサービス', accelerator: 'Cmd+Shift+]', click: () => step(1) },
      { label: '次のサービス', accelerator: 'Cmd+Alt+Right', visible: false, click: () => step(1) },
      { label: '戻る', accelerator: 'Cmd+[', click: () => history().goBack() },
      { label: '進む', accelerator: 'Cmd+]', click: () => history().goForward() },
      { label: '開始ページを開く', click: () => reload(views.get(state.active), true) },
      { label: '再読み込み', accelerator: 'Cmd+R', click: () => reload(views.get(state.active)) },
      { type: 'separator' },
      { label: 'ログインを別の Mac へ書き出す…', click: exportLogins },
      { label: '別の Mac のログインを取り込む…', click: chooseImport }
    ] },
    { label: state.pauseUntil ? '通知（停止中）' : '通知', submenu: [
      ...(state.pauseUntil ? [
        { label: new Date(state.pauseUntil).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) + ' まで停止中', enabled: false },
        { label: '通知を再開', click: () => pauseUntil(0) },
        { type: 'separator' }
      ] : []),
      ...[15, 60, 240].map(minutes => ({
        label: (minutes < 60 ? minutes + '分' : minutes / 60 + '時間') + 'すべての通知を停止',
        click: () => pauseUntil(Date.now() + minutes * 60000)
      }))
    ] },
    { role: 'windowMenu' }
  ]))
}

function reorder(id, to) {
  if (!move(state, id, to)) return
  changed()
  menu()
  publish()
}

function itemMenu(id) {
  const index = state.items.findIndex(item => item.id === id)
  if (index < 0) return
  const item = state.items[index]
  const names = { brand: 'サービスの色', white: '白', black: '黒' }
  Menu.buildFromTemplate([
    { label: label(item), enabled: false },
    { type: 'separator' },
    { label: 'アイコンの背景', submenu: tones(item.kind).map(tone => ({
      label: names[tone], type: 'radio', checked: tone === toneOf(item),
      click: () => {
        paint(item, tone)
        persist()
        publish()
      }
    })) },
    { label: '表示名を変更…', click: () => {
      showWindow()
      win.webContents.focus()
      win.webContents.send('rename', id)
    } },
    { label: '通知をミュート', type: 'checkbox', checked: !!item.muted, click: () => {
      if (item.muted) delete item.muted
      else item.muted = true
      syncMute(item)
      persist()
      publish()
    } },
    { type: 'separator' },
    { label: '上へ移動', enabled: index > 0, click: () => reorder(id, index - 1) },
    { label: '下へ移動', enabled: index < state.items.length - 1, click: () => reorder(id, index + 1) },
    { type: 'separator' },
    { label: '再読み込み', click: () => reload(views.get(id)) },
    { type: 'separator' },
    { label: '削除…', enabled: state.items.length > 1, click: () => removeAccount(item) }
  ]).popup({ window: win })
}

async function removeAccount(item) {
  showWindow()
  const { response } = await dialog.showMessageBox(win, {
    message: `「${label(item)}」${item.workspace ? `（${item.workspace}）` : ''}を削除しますか？`,
    detail: `この Mac に保存したログインと設定を消します。${services[item.kind].label} のアカウントやメッセージは消えません。`,
    buttons: ['削除', 'キャンセル'], defaultId: 1, cancelId: 1
  })
  if (response || quitting || !state.items.includes(item) || state.items.length === 1) return
  if (state.active === item.id) step(1)
  const { webContents: wc } = views.get(item.id).view
  const ses = partitionOf(item.id)
  views.delete(item.id)
  remove(state, item.id)
  persist()
  menu()
  publish()
  for (const popup of BrowserWindow.getAllWindows()) {
    if (popup !== win && popup.webContents.session === ses) popup.destroy()
  }
  // 閉じる前に消すと、ページがログインを書き戻す。消し残しは、次に開いたときに保存領域ごと消す。
  const cleared = new Promise(resolve => {
    wc.once('destroyed', resolve)
    wc.close()
  }).then(() => ses.clearData()).catch(() => {})
  removals = Promise.all([removals, cleared])
}

// アドレスのない窓。開いた側が中身を書ける。
const isBlank = wc => !/^https?:/.test(wc.getURL())

function openPopup(service, opener, { webContents: wc, width, height, x, y, webPreferences }) {
  // 大きさと位置のほかは、ページに選ばせない。
  const popup = new BrowserWindow({ webContents: wc, width, height, x, y, webPreferences, parent: win, show: false })
  wireLinks(service, wc)
  // 別サイトの枠が作った空の窓には、偽のログイン画面も書ける。行き先が決まるまで見せない。
  const expire = setTimeout(() => popup.destroy(), 10000)
  popup.once('closed', () => clearTimeout(expire))
  const reveal = () => {
    if (isBlank(wc) && wc.mainFrame.origin !== opener.mainFrame.origin) return popup.hide()
    clearTimeout(expire)
    if (!popup.isVisible()) popup.show()
  }
  wc.on('did-navigate', reveal)
  reveal()
  return wc
}

function wireLinks(service, wc) {
  const main = service.view.webContents
  // 新しい窓やブラウザーは、直前のクリックかキー入力1回につき1つだけ開く。
  let input = 0
  let touched = 0
  const touch = () => { touched = Date.now() }
  const use = () => {
    const recent = Date.now() - touched < 5000
    touched = 0
    return recent
  }
  // input-event は枠の中のクリックを知らせない。読み上げ機能からの操作は、どちらのイベントにもならず、preload が知らせる。
  wc.on('before-mouse-event', (_event, { type }) => {
    if (type === 'mouseDown') touched = input = Date.now()
  })
  wc.on('before-input-event', (_event, { type }) => {
    if (type === 'keyDown') touched = input = Date.now()
  })
  if (wc === main) {
    wc.ipc.on('click', () => { if (Date.now() - input > 5000) touch() })
    wc.ipc.on('notification-click', touch)
  }
  // クリックで開いた窓は、最初の行き先がブラウザーでもよい。
  let opened = wc === main ? 0 : Date.now()
  function route(url, popup) {
    const action = navigation(service.kind, main.getURL(), url, popup)
    if (action === 'external') {
      if (popup || Date.now() - opened < 5000 || use()) shell.openExternal(url).catch(() => {})
      opened = 0
    }
    if (action === 'return') main.loadURL(url).catch(() => {})
    return action === 'allow'
  }
  wc.setWindowOpenHandler(({ url }) => {
    if (!use() || !route(url, true)) return { action: 'deny' }
    return {
      action: 'allow', createWindow: options => openPopup(service, wc, options),
      overrideBrowserWindowOptions: { webPreferences: { session: main.session, sandbox: true, contextIsolation: true } }
    }
  })
  const navigate = event => {
    if (route(event.url, false)) return
    event.preventDefault()
    if (wc !== main && isBlank(wc)) wc.close()
  }
  wc.on('will-navigate', navigate)
  wc.on('will-redirect', event => {
    if (!event.isMainFrame) return
    // 最初の転送先は組織ごとの認証画面になることがある。
    if (wc === main && !wc.getURL() && event.url.startsWith('https://')) return
    navigate(event)
  })
}

function reload(service, home = false) {
  const wc = service.view.webContents
  if (quitting || wc.isDestroyed()) return
  clearTimeout(service.retry)
  service.retry = null
  if (!home && wc.getURL()) wc.reload()
  else wc.loadURL(startURL(service)).catch(() => {}) // did-fail-load で再試行する
}

function retry(service) {
  if (quitting || service.retry) return
  service.status = '再接続中'
  const delay = [0, 1000, 5000, 15000][Math.min(service.failures++, 3)]
  service.retry = setTimeout(() => reload(service), delay)
  publish()
}

function openSession(item) {
  const { origin } = services[item.kind]
  const ses = partitionOf(item.id)
  const permit = (permission, source) =>
    !(permission === 'notifications' && muted(item)) && allowed(origin, permission, source)
  ses.setPermissionCheckHandler((_wc, permission, source) => permit(permission, source))
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const source = details.securityOrigin ?? (details.isMainFrame ? wc?.mainFrame.origin : details.requestingUrl)
    callback(permit(permission, source))
  })
  ses.setDisplayMediaRequestHandler((_request, callback) => callback(null), { useSystemPicker: true })
  notifications(ses, origin, () => select(item.id), () => muted(item))
}

function openService(item) {
  const { kind, id } = item
  const { origin } = services[kind]
  if (!views.has(id)) openSession(item)
  const view = new WebContentsView({ webPreferences: {
    session: partitionOf(id), preload: path.join(__dirname, 'service-preload.js'),
    sandbox: true, contextIsolation: true, focusOnNavigation: false
  } })
  const service = { ...item, view, unread: null, status: '読み込み中', failures: 0 }
  views.set(id, service)
  view.setVisible(false)
  win.contentView.addChildView(view)
  const wc = view.webContents
  wireLinks(service, wc)
  // ページは window.close() で自分を閉じられる。
  wc.once('destroyed', () => {
    if (quitting || win.isDestroyed()) return
    clearTimeout(service.retry)
    clearTimeout(stalled)
    win.contentView.removeChildView(view)
    if (views.get(id) !== service) return
    openService(item)
    layout()
    if (state.active === id) {
      views.get(id).view.setVisible(true)
      round(views.get(id).view, 8)
    }
    publish()
  })
  wc.ipc.on('service', event => { event.returnValue = { kind, id, mute: muteSetting(item) } })
  wc.on('unresponsive', () => {
    service.status = '応答なし'
    publish()
  })
  wc.on('responsive', () => {
    if (service.status !== '応答なし') return
    service.status = ''
    publish()
  })
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isComposing) return
    if (input.alt) {
      if (!input.meta || input.control || input.shift || !/^Arrow(Left|Right)$/.test(input.key)) return
      event.preventDefault()
      step(input.key === 'ArrowLeft' ? -1 : 1)
    } else if (input.control && !input.meta && input.key === 'Tab') {
      event.preventDefault()
      step(input.shift ? -1 : 1)
    } else if (input.meta && !input.control && !input.shift && /^[1-9]$/.test(input.key)) {
      event.preventDefault()
      if (!input.isAutoRepeat) select(state.items[Number(input.key) - 1]?.id)
    }
  })
  wc.ipc.on('unread', (event, unread) => {
    if (event.senderFrame !== wc.mainFrame || event.senderFrame.origin !== origin) return
    if (unread !== null && (!Number.isSafeInteger(unread) || unread < 0)) return
    if (service.unread === unread) return
    service.unread = unread
    publish()
  })
  wc.ipc.on('online', event => {
    if (event.senderFrame === wc.mainFrame && service.retry) reload(service)
  })
  const paused = '接続切れ・再読み込みを保留'
  wc.ipc.on('disconnected', (event, draft) => {
    if (event.senderFrame !== wc.mainFrame || wc.mainFrame.origin !== origin) return
    if (wc.isLoadingMainFrame() || service.retry) return
    if (!draft && !wc.isCurrentlyAudible() && !wc.isBeingCaptured()) return reload(service)
    if (service.status !== paused) {
      service.status = paused
      publish()
    }
  })
  wc.ipc.on('reconnected', event => {
    if (event.senderFrame !== wc.mainFrame || wc.mainFrame.origin !== origin || service.status !== paused) return
    service.status = ''
    publish()
  })
  wc.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (!isMainFrame) return
    leaving = false
    if (code !== -3) retry(service)
  })
  wc.on('render-process-gone', () => retry(service))
  // Slack の入口のページは本体へ移るだけで、題名がない。まれにそこで止まり、白いまま残る。ログイン画面には題名がある。
  let titled = false
  let leaving = false
  let stalled
  wc.on('page-title-updated', (_event, _title, explicit) => {
    if (explicit) titled = true
  })
  wc.on('did-start-navigation', event => {
    if (!event.isMainFrame || event.isSameDocument) return
    clearTimeout(stalled)
    leaving = true
  })
  wc.on('did-navigate', () => {
    titled = false
    leaving = false
    service.unread = null
    publish()
  })
  const loaded = () => {
    service.failures = 0
    service.status = ''
    publish()
  }
  wc.on('did-finish-load', () => {
    if (service.retry) return
    if (titled || leaving || !service.workspace || wc.getURL() !== startURL(service)) return loaded()
    stalled = setTimeout(() => titled ? loaded() : retry(service), 5000)
  })
  reload(service)
}

function action(event, data) {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
  switch (data?.type) {
    case 'ready':
      sidebarReady = true
      publish()
      break
    case 'drawer':
      setDrawer(data.open === true)
      break
    case 'menu':
      itemMenu(data.id)
      break
    case 'rename': {
      const item = state.items.find(entry => entry.id === data.id)
      if (!item || !rename(item, data.name)) return
      menu()
      persist()
      publish()
      break
    }
    case 'select':
      select(data.id)
      break
    case 'move':
      reorder(data.id, data.to)
      break
    case 'import':
      importLogins(data.code)
      break
    case 'add': {
      const item = add(state, data.kind, data.workspace)
      if (!item) return
      openService(item)
      layout()
      menu()
      select(item.id)
      persist()
      break
    }
  }
}

// 保存領域はページが開いている間は読み書きできないので、開き直した直後に作業する。
const pending = path.join(dir, 'transfer.pending')
const partitionOf = id => session.fromPartition(`persist:${id}`)
let incoming

async function restartWith(job) {
  try {
    fs.writeFileSync(pending, await safeStorage.encryptStringAsync(JSON.stringify(job)), { mode: 0o600 })
  } catch {
    fs.rmSync(pending, { force: true })
    dialog.showErrorBox('ログインを移せません', 'ディスクの空き容量と書き込み権限を確認してください。')
    return false
  }
  restart()
  return true
}

async function exportLogins() {
  showWindow()
  const { response } = await dialog.showMessageBox(win, {
    message: 'ログインを書き出しますか？',
    detail: 'Gmail のログインは書き出しません。新しい Mac でログインしてください。\n\nMultichat を開き直してから、暗号化したファイルの保存先を聞きます。ファイルとコードがそろうと誰でもログインできるので、取り込んだらファイルを消してください。',
    buttons: ['開き直して書き出す', 'キャンセル'], cancelId: 1
  })
  if (!response) restartWith({})
}

async function chooseImport() {
  showWindow()
  const { filePaths: [file] } = await dialog.showOpenDialog(win, {
    properties: ['openFile'], filters: [{ name: 'Multichat のログイン', extensions: ['multichat'] }]
  })
  if (!file) return
  incoming = file
  win.webContents.focus()
  win.webContents.send('code', '')
}

function importLogins(code) {
  if (!incoming || typeof code !== 'string' || quitting) return
  const file = incoming
  let payload
  try {
    payload = unseal(fs.readFileSync(file), code)
  } catch {}
  if (!payload) return win.webContents.send('code', 'コードが違うか、ファイルを読めません。')
  incoming = null
  restartWith({ payload }).then(restarted => {
    if (!restarted) incoming = file
  })
}

async function saveExport(payload) {
  const { filePath } = await dialog.showSaveDialog(win, { defaultPath: 'Multichat のログイン.multichat' })
  if (!filePath) return
  const code = newCode()
  try {
    const sealed = seal(payload, code)
    // 選んだファイルのほかを作ると、macOS がフォルダへの許可を求める。上書きでは元の権限が残るので、中身より先に絞る。
    fs.writeFileSync(filePath, '')
    fs.chmodSync(filePath, 0o600)
    fs.writeFileSync(filePath, sealed)
  } catch {
    return dialog.showErrorBox('ログインを書き出せません', '保存場所と空き容量を確認してください。')
  }
  const { response } = await dialog.showMessageBox(win, {
    message: 'ログインを書き出しました',
    detail: `コード: ${code}\n\n新しい Mac で「別の Mac のログインを取り込む…」を選び、このコードを入れてください。コードは二度と表示しません。`,
    buttons: ['コードをコピー', '閉じる'], cancelId: 1
  })
  if (!response) clipboard.writeText(code)
}

const tell = (message, detail) => () => dialog.showMessageBox(win, { message, detail })

// 窓を開いた後にすることを返す。
async function transfer() {
  let undone
  try {
    undone = rollback(dir)
  } catch {
    dialog.showErrorBox('前のログインに戻せません', 'ディスクの空き容量と書き込み権限を確かめて、もう一度開いてください。前のログインは残っています。')
    app.exit(1)
    await new Promise(() => {})
  }
  // 取り込むと前の保存領域はゴミ箱へ移るので、その前に消す。
  try {
    sweep(dir, load(dir))
  } catch {} // 次に開いたときにもう一度消す。
  const sealed = fs.existsSync(pending) && fs.readFileSync(pending)
  fs.rmSync(pending, { force: true })
  if (undone) return tell('ログインの取り込みを取り消しました', '途中で止まったので、前のログインと並び順に戻しました。空き容量と、ゴミ箱を使えるかを確かめて、もう一度試してください。')
  if (!sealed) return
  try {
    const { payload } = JSON.parse((await safeStorage.decryptStringAsync(sealed)).result)
    if (!payload) {
      const packed = await pack(dir, partitionOf)
      return () => saveExport(packed)
    }
    const failed = await unpack(dir, payload, partitionOf, old => shell.trashItem(old))
    return tell('ログインを取り込みました', (failed ? `${failed}件の Cookie は移せませんでした。` : '') +
      'ログイン画面が出たサービスだけ、ログインしてください。前のログインはゴミ箱に移しました。書き出したファイルは、もう消してかまいません。')
  } catch {
    // 保存領域を開いた後では戻せないので、もう一度開き直して戻す。
    if (interrupted(dir)) {
      app.relaunch()
      app.exit()
      await new Promise(() => {})
    }
    return tell('ログインを移せませんでした', '空き容量を確かめて、もう一度試してください。')
  }
}

async function start() {
  const finish = await transfer()
  state = load(dir)
  const bounds = state.bounds
  const visible = bounds && screen.getAllDisplays().some(({ workArea: area }) =>
    bounds.x + bounds.width > area.x + 100 && bounds.x < area.x + area.width - 100 &&
    bounds.y >= area.y && bounds.y < area.y + area.height - 50)
  win = new BrowserWindow({
    show: false, width: bounds?.width ?? 1320, height: bounds?.height ?? 840,
    ...(visible && { x: bounds.x, y: bounds.y }), minWidth: 820, minHeight: 500,
    titleBarStyle: 'hidden', trafficLightPosition: { x: 9, y: 14 },
    webPreferences: { preload: path.join(__dirname, 'sidebar-preload.js'), sandbox: true, contextIsolation: true }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('render-process-gone', () => {
    sidebarReady = false
    drawer = false
    layout()
    if (!quitting) win.webContents.reload()
  })
  win.on('resize', layout)
  const remember = () => {
    state.bounds = win.getNormalBounds()
    changed()
  }
  win.on('moved', remember)
  win.on('resized', remember)
  win.on('close', event => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })
  app.on('before-quit', event => {
    if (closed) return
    event.preventDefault()
    if (!quitting) closePages().then(() => app.quit())
  })
  app.on('activate', showWindow)
  // システム設定の「ログイン項目」でも切り替えられるので、戻ってきたら読み直す。
  app.on('did-become-active', showOpenAtLogin)
  app.on('second-instance', showWindow)
  powerMonitor.on('resume', () => {
    if (quitting) return
    scheduleResume()
    for (const service of views.values()) {
      const wc = service.view.webContents
      if (service.retry || wc.isCrashed()) reload(service)
      else wc.send('resume')
    }
  })
  ipcMain.on('action', action)
  menu()
  const assets = new Map([
    ['sidebar.html', 'text/html'], ['sidebar.css', 'text/css'], ['sidebar.js', 'text/javascript']
  ])
  protocol.handle('multichat', request => {
    const url = new URL(request.url)
    const file = url.pathname.slice(1)
    if (url.host !== 'ui' || !assets.has(file)) return new Response(null, { status: 404 })
    return new Response(fs.readFileSync(path.join(__dirname, file)), {
      headers: { 'Content-Type': assets.get(file) + '; charset=utf-8' }
    })
  })
  win.loadURL('multichat://ui/sidebar.html')
  state.items.forEach(openService)
  scheduleResume()
  layout()
  select(state.active)
  if (app.isPackaged) updates(updateReady)
  if (finish) {
    showWindow()
    finish()
  }
}

if (app.requestSingleInstanceLock()) app.whenReady().then(start)
else app.quit()
