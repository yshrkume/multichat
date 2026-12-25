'use strict'

const { contextBridge, ipcRenderer, webFrame } = require('electron')

const argument = name => process.argv.find(arg => arg.startsWith(name + '='))?.slice(name.length + 1)
const kind = argument('--service-kind')
const id = argument('--service-id')

// 数のない印や「99+」を件数に置き換えない。読めないときは画面にその旨を出す。
function count(text) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null
  const n = Number(text.replaceAll(',', ''))
  return Number.isSafeInteger(n) ? n : null
}

function chat(title, plain) {
  const prefix = /^(?:\(([^)]+)\)|\[([^\]]+)\])/.exec(title)
  if (prefix) return count(prefix[1] ?? prefix[2])
  if (/^[*!•]|^\d+(?:\s|$)|\d[\d,]*\+?\s*(?:unread|new |件)/i.test(title)) return null
  return plain.test(title) ? 0 : null
}

function slack(title) {
  const suffix = /(?:^| - )([\d,]+)\s*(?:new items?|件)(?: - Slack)?$/i.exec(title)
  if (suffix) return count(suffix[1])
  if (/^\d+[-_a-z].* - Slack$/i.test(title)) return 0
  return chat(title, /(?:^| - )Slack$/)
}

let inboxObserver
function gmail(title) {
  inboxObserver?.disconnect()
  const inbox = /^(?:Inbox|受信トレイ)(?: \(([^)]+)\))? - /.exec(title)
  if (inbox && (!location.hash || location.hash === '#inbox')) return count(inbox[1] ?? '0')
  // メールを開くと題名が件名になる。左の受信トレイの未読表示だけを見る。
  const link = document.querySelector('[role="navigation"] a[href$="#inbox"]')
  if (!link) return null
  inboxObserver ??= new MutationObserver(update)
  inboxObserver.observe(link, { attributeFilter: ['aria-label'] })
  const match = /^(?:Inbox ([\d,]+) unread|受信トレイ 未読 ([\d,]+) 件)$/i.exec(link.getAttribute('aria-label'))
  return match ? count(match[1] ?? match[2]) : null
}

