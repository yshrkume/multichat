'use strict'

// Entry point only for the signed verification bundle in the temporary tree.
const { app, shell, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { load, save, add } = require('./state')
const services = require('./services')

assert.equal(app.name, 'Multichat Verify')
const { dataDir, services: pages, log } = JSON.parse(fs.readFileSync(process.argv.at(-1)))
app.setPath('userData', dataDir)
app.setPath('sessionData', dataDir)
shell.openExternal = async () => { throw Error('unexpected external link') }
const state = load(dataDir)
if (state.items.length === 5) {
  add(state, 'gmail')
  add(state, 'slack')
}
assert.equal(state.items.length, 7)
const urls = new Map(state.items.map(({ id }, i) => {
  const url = pages[i].url
  assert.equal(url, 'http://s' + (i + 1) + '.localhost:47100/?weight=heavy')
  return [id, url]
}))
services.startURL = ({ id }) => urls.get(id)
state.active = state.items[0].id
state.compact = false
state.bounds = { x: 100, y: 60, width: 1496, height: 840 }
save(dataDir, state)
app.once('browser-window-created', (_, win) => win.setContentSize(1496, 800))
ipcMain.on('trimmed', event => {
  fs.appendFileSync(log, JSON.stringify({ t: Date.now(), event: 'trimmed', pid: event.sender.getOSProcessId() }) + '\n')
})
require('./main')
