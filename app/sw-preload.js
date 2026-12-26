'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// Worker の preload 側に self はない。送信元の scope は本体がセッションごとに検証する。
contextBridge.executeInMainWorld({
  func: notify => {
    if (!['https://app.slack.com', 'https://mail.google.com', 'https://www.chatwork.com',
      'https://discord.com', 'https://www.facebook.com'].includes(self.origin)) return
    ServiceWorkerRegistration.prototype.showNotification = async function (title, options) {
      if (Notification.permission !== 'granted') return
      notify({ title: String(title), body: String(options?.body ?? ''), tag: String(options?.tag ?? ''), silent: !!options?.silent })
    }
  },
  args: [data => ipcRenderer.send('notification', data)]
})
