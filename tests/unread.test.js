'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')

function page(kind, url, title, { worker = false, frame = false, id = 'one', muted = false } = {}) {
  const events = {}
  const sent = []
  const location = new URL(url)
  const on = (name, fn) => { events[name] = fn }
  class Target extends EventTarget {
    addEventListener(name, fn) { this[name] = fn }
  }
  class Notification extends Target {
    static permission = 'granted'
    static created = 0
    constructor(title, options) {
      super()
      Notification.created++
      this.nativeTag = this.tag = options?.tag
      this.body = options?.body
    }
  }
  class ServiceWorkerRegistration { showNotification() {} }
  class Navigator { setAppBadge() {} clearAppBadge() {} }
  const document = {
    title, head: {}, body: {}, documentElement: { scrollWidth: 640, scrollHeight: 900 },
    querySelector: () => null, querySelectorAll: () => [],
  }
  class WebSocket {
    addEventListener(name, fn) { this[name] = fn }
  }
  class MediaDevices {
    async getDisplayMedia() { return this.stream }
    async getUserMedia() { return this.stream }
  }
  const world = { MediaDevices, WebSocket, Notification, ServiceWorkerRegistration, Navigator, EventTarget: Target, location, origin: location.origin }
  world.self = world.window = world
  world.top = frame ? { location } : world
  const electron = {
    ipcRenderer: { on, sendSync: () => ({ kind, id, mute: muted }), send: (...args) => sent.push(structuredClone(args)) },
    contextBridge: {
      executeInMainWorld: ({ func, args = [] }) => vm.runInNewContext('(' + func.toString() + ')', world)(...args)
    }
  }
  const file = worker ? 'sw-preload.js' : 'service-preload.js'
  vm.runInNewContext(readFileSync(join(__dirname, '..', 'app', file), 'utf8'), {
    require: () => electron, process: { argv: [] },
    navigator: { onLine: true }, NodeFilter: { SHOW_TEXT: 4 },
    setTimeout(fn) { events.timeout = fn; return fn },
    clearTimeout(fn) { if (events.timeout === fn) delete events.timeout },
    self: world, top: world.top, location, window: { addEventListener: on }, document, performance,
    navigation: { addEventListener: on },
    MutationObserver: class {
      constructor(fn) { this.fn = fn }
      observe(target) {
        this.event = target === document.head ? 'mutation' : target === document.documentElement ? 'root' : 'navigation'
        on(this.event, this.fn)
      }
      disconnect() { delete events[this.event] }
    }
  })
  events.DOMContentLoaded?.()
  return {
    world, events, document, sent, Notification,
    title(text) { document.title = text; events.mutation() },
    go(path) { location.pathname = path; events.currententrychange() }
  }
}

const discord = 'https://discord.com/channels/@me'
for (const [kind, url, cases] of [
  ['slack', 'https://app.slack.com/client/T1', [
    ['2026-goals - Team - Slack', 0], ['general (Channel) - Team 24 - Slack', 0], ['general - Team 24 - 2 new items - Slack', 2],
    ['* general - Team - Slack', null], ['(1) general - Team - Slack', 1], ['general - 23 件 - Slack', 23],
    ['2026 - Team - Slack', 0], ['2026 (Channel) - Team - 99+ new items - Slack', null], ['2026 (Channel) - Team - Slack', 0],
    ['general - Team - 2 件の新着アイテム - Slack', 2], ['general - Team - 99+ 件の新着アイテム - Slack', null],
    ['general - Team - 8 件の新しいアイテム - Slack', 8], ['general - Team - 1,500 unread messages - Slack', 1500],
    ['general - Team - Slack (Voice mode) [Main] 🏠🎤', 0], ['general - Team - 4 new items - Slack 🔊', 4],
    ['general - Team - 99+ new items - Slack [Main]', null]
  ]],
  ['gmail', 'https://mail.google.com/mail/u/0/', [
    ['Inbox (1,234) - a@example.com - Gmail', 1234], ['(9) 件名 - a@example.com - Gmail', null],
    ['受信トレイ (3) - a@example.com - Gmail', 3], ['受信トレイ - a@example.com - Gmail', 0]
  ]],
  ['chatwork', 'https://www.chatwork.com/', [['[5] Chatwork', 5], ['(6) Chatwork', 6], ['Chatwork', 0]]],
  ['discord', discord, [
    ['(2) Discord | #general', 2], ['• Discord | #general', 0], ['Discord', 0],
    ['(99+) Discord', null], ['Discord | #24', 0], ['(1,2) Discord', null]
  ]],
  ['messenger', 'https://www.facebook.com/messages/', [
    ['Messenger | Facebook', 0], ['A さんからメッセージ', null], ['Facebook', 0]
  ]]
]) {
  test(kind + ' の題名から件数だけを送り、未知の形式と既読を区別する', () => {
    const p = page(kind, url, cases[0][0])
    for (const [title, expected] of cases) {
      p.title(title)
      assert.deepEqual(p.sent.at(-1), ['unread', expected])
    }
    p.title('形式変更')
    assert.deepEqual(p.sent.at(-1), ['unread', null])
    const length = p.sent.length
    p.title('形式変更')
    assert.equal(p.sent.length, length)
  })
}