const services = {
  slack: ['https://app.slack.com', /^\/client(?:\/|$)/, slack],
  gmail: ['https://mail.google.com', /^\/(?:mail(?:\/|$)|$)/, gmail],
  chatwork: ['https://www.chatwork.com', /^\/$/, title => chat(title, /^Chatwork(?:$| [|-] )| [|-] Chatwork$/i)],
  discord: ['https://discord.com', /^\/channels\//, title => chat(title, /^Discord(?:$| \| )/)],
  messenger: ['https://www.facebook.com', /^\/messages(?:\/|$)/, title => chat(title, /^(?:Messenger|Facebook)(?:$| \| )| \| (?:Messenger|Facebook)$/)]
}
const [origin, path, read] = Object.hasOwn(services, kind) ? services[kind] : []

function atHome() {
  try {
    return self.origin === origin && path.test(top.location.pathname)
  } catch {
    return false // 他サイトの中の枠
  }
}

// この関数はページ側で実行される。IPC 自体や送信先を選べる関数は渡さない。
function install(id, notify, clicked, badge, connection) {
  const undo = []
  function replace(object, key, make) {
    const original = object && Object.getOwnPropertyDescriptor(object, key)
    if (!original) return
    const value = make(original.value)
    Object.defineProperty(object, key, { ...original, value })
    undo.push(() => {
      if (object[key] === value) Object.defineProperty(object, key, original)
    })
  }

  // 接続先や内容は渡さず、確立済みの接続がすべて異常終了したときだけ知らせる。
  let open = 0
  let active = true
  undo.push(() => { active = false })
  replace(window, 'WebSocket', Original => new Proxy(Original, {
    construct(target, args, newTarget) {
      const socket = Reflect.construct(target, args, newTarget)
      socket.addEventListener('open', event => {
        if (!active || !event.isTrusted) return
        if (++open === 1) connection(true)
        socket.addEventListener('close', event => {
          if (active && event.isTrusted && --open === 0 && !event.wasClean) connection(false)
        })
      })
      return socket
    }
  }))

  // Electron は同じ origin の別アカウントでも tag が同じだと先の通知を消す。
  replace(window, 'Notification', Original => new Proxy(Original, {
    construct(target, args, newTarget) {
      const options = args[1]
      const tag = options?.tag
      if (id && tag) args[1] = Object.create(options, { tag: { value: id + ':' + tag } })
      const notice = Reflect.construct(target, args, newTarget)
      if (id && tag) Object.defineProperty(notice, 'tag', { value: String(tag) })
      notice.addEventListener('click', event => { if (event.isTrusted) clicked() })
      return notice
    }
  }))
  // registration.showNotification は Electron が macOS に渡さない。
  replace(window.ServiceWorkerRegistration?.prototype, 'showNotification', () => async function (title, options) {
    notify({ title: String(title), body: String(options?.body ?? ''), tag: String(options?.tag ?? ''), silent: !!options?.silent })
  })
  // 各ページに Dock の合計を上書きさせない。
  replace(Navigator.prototype, 'setAppBadge', () => async n => badge(n === undefined ? null : Number(n)))
  replace(Navigator.prototype, 'clearAppBadge', () => async () => badge(0))
  return () => undo.forEach(fn => fn())
}

let previous
function report(n) {
  if (self !== top) return
  const value = Number.isSafeInteger(n) && n >= 0 ? n : null
  if (value === previous) return
  previous = value
  ipcRenderer.send('unread', value)
}

let disconnected = false
let recoveryUntil = 0
let checkConnection
function verifyConnection() {
  clearTimeout(checkConnection)
  checkConnection = setTimeout(() => {
    if (disconnected && atHome() && navigator.onLine) ipcRenderer.send('disconnected')
  }, 20000)
}

let undo
let fromTitle
function update() {
  if (!atHome()) return
  const n = read(document.title.trim())
  if (n === fromTitle) return
  fromTitle = n
  report(n)
}

function check() {
  if (!atHome()) {
    if (undo) {
      clearTimeout(checkConnection)
      disconnected = false
      undo()
      inboxObserver?.disconnect()
      undo = undefined
      fromTitle = undefined
      report(null)
    }
    return
  }
  undo ??= contextBridge.executeInMainWorld({
    func: install,
    args: [
      id,
      data => { if (atHome()) ipcRenderer.send('notification', data) },
      () => { if (atHome()) ipcRenderer.send('notification-click') },
      n => {
        if (!atHome() || self !== top) return
        fromTitle = read(document.title.trim())
        report(n ?? (fromTitle || null))
      },
      connected => {
        if (self !== top || !atHome()) return
        disconnected = !connected
        if (connected) clearTimeout(checkConnection)
        else if (Date.now() < recoveryUntil) verifyConnection()
      }
    ]
  })
  if (self === top && document.head) update()
}

if (self.origin === origin) {
  check()
  // Discord などはページを読み直さずにログイン・ログアウトする。
  if (self === top) {
    navigation.addEventListener('currententrychange', check)
    window.addEventListener('DOMContentLoaded', () => {
      if (!document.head) return
      new MutationObserver(update)
        .observe(document.head, { childList: true, subtree: true, characterData: true })
      check()
    })
  }
}

if (self === top) {
  function resume() {
    recoveryUntil = Date.now() + 30000
    if (disconnected) verifyConnection()
  }
  window.addEventListener('online', event => {
    if (!event.isTrusted) return
    ipcRenderer.send('online')
    resume()
  })
  ipcRenderer.on('resume', resume)
  ipcRenderer.on('trim', (_event, layout) => {
    if (!document.hidden || !atHome()) return
    const start = performance.now()
    if (layout && document.body) {
      // スクロール位置を保ち、隠れている間だけレイアウトを捨てる。次の描画時に再構築される。
      const { scrollWidth, scrollHeight } = document.documentElement
      const key = webFrame.insertCSS(`html { min-width: ${scrollWidth}px !important; min-height: ${scrollHeight}px !important } body { display: none !important }`, { cssOrigin: 'user' })
      try {
        document.elementFromPoint(0, 0)
      } finally {
        webFrame.removeInsertedCSS(key)
      }
    }
    webFrame.clearCache()
    ipcRenderer.send('trimmed', performance.now() - start)
  })
}
