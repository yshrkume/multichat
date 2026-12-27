'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// 起動引数では渡らない。Slack は Service Worker 用に先に起動したプロセスで画面を開くことがある。
const { kind, id, mute } = ipcRenderer.sendSync('service')
let muteSetting = mute
ipcRenderer.on('mute', (_event, value) => { muteSetting = value })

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

// ナビゲーションは題名より遅れて現れ、SPA 内の移動で差し替わる。
// 見つかったらその行と祖先の直下だけを監視し、本文の更新は追わない。
let navigationObserver
let lookup
function watchRow(row, attributes) {
  if (!document.body) return
  clearTimeout(lookup)
  navigationObserver = new MutationObserver(row ? update : () => {
    // リンクがない間は、本文の更新ごとに画面全体を検索しない。
    navigationObserver.disconnect()
    lookup = setTimeout(update, 500)
  })
  navigationObserver.observe(row ?? document.body, {
    childList: true, subtree: true, characterData: !!row, attributeFilter: attributes
  })
  for (let node = row?.parentElement; node; node = node.parentElement) {
    navigationObserver.observe(node, { childList: true })
  }
}

function slack(title) {
  navigationObserver?.disconnect()
  // 音声モード、主ウインドウ、通話中の印は末尾に付く。
  title = title.replace(/ - Slack(?: \([^)]+\))?(?: \[[^\]]+\])?(?: [🏠🎤🔊]+)?$/u, ' - Slack')
  const tail = title.replace(/ - Slack$/, '').split(' - ').at(-1)
  const suffix = /^([\d,]+)\s*(?:new items?|(?:new|unread) messages?)$/i.exec(tail) ??
    /^([\d,]+)\s*件(?:の(?:新着|新しい|未読)(?:アイテム|メッセージ))?$/.exec(tail)
  if (suffix) return count(suffix[1])
  if (/^[\d,]+\+\s*(?:件|new |unread )/i.test(tail)) return null
  const n = chat(title, /(?:^| - )Slack$/)
  if (n !== null) return n
  // チャンネル名が数字だけでも未読件数ではない。
  if (/^\d+(?:\s*[(（](?:Channel|チャンネル)[)）])? - .+ - Slack$/i.test(title)) return 0
  const row = document.querySelector('[data-sidebar-link-id="Punreads"]')
  watchRow(row, ['data-sidebar-link-id', 'aria-label'])
  const label = row?.getAttribute('aria-label')?.trim() ?? ''
  const total = /^(?:([\d,]+) unread messages?|未読(?:メッセージ)?\s*([\d,]+)\s*件)$/i.exec(label)
  return total ? count(total[1] ?? total[2]) : null
}

function gmail(title) {
  navigationObserver?.disconnect()
  const inbox = /^(?:Inbox|受信トレイ)(?: \(([^)]+)\))? - /.exec(title)
  if (inbox && (!location.hash || location.hash === '#inbox')) return count(inbox[1] ?? '0')
  // メールを開くと題名が件名になる。左の受信トレイの未読表示だけを見る。
  const link = document.querySelector(':is(nav,[role="navigation"]) a[href$="#inbox"]')
  const row = link?.closest('.TN, .aio') ?? link
  watchRow(row, ['aria-label', 'href', 'role'])
  if (!link) return null
  const label = (link.getAttribute('aria-label') || link.textContent).trim()
  const match = /^Inbox[ ,]+([\d,]+)\s+unread(?: messages?)?$/i.exec(label) ??
    /^受信トレイ[ 、,]*未読\s*([\d,]+)\s*件$/.exec(label) ??
    /^受信トレイ[ 、,]*([\d,]+)\s*件の未読メッセージ$/.exec(label)
  if (match) return count(match[1])
  const badge = row.querySelector('.bsU')
  if (badge) return count(badge.textContent.trim())
  return /^(?:Inbox|受信トレイ)$/i.test(label) ? 0 : null
}