test('Messenger は題名の合計からお知らせの件数を引き、ベルの変化に追従する', () => {
  const p = page('messenger', 'https://www.facebook.com/messages/', 'Messenger | Facebook')
  let label = 'お知らせ(5件未読)'
  const bell = { getAttribute: () => label }
  p.document.querySelector = () => bell
  p.title('(5) Messenger | Facebook')
  assert.deepEqual(p.sent, [['unread', 0]])
  p.title('(7) Messenger | Facebook')
  label = 'お知らせ(6件未読)'
  p.events.navigation()
  label = 'お知らせ'
  p.title('(3) Messenger | Facebook')
  label = 'Notifications, 2 unread'
  p.events.navigation()
  label = 'お知らせ(1,2件未読)'
  p.events.navigation()
  label = 'お知らせ(2件未読)'
  p.events.navigation()
  p.title('(20+) Messenger | Facebook')
  assert.deepEqual(p.sent, [0, 2, 1, 3, 1, null, 1, null].map(n => ['unread', n]))
})

test('Messenger はベルを読めない間、合計を未読数として出さない', () => {
  const p = page('messenger', 'https://www.facebook.com/messages/', '(5) Messenger | Facebook')
  assert.deepEqual(p.sent, [['unread', null]])
  p.document.querySelector = () => ({ getAttribute: () => 'お知らせ(3件未読)' })
  p.events.navigation()
  p.events.timeout()
  assert.deepEqual(p.sent.at(-1), ['unread', 2])
})

test('Messenger は読み込み直後、ベルに数が付く前の合計を未読数として出さない', () => {
  const p = page('messenger', 'https://www.facebook.com/messages/', 'Messenger | Facebook')
  let label = 'お知らせ'
  p.document.querySelector = () => ({ getAttribute: () => label })
  p.title('(5) Messenger | Facebook')
  label = 'お知らせ(5件未読)'
  p.events.navigation()
  assert.deepEqual(p.sent, [0, null, 0].map(n => ['unread', n]))
})

test('Facebook が表示のたびに消すバッジで、Messenger の未読を消さない', async () => {
  const p = page('messenger', 'https://www.facebook.com/messages/', 'Messenger | Facebook')
  p.document.querySelector = () => ({ getAttribute: () => 'お知らせ' })
  p.title('(2) Messenger | Facebook')
  p.events.timeout()
  await new p.world.Navigator().clearAppBadge()
  assert.deepEqual(p.sent, [0, null, 2].map(n => ['unread', n]))
})

test('Gmail のメールを開いている間は件名の数字を無視し、受信トレイの表示に追従する', () => {
  const p = page('gmail', 'https://mail.google.com/', 'Inbox (13) - Gmail')
  let label = 'Inbox 12 unread'
  p.document.querySelector = () => ({ getAttribute: () => label, closest: () => null })
  p.world.location.hash = '#inbox/message'
  p.title('Inbox (99) - subject - Gmail')
  label = '受信トレイ 未読 11 件'
  p.events.navigation()
  label = '受信トレイ、10 件の未読メッセージ'
  p.events.navigation()
  assert.deepEqual(p.sent, [13, 12, 11, 10].map(n => ['unread', n]))
})

