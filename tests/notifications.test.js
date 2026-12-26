'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const origin = 'https://mail.google.com'
const foreign = origin + '.example.org'
const notice = { title: 'test', tag: 'same' }

function setup() {
  const ipcMain = new EventEmitter()
  const shown = []
  const focused = []
  class Notification extends EventEmitter {
    constructor(options) { super(); Object.assign(this, options) }
    show() { shown.push(this) }
  }
  const dir = path.join(__dirname, '..', 'app')
  const module = {}
  vm.runInNewContext(readFileSync(path.join(dir, 'notifications.js'), 'utf8'), {
    module, __dirname: dir, URL, require: name => name === 'electron' ? { ipcMain, Notification } : require(name)
  })
  function account(id, workers = {}) {
    const serviceWorkers = new EventEmitter()
    serviceWorkers.getWorkerFromVersionID = version => workers[version]
    serviceWorkers.getAllRunning = () => workers
    const session = {
      serviceWorkers, storagePath: path.join('Partitions', id),
      registerPreloadScript(script) {
        assert.equal(script.type, 'service-worker')
        assert.equal(script.filePath, path.join(dir, 'sw-preload.js'))
      }
    }
    const event = { sender: { session }, senderFrame: { origin } }
    const state = { event, muted: false, status(versionId, runningStatus) {
      serviceWorkers.emit('running-status-changed', { versionId, runningStatus })
    } }
    module.exports(session, origin, () => focused.push(id), () => state.muted)
    return state
  }
  return { account, shown, focused, ipcMain }
}

test('同一 origin・tag の通知もアカウントごとにミュートし、クリック元に戻る', () => {
  const { account, shown, focused, ipcMain } = setup()
  const first = account('one')
  const second = account('two')
  first.muted = true
  ipcMain.emit('notification', first.event, notice)
  ipcMain.emit('notification', second.event, notice)
  first.muted = false
  ipcMain.emit('notification', first.event, notice)
  assert.deepEqual(shown.map(n => n.id), ['two#same', 'one#same'])
  shown[0].emit('click')
  shown[1].emit('click')
  ipcMain.emit('notification-click', second.event)
  assert.deepEqual(focused, ['two', 'one', 'two'])
})

test('別 origin や消えたフレームから通知・切替を受け付けない', () => {
  const { account, shown, focused, ipcMain } = setup()
  const { event } = account('one')
  for (const senderFrame of [{ origin: foreign }, null]) {
    ipcMain.emit('notification', { ...event, senderFrame }, notice)
    ipcMain.emit('notification-click', { ...event, senderFrame })
  }
  assert.deepEqual(shown, [])
  assert.deepEqual(focused, [])
})

test('起動済み・起動直後・再起動の Worker を一度ずつ購読し、配信時にミュートを判定する', () => {
  const { account, shown, focused } = setup()
  const worker = (scope = origin) => ({ scope: scope + '/mail/', ipc: new EventEmitter() })
  const workers = { 1: worker(), 2: worker(foreign) }
  const a = account('one', workers)
  const send = id => workers[id].ipc.emit('notification', {}, { title: String(id) })
  send(1)
  send(2)
  a.status(3, 'starting')
  workers[3] = worker()
  a.status(3, 'running')
  send(3)
  a.status(1, 'stopped')
  a.status(1, 'starting')
  a.status(1, 'running')
  send(1)
  a.muted = true
  send(3)
  a.muted = false
  workers[3] = worker()
  a.status(3, 'starting')
  send(3)
  assert.deepEqual(shown.map(n => n.title), ['1', '3', '1', '3'])
  shown[1].emit('click')
  assert.deepEqual(focused, ['one'])
})
