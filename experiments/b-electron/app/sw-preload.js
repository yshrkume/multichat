'use strict'
const { contextBridge, ipcRenderer } = require('electron')

// Electron は Service Worker の通知を macOS に渡さないので、本体に代わりに出してもらう。
contextBridge.executeInMainWorld({
  func: (send, homes) => {
    if (!Object.hasOwn(homes, self.origin)) return // この preload の側には self がない
    ServiceWorkerRegistration.prototype.showNotification = async function (title, { tag = '', body = '', silent = false } = {}) {
      send('persistent', { title: String(title), tag, body, silent: !!silent, from: 'service-worker' })
    }
  },
  args: [(type, data) => ipcRenderer.send('notification', type, data), JSON.parse(process.env.MULTICHAT_HOMES)]
})