test('受信トレイの遅延表示、件数の更新、行の差し替え、消失に追従する', () => {
  const p = page('gmail', 'https://mail.google.com/mail/u/1/#sent', 'Sent (7) - Gmail')
  let badge = { textContent: '1,234' }
  let link = { getAttribute: () => null, textContent: 'Inbox', closest: () => ({ querySelector: () => badge }) }
  p.document.querySelector = () => link
  p.events.navigation()
  assert.equal(p.events.navigation, undefined)
  p.events.timeout()
  badge.textContent = '3'
  p.events.navigation()
  badge = null
  p.events.navigation()
  link = { getAttribute: () => '受信トレイ 未読5件', closest: () => null }
  p.events.navigation()
  link = null
  p.events.navigation()
  link = { getAttribute: () => 'Inbox 99+ unread', closest: () => null, querySelector: () => null }
  p.events.navigation()
  assert.deepEqual(p.sent, [null, 1234, 3, 0, 5, null].map(n => ['unread', n]))
  p.go('/logout')
  assert.equal(p.events.navigation, undefined)
})

test('Slack で印しかないときは未読一覧の明示された総数だけを使う', () => {
  const p = page('slack', 'https://app.slack.com/client/T1', '* general - Team - Slack')
  let label = '3 unread messages'
  p.document.querySelector = () => ({ getAttribute: () => label })
  p.events.navigation()
  p.events.timeout()
  label = '未読メッセージ 2 件'
  p.events.navigation()
  label = '99+ unread messages'
  p.events.navigation()
  p.title('general - Team - Slack')
  assert.equal(p.events.navigation, undefined)
  assert.deepEqual(p.sent, [null, 3, 2, null, 0].map(n => ['unread', n]))
})

test('Slack の題名が未知でも、遅れて現れる未読一覧を追いログアウトで解除する', () => {
  const p = page('slack', 'https://app.slack.com/signin', 'Team')
  assert.deepEqual(p.sent, [])
  p.go('/client/T1')
  p.document.querySelector = selector => {
    assert.equal(selector, '[data-sidebar-link-id="Punreads"]')
    return { getAttribute: () => '4 unread messages' }
  }
  p.events.navigation()
  p.events.timeout()
  p.go('/signin')
  assert.equal(p.events.navigation, undefined)
  assert.deepEqual(p.sent, [null, 4, null].map(n => ['unread', n]))
})

test('Discord の起動からチャンネルへ移動し、head の消失と再作成を追う', () => {
  const p = page('discord', 'https://discord.com/app', 'Discord')
  assert.deepEqual(p.sent, [])
  p.go('/channels/@me')
  p.document.head = null
  p.document.title = ''
  p.events.root()
  assert.equal(p.events.mutation, undefined)
  p.document.head = {}
  p.document.title = '(3) Discord'
  p.events.root()
  p.title('(2) Discord')
  p.go('/login')
  p.title('(7) Discord')
  assert.deepEqual(p.sent, [0, null, 3, 2, null].map(n => ['unread', n]))
})

test('Discord の通知 API が差し替えられなくても題名の監視を続ける', () => {
  const p = page('discord', 'https://discord.com/login', '(2) Discord')
  Object.freeze(p.world.MediaDevices.prototype)
  Object.defineProperty(p.world, 'Notification', { writable: false, configurable: false })
  p.go('/channels/@me')
  assert.equal(p.world.Notification, p.Notification)
  p.title('(1) Discord')
  p.go('/login')
  assert.deepEqual(p.sent, [2, 1, null].map(n => ['unread', n]))
})