// Facebook の題名の件数は、お知らせとメッセージの合計。ベルに出るお知らせの分を引く。
// 読み込み直後のベルは、お知らせがあっても、題名に遅れて数が付くまで0件と見分けられない。
let bellReady = false
let bellTimer
function messenger(title) {
  navigationObserver?.disconnect()
  const total = chat(title, /^(?:Messenger|Facebook)(?:$| \| )| \| (?:Messenger|Facebook)$/)
  if (!total) return total
  const bell = document.querySelector('[role="banner"] :is([aria-label^="お知らせ"], [aria-label^="Notifications"])')
  watchRow(bell, ['aria-label'])
  const label = /^(?:お知らせ|Notifications)(?:\D+([\d,]+)\D*)?$/.exec(bell?.getAttribute('aria-label') ?? '')
  if (label?.[1]) bellReady = true
  else if (label && !bellReady) {
    bellTimer ??= setTimeout(() => { bellReady = true; update() }, 2000)
    return null
  }
  const notifications = label && count(label[1] ?? '0')
  return notifications === null ? null : total - notifications
}

const services = {
  slack: ['https://app.slack.com', /^\/client(?:\/|$)/, slack],
  gmail: ['https://mail.google.com', /^\/(?:mail(?:\/|$)|$)/, gmail],
  chatwork: ['https://www.chatwork.com', /^\/$/, title => chat(title, /^Chatwork(?:$| [|-] )| [|-] Chatwork$/i)],
  // 「• 」は、件数に数えない未読だけが残っているという印。
  discord: ['https://discord.com', /^\/channels\//, title => chat(title.replace(/^• /, ''), /^Discord(?:$| \| )/)],
  messenger: ['https://www.facebook.com', /^\/messages(?:\/|$)/, messenger]
}
const [origin, path, read] = Object.hasOwn(services, kind) ? services[kind] : []

function atHome() {
  try {
    return self.origin === origin && path.test(top.location.pathname)
  } catch {
    return false // 他サイトの中の枠
  }
}

// ページ側で、ページのスクリプトより先に実行し、差し替えられる前の関数を控える。
function prepare() {
  const { apply, construct } = Reflect
  const listen = EventTarget.prototype.addEventListener
  // IPC 自体や送信先を選べる関数は渡さない。
  return (id, isMuted, notify, clicked, badge, connection) => {
    const undo = []
    function replace(object, key, make) {
      const original = object && Object.getOwnPropertyDescriptor(object, key)
      if (typeof original?.value !== 'function' || (!original.configurable && !original.writable)) return
      const value = make(original.value)
      Object.defineProperty(object, key, { ...original, value })
      undo.push(() => {
        if (object[key] === value) Object.defineProperty(object, key, original)
      })
    }

    // トラックの内容やデバイス情報には触れず、無音の通話や別画面の共有も保護する。
    const tracks = new Set()
    function capturing() {
      for (const ref of tracks) {
        if (ref.deref()?.readyState !== 'live') tracks.delete(ref)
      }
      return tracks.size > 0
    }
    for (const method of ['getUserMedia', 'getDisplayMedia']) {
      replace(window.MediaDevices?.prototype, method, original => async function (...args) {
        const stream = await Reflect.apply(original, this, args)
        capturing()
        for (const track of stream.getTracks()) tracks.add(new WeakRef(track))
        return stream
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
        if (isMuted()) {
          // ネイティブ通知は生成時点で配信される。サイトの close / イベント登録は残す。
          return Object.assign(new EventTarget(), {
            title: String(args[0]), body: options?.body ?? '', tag: options?.tag ?? '',
            data: options?.data, close() {}
          })
        }
        const tag = options?.tag
        if (id && tag) args[1] = Object.create(options, { tag: { value: id + ':' + tag } })
        const notice = construct(target, args, newTarget)
        if (id && tag) Object.defineProperty(notice, 'tag', { value: String(tag) })
        apply(listen, notice, ['click', event => { if (event.isTrusted) clicked() }])
        return notice
      }
    }))
    // registration.showNotification は Electron が macOS に渡さない。
    replace(window.ServiceWorkerRegistration?.prototype, 'showNotification', () => async function (title, options) {
      if (isMuted() || Notification.permission !== 'granted') return
      notify({ title: String(title), body: String(options?.body ?? ''), tag: String(options?.tag ?? ''), silent: !!options?.silent })
    })
    // 各ページに Dock の合計を上書きさせない。
    replace(Navigator.prototype, 'setAppBadge', () => async n => badge(n === undefined ? null : Number(n)))
    replace(Navigator.prototype, 'clearAppBadge', () => async () => badge(0))
    return { capturing, undo: () => undo.forEach(fn => fn()) }
  }
}

