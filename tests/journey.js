'use strict'

// Only packaged in a temporary verification build. Never load an account or contact a service.
const { app, BrowserWindow, webContents, shell, powerMonitor, session, Menu, nativeTheme, dialog, autoUpdater } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const http = require('node:http')
const { createHash } = require('node:crypto')
const [profile, evidence, pass] = process.argv.slice(-3)
assert.equal(app.name, 'Multichat Verify')
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const external = []
let stalled = 0
shell.openExternal = async url => { external.push(url) }
const html = (body, headers) => new Response('<!doctype html><meta charset=utf-8>' + body, { headers: { 'Content-Type': 'text/html', ...headers } })
app.on('session-created', created => {
  created.protocol.handle('https', request => {
    const url = new URL(request.url)
    const site = url.hostname
    if (url.pathname === '/worker.js') {
      return new Response('self.oninstall = () => skipWaiting()', { headers: { 'Content-Type': 'text/javascript' } })
    }
    // 本物と同じ COOP。別プロセスへ移るときに、動いている Worker のプロセスが使われる。
    if (site === 'test-two.slack.com') {
      // 最初の1回は、本体へ移らずに止まる。
      if (pass === 'first' && !stalled++) return html('')
      return html('<script>location.replace("https://app.slack.com/client/T2")</script>', { 'Cross-Origin-Opener-Policy': 'same-origin' })
    }
    if (site === 'app.slack.com') {
      return html('<title>general (Channel) - Team - Slack</title><script>window.worker = navigator.serviceWorker.register("/worker.js")</script>')
    }
    if (site === 'frame.example') return html('<style>*{margin:0}button{width:300px;height:200px}</style><button>')
    const title = site === 'mail.google.com' ? 'Inbox (13) - Gmail' : '(7) Discord'
    return html('<title>' + title + '</title><h1>' + site + '</h1><a href="https://example.org/away">外部リンク</a>')
  })
})

process.on('uncaughtException', error => { console.error(error); app.exit(1) })
setTimeout(() => { console.error('Journey timed out'); app.exit(1) }, 150000)
// OS のメニューは操作できないので、開いた内容を受け取って項目を選ぶ。
let popup
Menu.prototype.popup = function () { popup = this }
// 実際の Slack では Service Worker のプロセスが先に動き、画面がそこへ載る。同じ順序を作る。
let workers
if (pass === 'restore') {
  const slack = JSON.parse(fs.readFileSync(path.join(evidence, 'order.json'))).at(-1)
  const ready = app.whenReady().then(async () => {
    await session.fromPartition('persist:' + slack).serviceWorkers.startWorkerForScope('https://app.slack.com/')
    workers = app.getAppMetrics().filter(({ type }) => type === 'Tab').map(({ pid }) => pid)
  })
  app.whenReady = () => ready
}
// 保存先の選択と案内は、画面の代わりに答える。
const transferFile = path.join(evidence, 'login.multichat')
const codeFile = path.join(evidence, 'code.txt')
const messages = []
let answer = 0
// 取り込みだけは本当に開き直す。開き直した側の出力は端末に届かないので、ファイルに書く。
const relaunch = app.relaunch.bind(app)
app.relaunch = () => {
  if (pass === 'receive') relaunch({ args: [profile, evidence, 'import'] })
}
if (pass === 'import') {
  const log = line => fs.appendFileSync(path.join(evidence, 'import.log'), (line?.stack ?? line) + '\n')
  console.log = console.error = log
  app.on('quit', (_event, code) => log('exit ' + code))
  process.on('exit', code => log('exit ' + code))
}
shell.trashItem = async old => fs.rmSync(old, { recursive: true })
dialog.showMessageBox = async (_win, options) => {
  messages.push(options)
  return { response: options.message.endsWith('ました') ? 1 : answer }
}
dialog.showSaveDialog = async () => {
  // 誰でも読める古いファイルに上書きする。
  fs.writeFileSync(transferFile, 'old')
  fs.chmodSync(transferFile, 0o666)
  return { filePath: transferFile }
}
// この Mac のログイン項目は変えない。
const login = { openAtLogin: false, status: 'not-registered', blocked: false }
app.getLoginItemSettings = () => ({ openAtLogin: login.openAtLogin, status: login.status })
app.setLoginItemSettings = ({ openAtLogin }) => {
  login.openAtLogin = openAtLogin && !login.blocked
  login.status = !openAtLogin ? 'not-registered' : login.blocked ? 'requires-approval' : 'enabled'
}
// 更新は scripts/verify-update で確かめる。
autoUpdater.checkForUpdates = () => {}
dialog.showOpenDialog = async () => ({ filePaths: [transferFile] })
require('./main')

