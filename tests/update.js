'use strict'

// Only packaged in temporary verification builds. The old version serves the new one to itself, so nothing leaves this Mac.
const { app, autoUpdater, dialog, Menu, session } = require('electron')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

// 更新で開き直した側は引数を受け取らないので、置き場所はアプリの場所から決める。
const dir = path.resolve(app.getPath('exe'), '../../../..')
const log = line => fs.appendFileSync(path.join(dir, 'log'), line + '\n')
const { serve, offer, later } = JSON.parse(fs.readFileSync(path.join(dir, 'case.json')))
app.setPath('userData', path.join(dir, 'profile'))
app.setPath('sessionData', path.join(dir, 'profile'))
process.on('uncaughtException', error => { log('error ' + error.stack); app.exit(1) })

if (process.argv.length === 1 && fs.existsSync(path.join(dir, 'log'))) {
  log('reopened ' + app.getVersion())
  app.exit()
} else {
  log('started ' + app.getVersion())
  setTimeout(() => { log('timeout'); app.exit(1) }, 45000)
  app.on('session-created', ses => ses.protocol.handle('https', () => new Response('<title>test</title>', { headers: { 'content-type': 'text/html' } })))
  dialog.showMessageBox = async () => ({ response: 0 })
  const zip = fs.readFileSync(serve)
  const server = http.createServer((request, response) => {
    if (request.url === '/zip') return response.end(zip)
    const url = `http://127.0.0.1:${server.address().port}/zip`
    const sha256 = createHash('sha256').update(zip).digest('hex')
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ currentRelease: offer, releases: [{ version: offer, updateTo: { version: offer, name: offer, url, sha256, size: zip.length } }] }))
  })
  const { setFeedURL, checkForUpdates } = autoUpdater
  autoUpdater.setFeedURL = options => {
    log('feed ' + options.url)
    server.listen(0, '127.0.0.1', () => {
      setFeedURL.call(autoUpdater, { ...options, url: `http://127.0.0.1:${server.address().port}/` })
    })
  }
  // 確かめる操作は、アプリ自身が始める。
  autoUpdater.checkForUpdates = () => server.once('listening', () => setImmediate(() => checkForUpdates.call(autoUpdater)))
  autoUpdater.on('error', error => { log('refused ' + error.message); app.exit() })
  require('./main')
  const timer = setInterval(() => {
    const item = Menu.getApplicationMenu()?.items[0].submenu.items.find(({ label }) => label === offer + ' に更新…')
    if (!item) return
    clearInterval(timer)
    log('ready ' + offer)
    if (later) app.quit()
    else item.click()
  }, 100)
}