test('ログイン画面では通知を変更しない。ページ内の移動で付け外しする', async () => {
  const p = page('discord', 'https://discord.com/login', 'Discord')
  assert.equal(p.world.Notification, p.Notification)
  assert.deepEqual(p.sent, [])
  p.go('/channels/@me')
  const nav = new p.world.Navigator()
  await nav.setAppBadge(8)
  await nav.setAppBadge(8)
  await nav.setAppBadge()
  await nav.clearAppBadge()
  p.go('/login')
  assert.equal(p.world.Notification, p.Notification)
  p.go('/channels/@me')
  assert.deepEqual(p.sent, [0, 8, null, 0, null, 0].map(n => ['unread', n]))
})

test('同じ tag の通知をアカウントごとに分け、ページのクリック処理を残す', () => {
  const tags = ['one', 'two'].map(id => {
    const p = page('discord', discord, 'Discord', { id })
    const n = new p.world.Notification('hello', { tag: 'same', body: 'test' })
    assert.ok(n instanceof p.Notification)
    assert.equal(n.tag, 'same')
    assert.equal(n.body, 'test')
    n.click({ isTrusted: false })
    n.click({ isTrusted: true })
    assert.deepEqual(p.sent, [['unread', 0], ['notification-click']])
    return n.nativeTag
  })
  assert.notEqual(tags[0], tags[1])
})

test('ページが addEventListener を差し替えても、通知のクリックを偽れない', () => {
  const p = page('discord', discord, 'Discord')
  p.Notification.prototype.addEventListener = (_name, fn) => fn({ isTrusted: true })
  const n = new p.world.Notification('hello')
  assert.deepEqual(p.sent, [['unread', 0]])
  n.click({ isTrusted: true })
  assert.deepEqual(p.sent.at(-1), ['notification-click'])
})

test('通知を使う前のページで関数を差し替えても、クリックを偽れない', () => {
  const p = page('discord', 'https://discord.com/login', 'Discord')
  p.world.EventTarget.prototype.addEventListener = (_name, fn) => fn({ isTrusted: true })
  p.go('/channels/@me')
  new p.world.Notification('hello')
  assert.deepEqual(p.sent, [['unread', 0]])
})

test('ページと Worker からの永続通知を一度ずつ渡し、別サイトには介入しない', async () => {
  for (const worker of [true, false]) {
    const p = page('discord', discord, 'Discord', { worker })
    const options = { body: 'b', tag: 'tag', silent: true, data: 'private' }
    await new p.world.ServiceWorkerRegistration().showNotification('title', options)
    assert.deepEqual(p.sent.filter(([name]) => name === 'notification'), [
      ['notification', { title: 'title', body: 'b', tag: 'tag', silent: true }]
    ])
    p.Notification.permission = 'denied'
    await new p.world.ServiceWorkerRegistration().showNotification('denied', options)
    assert.equal(p.sent.filter(([name]) => name === 'notification').length, 1)
    const other = page('discord', 'https://discord.com.example.org/channels/@me', 'Discord', { worker })
    await new other.world.ServiceWorkerRegistration().showNotification('title', options)
    assert.deepEqual(other.sent, [])
  }
})

test('ミュート中は通常通知と永続通知を止め、解除後は未読数を保ったまま再開する', async () => {
  const p = page('discord', discord, '(3) Discord', { muted: true })
  const registration = new p.world.ServiceWorkerRegistration()
  const send = async () => {
    const n = new p.world.Notification('hello', { tag: 'tag' })
    n.addEventListener('click', () => {})
    assert.equal(n.tag, 'tag')
    if (!(n instanceof p.Notification)) n.close()
    await registration.showNotification('hello')
  }
  await send()
  assert.deepEqual(p.sent, [['unread', 3]])
  assert.equal(p.Notification.created, 0)
  p.events.mute({}, false)
  await send()
  p.events.mute({}, true)
  await send()
  assert.equal(p.Notification.created, 1)
  assert.deepEqual(p.sent.map(([name]) => name), ['unread', 'notification'])
})

