'use strict'

// Packaged only in the temporary signed verification build.
const { app, BrowserWindow, ipcMain, session, shell } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const services = require('./services')
const { load, save, add } = require('./state')

const [profile, policy, size] = process.argv.slice(-3)
assert.equal(app.name, 'Multichat Verify')
app.setPath('userData', profile)
app.setPath('sessionData', profile)
shell.openExternal = async () => { throw Error('Unexpected external link') }
const state = load(profile)
for (const kind of ['gmail', 'slack', 'gmail', 'slack', 'discord', 'chatwork', 'messenger'].slice(0, Number(size) - 5)) {
  add(state, kind)
}
state.bounds = { x: 50, y: 60, width: 1320, height: 840 }
save(profile, state)

// Start at each service's signed-in path so the real atHome() and trim handlers run.
const startURL = services.startURL
services.startURL = item => ({
  slack: 'https://app.slack.com/client/T1',
  discord: 'https://discord.com/channels/@me'
})[item.kind] ?? startURL(item)

const { colors } = JSON.parse(fs.readFileSync(path.join(profile, 'fixture.json')))
const rgb = index => 'rgb(' + colors[index].join(',') + ')'
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').split('let socket = null;')[0]
const pages = new Map()
const trimmed = new Set()
ipcMain.on('trimmed', event => trimmed.add(event.sender.id))
app.on('session-created', ses => {
  ses.protocol.handle('https', () => {
    const index = state.items.findIndex(item => session.fromPartition('persist:' + item.id) === ses)
    assert.ok(index >= 0)
    const config = { service: 's' + index, band: 24, color: rgb(index), weight: 'heavy',
      weights: { heavy: { rows: 4000, heapMb: 50 } } }
    return new Response(html.replace('__CONFIG__', JSON.stringify(config)) + `
      window.ticks = 0
      setInterval(() => window.ticks++, 100)
      </script>`, { headers: { 'Content-Type': 'text/html' } })
  })
})
app.on('web-contents-created', (_event, wc) => {
  wc.on('did-finish-load', () => {
    if (!wc.getURL().startsWith('https:')) return
    const index = state.items.findIndex(item => session.fromPartition('persist:' + item.id) === wc.session)
    pages.set(index, wc)
  })
  if (policy !== 'current') {
    const send = wc.send.bind(wc)
    wc.send = (channel, ...args) => {
      if (channel !== 'trim') return send(channel, ...args)
      if (policy !== 'resident') send('trim', policy !== 'cache')
    }
  }
})

require('./main')
if (policy === 'resident' || policy === 'previous') app.commandLine.appendSwitch('disable-background-timer-throttling')
if (policy === 'timers' || policy === 'cache') app.commandLine.removeSwitch('disable-background-timer-throttling')

const reply = data => console.log('DAILY ' + JSON.stringify(data))
async function drive() {
  while (pages.size !== state.items.length) await delay(50)
  const pids = state.items.map((_, index) => pages.get(index).getOSProcessId())
  assert.equal(new Set(pids).size, state.items.length)
  // Only the isolated verification window, before the first measured switch.
  const win = BrowserWindow.getAllWindows()[0]
  win.show()
  app.focus({ steal: true })
  win.moveTop()
  win.focus()
  await delay(250)
  reply({ pids, timerOverride: app.commandLine.hasSwitch('disable-background-timer-throttling') })
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const { index, color } = JSON.parse(line)
    if (color === undefined) {
      const source = pages.get(index)
      for (const type of ['keyDown', 'keyUp']) {
        source.sendInputEvent({ type, keyCode: 'Tab', modifiers: ['control'] })
      }
      continue
    }
    const wc = pages.get(index)
    const ticks = await wc.executeJavaScript(`(() => {
      if (!document.hidden) throw Error('Target must be hidden')
      document.querySelector('.row:last-child .text').textContent = 'New message ' + ${color}
      document.querySelector('#band').style.backgroundColor = '${rgb(color)}'
      return window.ticks
    })()`)
    reply({ ticks, trimmed: trimmed.delete(wc.id) })
  }
  app.quit()
}
setTimeout(() => app.exit(1), 180000).unref()
app.whenReady().then(drive).catch(error => { console.error(error); app.exit(1) })
