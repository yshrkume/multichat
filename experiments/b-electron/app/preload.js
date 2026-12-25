'use strict'
const { contextBridge, ipcRenderer } = require('electron')

// Notification の動きは変えず、macOS に渡せた時刻とクリックだけを本体へ知らせる。
// パスワードを入れる Google のログイン画面と、その中の枠には、こちらのコードを入れない。
// about:blank や srcdoc の枠は location に名前が出ないので、origin と祖先で見る。
if (![self.origin, ...location.ancestorOrigins].includes('https://accounts.google.com')) contextBridge.executeInMainWorld({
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
