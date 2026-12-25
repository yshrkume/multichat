'use strict'
const { contextBridge, ipcRenderer } = require('electron')

// Notification の動きは変えず、macOS に渡せた時刻とクリックだけを本体へ知らせる。
// パスワードを入れる Google のログイン画面には、こちらのコードを入れない。
if (location.hostname !== 'accounts.google.com') contextBridge.executeInMainWorld({
  func: (send) => {
    if (!window.Notification) return
    window.Notification = new Proxy(window.Notification, {
      construct(target, args, newTarget) {
        const n = Reflect.construct(target, args, newTarget)
        for (const type of ['show', 'click', 'error']) n.addEventListener(type, () => send(type, { tag: n.tag }))
        return n
      }
    })
    if (!window.ServiceWorkerRegistration) return
    ServiceWorkerRegistration.prototype.showNotification = async function (title, { tag = '', body = '', silent = false } = {}) {
      send('persistent', { title: String(title), tag, body, silent: !!silent, from: 'page' })
    }
  },
  args: [(type, data) => ipcRenderer.send('notification', type, data)]
})
