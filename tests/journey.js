'use strict'

// Only packaged in a temporary verification build. Never load an account or contact a service.
const { app, BrowserWindow, webContents, shell, powerMonitor } = require('electron')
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
setTimeout(() => { console.error('Journey timed out'); app.exit(1) }, 100000)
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
  const count = pass === 'first' ? 5 : 6
  await until('services', async () => (await ids()).length === count && services().length === count)
  assert.equal(new Set(services().map(w => w.session)).size, count)
  assert.equal(new Set(services().map(w => w.getOSProcessId())).size, count)
  if (pass === 'restore') {
    const order = JSON.parse(fs.readFileSync(path.join(evidence, 'order.json')))
    assert.deepEqual(await ids(), order)
    assert.equal(await selected(), order[4])
    console.log('PASS restored order, selection and isolated accounts')
    return
  }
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
  await gmail.executeJavaScript(`new Promise((resolve, reject) => {
    window.socket = new WebSocket("ws://127.0.0.1:${server.address().port}/")
    socket.onopen = () => resolve(true)
    socket.onerror = () => reject(Error("loopback connection failed"))
  })`)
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
  await click('#edit')
  await click('li:nth-child(5) .service')
  await until('select second Gmail', async () => await selected() === added)
  fs.writeFileSync(path.join(evidence, 'order.json'), JSON.stringify(await ids()))
  const capture = await sidebar.capturePage({ x: 0, y: 0, width: 216, height: 540 })
  fs.writeFileSync(path.join(evidence, 'sidebar.png'), capture.toPNG())
  console.log('PASS switching, badge, external handoff, add and reorder')
}

app.whenReady().then(run).then(() => app.quit()).catch(error => {
  console.error(error)
  app.exit(1)
})
