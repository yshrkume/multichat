'use strict'

// Only packaged in a temporary verification build. Never load an account or contact a service.
const { app, BrowserWindow, webContents, shell, powerMonitor, Menu, nativeTheme } = require('electron')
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
shell.openExternal = async url => { external.push(url) }
app.on('session-created', session => {
  session.protocol.handle('https', request => {
    const site = new URL(request.url).hostname
    const title = site === 'mail.google.com' ? 'Inbox (13) - Gmail' : '(7) Discord'
    return new Response('<!doctype html><meta charset=utf-8><title>' + title +
      '</title><h1>' + site + '</h1><a href="https://example.org/away">外部リンク</a>',
      { headers: { 'Content-Type': 'text/html' } })
  })
})

process.on('uncaughtException', error => { console.error(error); app.exit(1) })
setTimeout(() => { console.error('Journey timed out'); app.exit(1) }, 150000)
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
  const count = pass === 'first' ? 5 : 7
  await until('services', async () => (await ids()).length === count && services().length === count)
  assert.equal(new Set(services().map(w => w.session)).size, count)
  assert.equal(new Set(services().map(w => w.getOSProcessId())).size, count)
  const renamed = () => js('document.querySelector("li:nth-child(5) .service").title.includes("仕事用") && document.querySelector("li:nth-child(5) .service").title.includes("ミュート")')
  const command = label => Menu.getApplicationMenu().items.flatMap(i => i.submenu?.items || []).find(i => i.label === label).click()
  const accountNumbers = () => js('Array.from(document.querySelectorAll(".account:not([hidden])"), n => n.textContent)')
  const paused = () => Menu.getApplicationMenu().items.some(i => i.label === '通知（停止中）')
  if (pass === 'restore') {
    assert.deepEqual(await accountNumbers(), ['1', '1', '2', '2'])
    assert.ok(paused())
    command('通知を再開')
    assert.ok(!paused())
    assert.ok(await renamed())
    const order = JSON.parse(fs.readFileSync(path.join(evidence, 'order.json')))
    assert.deepEqual(await ids(), order)
    assert.equal(await selected(), order[4])
    console.log('PASS restored order, selection and isolated accounts')
    return
  }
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
  // ページ内から件数を通知できないときでも、クライアントのタイトルで補える。
  slack.ipc.removeAllListeners('unread')
  await slack.loadURL('https://app.slack.com/client/T1')
  await slack.executeJavaScript('document.title = "general (Channel) - Team - 12 new items - Slack"')
  await until('Slack title fallback', () => js('document.querySelector("[data-id=slack] .badge").innerText === "12"'))
  await slack.executeJavaScript('history.pushState({}, "", "/signin")')
  await until('Slack title cleared', () => js('document.querySelector("[data-id=slack] .badge").hidden'))
  console.log('PASS Slack count without page IPC, cleared on same-origin sign-out')
  await click('[data-id=gmail] .service')
  await until('select Gmail', async () => await selected() === 'gmail')
  await until('Gmail unread', () => js('document.querySelector("[data-id=gmail] .badge").innerText === "13"'))
  const gmail = services().find(w => w.getURL().startsWith('https://mail.google.com/'))
  await gmail.executeJavaScript('document.querySelector("a").click()', true)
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
  await click('[data-id=gmail] .service')
  await until('return to Gmail', async () => await selected() === 'gmail')
  console.log('PASS draft retained on resume signal, logout badge cleared, shortcut')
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
  await js('const kindField = document.querySelector("#kind"); kindField.value="gmail"; kindField.dispatchEvent(new Event("change"))')
  await click('[type=submit]')
  await until('add Gmail', async () => (await ids()).length === 6 && services().length === 6)
  const added = (await ids())[5]
  await click('#edit')
  await click('li:last-child button:nth-child(2)')
  await until('move account', async () => (await ids())[4] === added)
  await click('li:nth-child(5) .down')
  await until('focus moves off disabled control', () => js('document.activeElement.matches("li:last-child .up")'))
  await click('li:last-child .up')
  await until('move back', async () => (await ids())[4] === added)
  await click('#edit')
  await click('li:nth-child(5) .service')
  await until('select second Gmail', async () => await selected() === added)
  await click('li:nth-child(5) button:last-child')
  await js('document.querySelector("#name").value = "Gmail 10"')
  await click('#save')
  await until('ambiguous alias', () => js('document.querySelector("li:nth-child(5) .service").title.includes("Gmail 10")'))
  command('サービスを検索')
  await until('alias search', () => js('document.activeElement.id === "search"'))
  await sidebar.insertText('Ｇｍａｉｌ　１')
  assert.deepEqual(await js('Array.from(document.querySelectorAll("li:not([hidden])"), row => row.dataset.id)'), ['gmail'])
  await js('document.querySelector("#search").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))')
  await click('li:nth-child(5) button:last-child')
  await js('document.querySelector("#name").value = "仕事用"')
  await click('#mute')
  await click('#save')
  await until('rename and mute', renamed)
  assert.ok(!await js('document.querySelector("[data-id=gmail] .service").title.includes("ミュート")'))
  await click('#add')
  await js('kindField.value="slack"; kindField.dispatchEvent(new Event("change")); document.querySelector("#workspace").value="test-two"')
  await click('#addition [type=submit]')
  await until('add Slack', async () => (await ids()).length === 7 && services().length === 7)
  const capture = async (name, width) => {
    await delay(220)
    const image = await sidebar.capturePage({ x: 0, y: 0, width, height: 600 })
    fs.writeFileSync(path.join(evidence, name + '.png'), image.toPNG())
  }
  await click('#compact')
  await until('compact', () => win.contentView.children.every(view => view.getBounds().x === 64))
  assert.deepEqual(await accountNumbers(), ['1', '1', '2', '2'])
  await capture('compact', 64)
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
  assert.ok(win.contentView.children.every(view => view.getBounds().x === 216))
  const second = services().find(w => w !== gmail && w.getURL().startsWith('https://mail.google.com'))
  command('拡大')
  assert.equal(second.zoomLevel, 1)
  assert.equal(gmail.zoomLevel, 0)
  command('実際のサイズ')
  assert.equal(second.zoomLevel, 0)
  nativeTheme.themeSource = 'dark'
  await capture('dark', 216)
  nativeTheme.themeSource = 'light'
  await capture('sidebar', 216)
  console.log('PASS rename, mute, compact, search, zoom, light and dark')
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
  fs.writeFileSync(path.join(evidence, 'order.json'), JSON.stringify(await ids()))
  console.log('PASS switching, badge, external handoff, add and reorder')
}

app.whenReady().then(run).then(() => app.quit()).catch(error => {
  console.error(error)
  app.exit(1)
})