async function until(name, test, timeout = 12000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await test()) return
    await delay(80)
  }
  throw new Error('Timeout: ' + name)
}

async function run() {
  await until('window', () => BrowserWindow.getAllWindows().length)
  const win = BrowserWindow.getAllWindows()[0]
  const sidebar = win.webContents
  const js = source => sidebar.executeJavaScript(source, true)
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const services = () => webContents.getAllWebContents().filter(w => w.getURL().startsWith('https:'))
  const selected = () => js('document.querySelector("[aria-current=true]")?.closest("li").dataset.id')
  const ids = () => js('Array.from(document.querySelectorAll("li"), row => row.dataset.id)')
  await until('sidebar', () => sidebar.getURL().endsWith('/sidebar.html') && !sidebar.isLoading())
  const count = ['first', 'receive'].includes(pass) ? 5 : 7
  await until('services', async () => (await ids()).length === count && services().length === count)
  assert.equal(new Set(services().map(w => w.session)).size, count)
  assert.equal(new Set(services().map(w => w.getOSProcessId())).size, count)
  const renamed = () => js('document.querySelector("li:nth-child(5) .service").title.includes("仕事用") && document.querySelector("li:nth-child(5) .service").title.includes("ミュート")')
  const command = label => Menu.getApplicationMenu().items.flatMap(i => i.submenu?.items || []).find(i => i.label === label).click()
  const toneList = () => js('Array.from(document.querySelectorAll(".mark"), mark => mark.dataset.kind + " " + mark.dataset.tone)')
  const drawer = open => until('drawer ' + open, () => js('document.body.classList.contains("rail") !== ' + open).then(done =>
    done && win.contentView.children.every(view => view.getBounds().x === (open ? 232 : 76))))
  const choose = async (id, ...labels) => {
    popup = null
    await js('document.querySelector(' + JSON.stringify('[data-id="' + id + '"] .service') + ').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))')
    await until('context menu', () => popup)
    const item = labels.reduce((menu, label) => (menu.items ?? menu.submenu.items).find(entry => entry.label === label), popup)
    assert.ok(item.enabled)
    item.click()
  }
  const paused = () => Menu.getApplicationMenu().items.some(i => i.label === '通知（停止中）')
  if (pass === 'restore') {
    const removed = fs.readFileSync(path.join(evidence, 'removed.txt'), 'utf8')
    assert.ok(!fs.existsSync(path.join(profile, 'Partitions', removed)))
    assert.deepEqual(await toneList(), ['slack white', 'gmail black', 'chatwork white', 'discord brand', 'gmail black', 'messenger white', 'slack black'])
    assert.ok(paused())
    command('通知を再開')
    assert.ok(!paused())
    assert.ok(await renamed())
    const order = JSON.parse(fs.readFileSync(path.join(evidence, 'order.json')))
    assert.deepEqual(await ids(), order)
    assert.equal(await selected(), order[4])
    const discord = services().find(w => w.getURL().startsWith('https://discord.com/'))
    assert.equal(await discord.executeJavaScript('localStorage.saved'), 'yes')
    console.log('PASS page saved its state while quitting')
    const client = () => services().find(w => w.getURL().endsWith('/client/T2'))
    await until('Slack client', client)
    const slack = client()
    assert.ok(workers.includes(slack.getOSProcessId()), 'Slack did not open in the process its worker started')
    await until('Slack count in a worker process', () => js('document.querySelector("li:last-child .service").title.endsWith("未読0件")'))
    await slack.executeJavaScript('navigator.setAppBadge(5)')
    await until('Slack page hooks', () => js('document.querySelector("li:last-child .badge").innerText === "5"'))
    console.log('PASS Slack reports through a renderer its worker started')
    console.log('PASS restored order, selection and isolated accounts')
    await session.fromPartition('persist:' + order[4]).cookies.set({
      url: 'https://mail.google.com/', name: 'sid', value: 'google', secure: true, httpOnly: true, expirationDate: 4e9
    })
    await session.fromPartition('persist:chatwork').cookies.set({
      url: 'https://www.chatwork.com/', name: 'sid', value: 'second', secure: true, httpOnly: true, expirationDate: 4e9
    })
    const messenger = services().find(w => w.getURL().startsWith('https://www.facebook.com/'))
    await messenger.executeJavaScript('localStorage.setItem("device", "yes")')
    command('ログインを別の Mac へ書き出す…')
    await new Promise(() => {})
  }
  if (pass === 'export') {
    await until('exported', () => messages.length)
    assert.equal(messages[0].message, 'ログインを書き出しました')
    fs.writeFileSync(codeFile, /コード: (\S+)/.exec(messages[0].detail)[1])
    assert.equal(fs.statSync(transferFile).mode & 0o777, 0o600)
    assert.ok(!fs.readFileSync(transferFile).includes('second'))
    assert.ok(!fs.existsSync(path.join(profile, 'transfer.pending')))
    console.log('PASS exported the sign-ins to one encrypted file')
    return
  }
  if (pass === 'receive') {
    command('別の Mac のログインを取り込む…')
    await until('code dialog', () => js('document.querySelector("#transfer").open'))
    const enter = async code => {
      await js('document.querySelector("#code").value = ' + JSON.stringify(code) + '; document.querySelector("#code").dispatchEvent(new Event("input"))')
      await click('#transfer [type=submit]')
    }
    await enter('WRONG-WRONG-WRONG-WRONG')
    await until('wrong code', () => js('document.querySelector("#code").validationMessage.includes("コードが違う")'))
    const image = await sidebar.capturePage({ x: 0, y: 0, width: 232, height: 600 })
    fs.writeFileSync(path.join(evidence, 'transfer.png'), image.toPNG())
    console.log('PASS refused a wrong code')
    await enter(fs.readFileSync(codeFile, 'utf8').toLowerCase())
    await new Promise(() => {})
  }
  if (pass === 'import') {
    await until('imported', () => messages.length)
    assert.equal(messages[0].message, 'ログインを取り込みました')
    assert.ok(!messages[0].detail.includes('移せません'))
    const order = JSON.parse(fs.readFileSync(path.join(evidence, 'order.json')))
    assert.deepEqual(await ids(), order)
    const jar = id => session.fromPartition('persist:' + id).cookies.get({ name: 'sid' })
    const [cookie] = await jar('chatwork')
    assert.deepEqual([cookie.value, cookie.hostOnly, cookie.httpOnly, cookie.secure], ['second', true, true, true])
    assert.deepEqual(await jar(order[4]), [])
    const page = site => services().find(w => w.getURL().startsWith(site))
    await until('pages', () => page('https://discord.com/') && page('https://www.facebook.com/'))
    assert.equal(await page('https://discord.com/').executeJavaScript('localStorage.saved'), 'yes')
    assert.equal(await page('https://www.facebook.com/').executeJavaScript('localStorage.getItem("device")'), null)
    console.log('PASS signed in on the other Mac, Gmail sign-in and Messenger key left behind')
    return
  }
  if (pass === 'reopen') {
    const [cookie] = await session.fromPartition('persist:chatwork').cookies.get({ name: 'sid' })
    assert.equal(cookie?.value, 'second')
    assert.ok(cookie.expirationDate > Date.now() / 1000)
    assert.deepEqual(messages, [])
    console.log('PASS imported sign-in survives a restart')
    return
  }
  const checked = () => Menu.getApplicationMenu().getMenuItemById('login').checked
  assert.ok(Menu.getApplicationMenu().getMenuItemById('login').enabled)
  assert.ok(!checked())
  command('ログイン時に開く')
  assert.deepEqual([login.openAtLogin, checked()], [true, true])
  command('ログイン時に開く')
  assert.deepEqual([login.openAtLogin, checked(), external], [false, false, []])
  login.blocked = true
  command('ログイン時に開く')
  assert.ok(!checked())
  await until('Login Items settings', () => external.length)
  assert.deepEqual(external.splice(0), ['x-apple.systempreferences:com.apple.LoginItems-Settings.extension'])
  login.openAtLogin = true
  app.emit('did-become-active')
  assert.ok(checked())
  command('15分すべての通知を停止')
  assert.ok(checked())
  command('通知を再開')
  console.log('PASS open at login follows the menu and System Settings')
  await click('#add')
  await until('add dialog', () => js('document.querySelector("#addition").open'))
  await js('document.querySelector("#kind").value = "discord"; document.querySelector("#kind").dispatchEvent(new Event("change"))')
  await click('#addition [type=submit]')
  await until('add Discord', () => services().length === 6)
  const extra = (await ids())[5]
  await until('select the new account', async () => await selected() === extra)
  fs.writeFileSync(path.join(evidence, 'removed.txt'), extra)
  const jar = session.fromPartition('persist:' + extra).cookies
  await jar.set({ url: 'https://discord.com/', name: 'sid', value: 'gone', secure: true, expirationDate: 4e9 })
  answer = 1
  await choose(extra, '削除…')
  await until('delete dialog', () => messages.length)
  await delay(250)
  assert.equal((await ids()).length, 6)
  answer = 0
  await choose(extra, '削除…')
  await until('deleted account', async () => (await ids()).length === 5 && services().length === 5)
  await until('deleted sign-in', async () => !(await jar.get({})).length)
  assert.equal(await selected(), 'slack')
  assert.equal(win.contentView.children.length, 5)
  assert.match(messages.pop().message, /「Discord 2」を削除/)
  messages.length = 0
  console.log('PASS deleted one account and its sign-in after asking')
  const discord = services().find(w => w.getURL().startsWith('https://discord.com/'))
  await discord.loadURL('https://discord.com/channels/@me')
  const discordBadge = () => js('document.querySelector("[data-id=discord] .badge").innerText')
  await until('Discord initial count', async () => await discordBadge() === '7')
  await discord.executeJavaScript('document.head.replaceWith(document.createElement("head"))')
  await discord.executeJavaScript('document.title = "(23) Discord"')
  await until('Discord replacement head', async () => await discordBadge() === '23')
  await discord.executeJavaScript('history.pushState({}, "", "/login")')
  await until('Discord sign-out', () => js('document.querySelector("[data-id=discord] .badge").hidden'))
  console.log('PASS Discord title replacement and logout')
  const slack = services().find(w => w.getURL() === 'https://slack.com/signin')
  await slack.loadURL('https://app.slack.com/client/T1')
  const slackTitle = () => js('document.querySelector("[data-id=slack] .service").title')
  await until('Slack zero', async () => (await slackTitle()).endsWith('未読0件'))
  await slack.executeJavaScript('document.title = "general (Channel) - Team - 12 new items - Slack"')
  await until('Slack count', () => js('document.querySelector("[data-id=slack] .badge").innerText === "12"'))
  await slack.executeJavaScript('history.pushState({}, "", "/signin")')
  await until('Slack title cleared', () => js('document.querySelector("[data-id=slack] .badge").hidden'))
  console.log('PASS Slack zero and count, cleared on same-origin sign-out')
  await click('[data-id=gmail] .service')
  await until('select Gmail', async () => await selected() === 'gmail')
  await until('Gmail unread', () => js('document.querySelector("[data-id=gmail] .badge").innerText === "13"'))
  const gmail = services().find(w => w.getURL().startsWith('https://mail.google.com/'))
  await gmail.executeJavaScript('document.querySelector("a").click()')
  await delay(250)
  assert.deepEqual(external, [])
  await gmail.executeJavaScript('document.querySelector("a").focus()')
  for (const type of ['keyDown', 'char', 'keyUp']) gmail.sendInputEvent({ type, keyCode: 'Enter' })
  await until('external browser handoff', () => external.includes('https://example.org/away'))
  assert.ok(gmail.getURL().startsWith('https://mail.google.com/'))
  await gmail.executeJavaScript('window.draft = "未送信"')
  powerMonitor.emit('resume')
  await delay(250)
  assert.equal(await gmail.executeJavaScript('window.draft'), '未送信')
  await gmail.loadURL('https://mail.google.com/logout')
  await until('clear badge', () => js('document.querySelector("[data-id=gmail] .badge").hidden'))
  await gmail.loadURL('https://mail.google.com/')
  await until('badge restored', () => js('!document.querySelector("[data-id=gmail] .badge").hidden'))
  gmail.sendInputEvent({ type: 'keyDown', keyCode: '3', modifiers: ['meta'] })
  gmail.sendInputEvent({ type: 'keyUp', keyCode: '3', modifiers: ['meta'] })
  await until('shortcut', async () => await selected() === 'chatwork')
  const chatwork = services().find(w => w.getURL().includes('chatwork'))
  chatwork.sendInputEvent({ type: 'keyDown', keyCode: 'Left', modifiers: ['meta', 'alt', 'shift'] })
  await delay(250)
  assert.equal(await selected(), 'chatwork')
  chatwork.sendInputEvent({ type: 'keyDown', keyCode: 'Left', modifiers: ['meta', 'alt'] })
  await until('previous service', async () => await selected() === 'gmail')
  gmail.sendInputEvent({ type: 'keyDown', keyCode: 'Right', modifiers: ['meta', 'alt'] })
  await until('next service', async () => await selected() === 'chatwork')
  await click('[data-id=gmail] .service')
  await until('return to Gmail', async () => await selected() === 'gmail')
  console.log('PASS draft retained on resume signal, logout badge cleared, shortcut')
  // 別サイトの枠は、ページが操作されたときに1つだけ窓を開ける。空のままの窓は見せない。
  await gmail.loadURL('https://mail.google.com/')
  await gmail.executeJavaScript(`new Promise(resolve => {
    const frame = document.createElement('iframe')
    frame.style = 'position:fixed;left:0;top:0;width:300px;height:200px;border:0'
    frame.src = 'https://frame.example/'
    frame.onload = () => resolve(true)
    document.body.append(frame)
  })`)
  await delay(5100) // 直前のキー入力を忘れるまで待つ。
  external.length = 0
  const frame = gmail.mainFrame.frames[0]
  const popups = () => BrowserWindow.getAllWindows().filter(w => w !== win)
  await frame.executeJavaScript('open("https://example.org/ad"); open("about:blank"); true')
  await delay(250)
  assert.deepEqual([external, popups()], [[], []])
  // 通知のクリックはページへの入力にならない。
  gmail.ipc.emit('notification-click', {})
  await gmail.executeJavaScript('open("https://example.org/notice"); open("https://example.org/ad"); true')
  await until('link from a notification', () => external.length)
  assert.deepEqual(external.splice(0), ['https://example.org/notice'])
  gmail.debugger.attach()
  const press = async code => {
    await frame.executeJavaScript(`document.querySelector('button').onclick = () => { ${code} }; true`)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await gmail.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: 100, y: 100, button: 'left', clickCount: 1 })
    }
  }
  await frame.executeJavaScript('document.querySelector("button").onmousedown = () => { open("https://example.org/1") }; true')
  await press('open("https://example.org/2")')
  await until('one link per click', () => external.length)
  await frame.executeJavaScript('document.querySelector("button").onmousedown = null; true')
  await press('window.made = open("about:blank", "", "frame=no,alwaysOnTop=yes,width=500,height=400")')
  await until('popup', () => popups().length)
  await delay(250)
  const [made] = popups()
  assert.deepEqual([external, made.isVisible(), made.isAlwaysOnTop()], [['https://example.org/1'], false, false])
  assert.notDeepEqual(made.getContentSize(), made.getSize())
  await frame.executeJavaScript('made.location = "about:blank?1"; true')
  await until('another blank page', () => made.webContents.getURL().endsWith('?1'))
  await delay(250)
  assert.ok(!made.isVisible())
  await frame.executeJavaScript('made.location = "https://accounts.google.com/"; true')
  await until('popup shown at a sign-in page', () => made.isVisible())
  made.destroy()
  gmail.debugger.detach()
  win.focus()
  console.log('PASS outside frames open one window per click, hidden while blank')
  chatwork.ipc.emit('notification-click', {})
  await chatwork.executeJavaScript('open("about:blank"); true')
  await until('window of the page', () => popups().length)
  await chatwork.executeJavaScript('window.close()').catch(() => {})
  await until('page that closed itself', () => chatwork.isDestroyed() && !popups().length && services().some(w => w.getURL().includes('chatwork')))
  await click('[data-id=chatwork] .service')
  await until('select reopened page', async () => await selected() === 'chatwork')
  await click('[data-id=gmail] .service')
  await until('return to Gmail', async () => await selected() === 'gmail')
  console.log('PASS a page that closes itself comes back')
  const server = http.createServer()
  let socket
  server.on('upgrade', (request, client) => {
    socket = client
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] +
      '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    client.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const connect = () => gmail.executeJavaScript(`new Promise((resolve, reject) => {
    window.socket = new WebSocket("ws://127.0.0.1:${server.address().port}/")
    socket.onopen = () => resolve(true)
    socket.onerror = () => reject(Error("loopback connection failed"))
  })`)
  await connect()
  await gmail.executeJavaScript('const field = document.createElement("textarea"); document.body.append(field); field.focus()')
  await gmail.insertText('編集中')
  socket.destroy()
  powerMonitor.emit('resume')
  await until('protect edited draft', () => js('document.querySelector("[data-id=gmail]").innerText.includes("再読み込みを保留")'), 60000)
  assert.equal(await gmail.executeJavaScript('field.value'), '編集中')
  await connect()
  await until('resume after reconnect', async () => !await js('document.querySelector("[data-id=gmail]").innerText.includes("再読み込みを保留")'))
  await gmail.executeJavaScript('field.remove()')
  console.log('PASS draft survives interrupted socket and reconnect')
  const beforeLoss = await gmail.executeJavaScript('performance.timeOrigin')
  socket.destroy()
  server.close()
  powerMonitor.emit('resume')
  await until('stale connection recovery', () => gmail.executeJavaScript(
    'performance.timeOrigin > ' + beforeLoss + ' && document.querySelector("h1")?.innerText === "mail.google.com"'
  ), 60000)
  console.log('PASS dropped loopback connection recovered after resume')
  const others = services().filter(w => w !== gmail).map(w => [w, w.getOSProcessId()])
  const start = Date.now()
  const gmailSession = gmail.session
  const oldPid = gmail.getOSProcessId()
  gmail.forcefullyCrashRenderer()
  await until('renderer recovery', async () => {
    const page = services().find(w => w.session === gmailSession)
    return page && page.getOSProcessId() !== oldPid && !page.isCrashed() && !page.isLoading() &&
      await page.executeJavaScript('document.querySelector("h1")?.innerText === "mail.google.com"')
  }, 60000)
  for (const [w, pid] of others) assert.equal(w.getOSProcessId(), pid)
  console.log('PASS renderer recovery ms', Date.now() - start)
  await click('#add')
  await until('add dialog', () => js('document.querySelector("#addition").open'))
  await js('const kindField = document.querySelector("#kind"); kindField.value="gmail"; kindField.dispatchEvent(new Event("change"))')
  await click('[type=submit]')
  await until('add Gmail', async () => (await ids()).length === 6 && services().length === 6)
  const added = (await ids())[5]
  await drawer(false)
  await choose(added, '上へ移動')
  await until('move account', async () => (await ids())[4] === added)
  await click('li:nth-child(5) .service')
  await until('select second Gmail', async () => await selected() === added)
  const pageWidth = win.contentView.children[0].getBounds().width
  await choose(added, '表示名を変更…')
  await until('rename dialog', () => js('document.querySelector("#settings").open'))
  await drawer(true)
  assert.ok(win.contentView.children.every(view => view.getBounds().width === pageWidth))
  await js('document.querySelector("#name").value = "Gmail 10"')
  await click('#save')
  await until('ambiguous alias', () => js('document.querySelector("li:nth-child(5) .service").title.includes("Gmail 10")'))
  await drawer(false)
  command('サービスを検索')
  await until('alias search', () => js('document.activeElement.id === "search"'))
  await sidebar.insertText('Ｇｍａｉｌ　１')
  assert.deepEqual(await js('Array.from(document.querySelectorAll("li:not([hidden])"), row => row.dataset.id)'), ['gmail'])
  await js('document.querySelector("#search").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))')
  await drawer(false)
  await choose(added, '表示名を変更…')
  await until('rename dialog', () => js('document.querySelector("#settings").open'))
  await js('document.querySelector("#name").value = "仕事用"')
  await click('#save')
  await drawer(false)
  await choose(added, '通知をミュート')
  await until('rename and mute', renamed)
  assert.ok(!await js('document.querySelector("[data-id=gmail] .service").title.includes("ミュート")'))
  await click('#add')
  await until('add dialog', () => js('document.querySelector("#addition").open'))
  await js('kindField.value="slack"; kindField.dispatchEvent(new Event("change")); document.querySelector("#workspace").value="test-two"')
  await click('#addition [type=submit]')
  await until('add Slack', async () => (await ids()).length === 7 && services().length === 7)
  const secondSlack = services().find(w => w !== slack && w.getURL().includes('slack.com'))
  await until('Slack client', () => secondSlack.getURL().endsWith('/client/T2') && !secondSlack.isLoading())
  assert.equal(stalled, 2)
  console.log('PASS stalled Slack entry page reloads by itself')
  await secondSlack.executeJavaScript('worker.then(() => navigator.serviceWorker.ready).then(() => true)')
  const capture = async (name, width) => {
    await delay(220)
    const image = await sidebar.capturePage({ x: 0, y: 0, width, height: 600 })
    fs.writeFileSync(path.join(evidence, name + '.png'), image.toPNG())
  }
  await drawer(false)
  const initial = ['slack white', 'gmail white', 'chatwork brand', 'discord brand', 'gmail black', 'messenger white', 'slack black']
  assert.deepEqual(await toneList(), initial)
  await capture('rail', 76)
  await choose('gmail', 'アイコンの背景', '黒')
  await choose('chatwork', 'アイコンの背景', '白')
  await until('tones', async () => (await toneList()).slice(1, 3).join() === 'gmail black,chatwork white')
  assert.deepEqual((await toneList()).toSpliced(1, 2), initial.toSpliced(1, 2))
  console.log('PASS icon backgrounds change one account at a time')
  command('サービスを検索')
  await until('search focus', () => js('document.activeElement.id === "search"'))
  await sidebar.insertText('Ｇｍａｉｌ ２')
  await until('exact account number', () => js('document.querySelector("li:not([hidden])")?.dataset.id === ' + JSON.stringify(added)))
  await js('document.querySelector("#search").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }))')
  assert.notEqual(await selected(), added)
  await js('document.querySelector("#search").select()')
  await sidebar.insertText('仕事')
  await until('filtered', () => js('document.querySelectorAll("li:not([hidden])").length === 1'))
  sidebar.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
  sidebar.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
  await until('search selects account', async () => await selected() === added)
  await drawer(false)
  const second = services().find(w => w !== gmail && w.getURL().startsWith('https://mail.google.com'))
  command('拡大')
  assert.equal(second.zoomLevel, 1)
  assert.equal(gmail.zoomLevel, 0)
  command('実際のサイズ')
  assert.equal(second.zoomLevel, 0)
  nativeTheme.themeSource = 'dark'
  await capture('rail-dark', 76)
  command('サービスを検索')
  await drawer(true)
  await capture('drawer-dark', 232)
  nativeTheme.themeSource = 'light'
  await capture('drawer', 232)
  await js('document.querySelector("#search").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))')
  await drawer(false)
  console.log('PASS rename, mute, drawer, search, zoom, light and dark')
  command('15分すべての通知を停止')
  assert.ok(paused())
  assert.equal(await gmail.executeJavaScript('Notification.permission'), 'denied')
  command('通知を再開')
  assert.equal(await gmail.executeJavaScript('Notification.permission'), 'granted')
  assert.equal(await second.executeJavaScript('Notification.permission'), 'denied')
  command('15分すべての通知を停止')
  // Advance only the verification process clock, never the Mac's system time.
  const now = Date.now
  try {
    Date.now = () => now() + 16 * 60000
    powerMonitor.emit('resume')
    assert.ok(!paused())
  } finally {
    Date.now = now
  }
  assert.equal(await gmail.executeJavaScript('Notification.permission'), 'granted')
  assert.equal(await second.executeJavaScript('Notification.permission'), 'denied')
  command('1時間すべての通知を停止')
  console.log('PASS temporary pause, resume and individual mute')
  // Discord は閉じる直前にログインを保存領域へ書き戻す。届かないと次の起動でログアウトしている。
  await discord.executeJavaScript('addEventListener("beforeunload", event => { if (event.isTrusted) localStorage.saved = "yes" })')
  fs.writeFileSync(path.join(evidence, 'order.json'), JSON.stringify(await ids()))
  console.log('PASS switching, badge, external handoff, add and reorder')
}

app.whenReady().then(run).then(() => app.quit()).catch(error => {
  console.error(error)
  app.exit(1)
})
