'use strict'

const { Notification, ipcMain } = require('electron')
const { randomUUID } = require('node:crypto')
const path = require('node:path')

const accounts = new WeakMap()
ipcMain.on('notification', (event, data) => {
  const account = accounts.get(event.sender.session)
  if (account && event.senderFrame?.origin === account.origin) account.show(data)
})
ipcMain.on('notification-click', event => {
  const account = accounts.get(event.sender.session)
  if (account && event.senderFrame?.origin === account.origin) account.focus()
})

module.exports = function notifications(session, origin, focus, isMuted = () => false) {
  const groupId = session.storagePath.split(path.sep).at(-1)
  const live = new Map()

  function show(data) {
    if (isMuted() || typeof data?.title !== 'string') return
    const tag = typeof data.tag === 'string' && data.tag ? data.tag : randomUUID()
    const id = groupId + '#' + tag
    const notice = new Notification({
      id, groupId, title: data.title,
      body: typeof data.body === 'string' ? data.body : '',
      silent: data.silent === true
    })
    function release() {
      if (live.get(id) === notice) live.delete(id)
    }
    notice.once('click', focus)
    notice.once('close', release)
    notice.once('failed', release)
    live.set(id, notice)
    while (live.size > 100) live.delete(live.keys().next().value)
    notice.show()
  }

  accounts.set(session, { origin, focus, show })
  session.registerPreloadScript({ type: 'service-worker', filePath: path.join(__dirname, 'sw-preload.js') })
  const bound = new WeakSet()
  function bind(versionId) {
    const worker = session.serviceWorkers.getWorkerFromVersionID(versionId)
    if (!worker || bound.has(worker.ipc) || URL.parse(worker.scope)?.origin !== origin) return
    bound.add(worker.ipc)
    worker.ipc.on('notification', (_event, data) => show(data))
  }
  session.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
    if (runningStatus === 'starting' || runningStatus === 'running') bind(versionId)
  })
  for (const id of Object.keys(session.serviceWorkers.getAllRunning())) bind(Number(id))
}