let previous
function report(n) {
  if (self !== top) return
  const value = Number.isSafeInteger(n) && n >= 0 ? n : null
  if (value === previous) return
  previous = value
  ipcRenderer.send('unread', value)
}

// 入力の本文やキーを保存せず、実際に編集された要素だけを追う。
const edited = new WeakSet()
let warned = false
let disconnected = false
let recoveryUntil = 0
let checkConnection
function hasDraft(field) {
  if (!edited.has(field)) return false
  if (!field.isContentEditable) return field.textLength > 0
  if (field.querySelector('img, video, [data-mention-id]')) return true
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    const placeholder = node.parentElement.closest('[aria-hidden=true], [data-slate-placeholder], [data-lexical-placeholder]')
    if (placeholder && placeholder !== field && field.contains(placeholder)) continue
    if (/[^\s\u200b\u2060]/u.test(node.data)) return true
  }
  return false
}

function verifyConnection(delay = 20000) {
  clearTimeout(checkConnection)
  checkConnection = setTimeout(() => {
    if (!disconnected || !atHome() || !navigator.onLine) return
    const draft = Array.from(document.querySelectorAll('textarea, [contenteditable]')).some(hasDraft)
    warned = true
    if (draft || hooks?.capturing()) ipcRenderer.send('disconnected', true)
    else ipcRenderer.send('disconnected')
    verifyConnection(5000)
  }, delay)
}

const install = self.origin === origin && contextBridge.executeInMainWorld({ func: prepare })
let hooks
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
    if (hooks || fromTitle !== undefined) {
      clearTimeout(checkConnection)
      disconnected = false
      hooks?.undo()
      clearTimeout(lookup)
      navigationObserver?.disconnect()
      hooks = undefined
      fromTitle = undefined
      report(null)
    }
    return
  }
  if (self === top && document.head) update()
  hooks ??= install(
    id,
    () => muteSetting === true || muteSetting > Date.now(),
    data => { if (atHome()) ipcRenderer.send('notification', data) },
    () => { if (atHome()) ipcRenderer.send('notification-click') },
    n => {
      if (!atHome() || self !== top) return
      // Facebook は未読が残っていても、画面が見えるたびにバッジを消す。
      if (kind === 'messenger') return
      fromTitle = read(document.title.trim())
      report(n ?? (fromTitle || null))
    },
    connected => {
      if (self !== top || !atHome()) return
      disconnected = !connected
      if (connected) {
        clearTimeout(checkConnection)
        if (warned) ipcRenderer.send('reconnected')
        warned = false
      } else if (Date.now() < recoveryUntil) verifyConnection()
    }
  )
}

if (self.origin === origin) {
  // Discord などはページを読み直さずにログイン・ログアウトする。
  if (self === top) {
    window.addEventListener('input', event => {
      if (event.isTrusted && atHome()) edited.add(event.target)
    }, true)
    navigation.addEventListener('currententrychange', check)
    window.addEventListener('DOMContentLoaded', () => {
      // head 自体が差し替わっても、本文の変更を監視せずに題名を追う。
      const titleObserver = new MutationObserver(update)
      function watchHead() {
        titleObserver.disconnect()
        if (document.head) {
          titleObserver.observe(document.head, { childList: true, subtree: true, characterData: true })
        }
        update()
      }
      new MutationObserver(watchHead).observe(document.documentElement, { childList: true })
      watchHead()
    })
  }
  // ページ側の通知 API を変更できない場合にも未読の監視を残す。
  check()
}

if (self === top) {
  window.addEventListener('click', event => {
    if (event.isTrusted) ipcRenderer.send('click')
  }, true)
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
}