test('停止期限を過ぎたら解除 IPC が遅れても通知を受け取る', () => {
  const p = page('discord', discord, 'Discord', { muted: Date.now() + 60000 })
  new p.world.Notification('before')
  assert.equal(p.Notification.created, 0)
  p.events.mute({}, Date.now() - 1)
  new p.world.Notification('after')
  assert.equal(p.Notification.created, 1)
})

test('オンライン復帰は本体の実イベントだけを報告する', () => {
  const p = page('discord', discord, 'Discord')
  p.events.online({ isTrusted: false })
  p.events.online({ isTrusted: true })
  assert.deepEqual(p.sent, [['unread', 0], ['online']])
  const frame = page('discord', discord, 'Discord', { frame: true })
  assert.equal(frame.events.online, undefined)
  assert.deepEqual(frame.sent, [])
})

test('異常切断後に自力で再接続したページは読み直さない', () => {
  const p = page('discord', discord, 'Discord')
  const first = new p.world.WebSocket()
  first.open({ isTrusted: true })
  first.close({ isTrusted: true, wasClean: false })
  p.events.resume()
  assert.ok(p.events.timeout)
  const replacement = new p.world.WebSocket()
  replacement.open({ isTrusted: true })
  assert.equal(p.events.timeout, undefined)
  replacement.close({ isTrusted: true, wasClean: false })
  p.events.online({ isTrusted: true })
  p.events.timeout()
  assert.deepEqual(p.sent, [['unread', 0], ['online'], ['disconnected']])
})

test('編集した欄が残るときは再読み込みを保留し、再接続を知らせる', () => {
  const p = page('discord', discord, 'Discord')
  const field = { textLength: 5, get value() { throw Error('本文を参照した') } }
  p.document.querySelectorAll = () => [field]
  p.events.input({ isTrusted: true, target: field })
  const first = new p.world.WebSocket()
  first.open({ isTrusted: true })
  first.close({ isTrusted: true, wasClean: false })
  p.events.resume()
  p.events.timeout()
  assert.deepEqual(p.sent.at(-1), ['disconnected', true])
  new p.world.WebSocket().open({ isTrusted: true })
  assert.deepEqual(p.sent.at(-1), ['reconnected'])
})

test('空の編集欄は復帰を妨げず、無音の通話と画面共有はトラック終了まで保護する', async () => {
  for (const method of ['getUserMedia', 'getDisplayMedia']) {
    const p = page('discord', discord, 'Discord')
    const field = { isContentEditable: true, textContent: '', querySelector: () => null }
    p.document.querySelectorAll = () => [field]
    p.document.createTreeWalker = () => ({
      currentNode: { data: '\u200b', parentElement: { closest: () => null } },
      nextNode() { return !this.visited && (this.visited = true) }
    })
    p.events.input({ isTrusted: true, target: field })
    const media = new p.world.MediaDevices()
    const track = { readyState: 'live' }
    media.stream = { getTracks: () => [track] }
    assert.equal(await media[method](), media.stream)
    const socket = new p.world.WebSocket()
    socket.open({ isTrusted: true })
    socket.close({ isTrusted: true, wasClean: false })
    p.events.resume()
    p.events.timeout()
    assert.deepEqual(p.sent.at(-1), ['disconnected', true])
    track.readyState = 'ended'
    p.events.timeout()
    assert.deepEqual(p.sent.at(-1), ['disconnected'])
  }
})

test('モーダルで親全体が aria-hidden でも入力済みの欄を保護する', () => {
  const p = page('discord', discord, 'Discord')
  const parent = {}
  const field = { isContentEditable: true, querySelector: () => null, contains: node => node !== parent }
  p.document.querySelectorAll = () => [field]
  p.document.createTreeWalker = () => ({
    currentNode: { data: '未送信', parentElement: { closest: () => parent } },
    nextNode() { return !this.visited && (this.visited = true) }
  })
  p.events.input({ isTrusted: true, target: field })
  const socket = new p.world.WebSocket()
  socket.open({ isTrusted: true })
  socket.close({ isTrusted: true, wasClean: false })
  p.events.resume()
  p.events.timeout()
  assert.deepEqual(p.sent.at(-1), ['disconnected', true])
})
