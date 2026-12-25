'use strict'
// 5つのサービスを並べる設定（real-open）を、テストページで確かめる。本物の形をまねて、ログイン画面を別の場所に置く。
const { js, sleep, until, get } = require('./lib')
exports.main = async (ctx) => {
  const { services, win, electron: { BrowserWindow, Menu, app } } = ctx
  const [slack, gmail, chatwork, discord, messenger] = services
  const { port } = new URL(slack.url)
  const external = []
  ctx.openExternal = (url) => external.push(url)
  const popups = () => BrowserWindow.getAllWindows().length
  const at = (s) => s.view.webContents.getURL()
  const go = async (s, url) => { await s.view.webContents.loadURL(url); await sleep(300) }
  for (const s of services) await until(() => s.view && js(s, 'document.readyState === "complete"').catch(() => false))
  const out = { title: { start: win.getTitle() } }

  // 1. 橋渡しは本体の画面だけに入るか。[ページ, その中の名前のない枠] の順に見る。
  const patched = `new Promise((resolve) => {
    const has = (w) => !w.ServiceWorkerRegistration.prototype.showNotification.toString().includes('native code')
    const f = document.body.appendChild(document.createElement('iframe'))
    f.srcdoc = '<p>frame'
    setTimeout(() => { resolve([has(window), has(f.contentWindow)]); f.remove() }, 500)
  })`
  out.bridge = { slackSignin: await js(slack, patched), gmail: await js(gmail, patched), discordBeforeLogin: await js(discord, patched) }
  await js(discord, `history.pushState(0, '', '/channels/@me')`)
  out.bridge.discordAfterLogin = await js(discord, patched)
  await js(discord, `history.pushState(0, '', '/login')`)
  out.bridge.discordLoggedOut = await js(discord, patched)
  await js(discord, `history.pushState(0, '', '/channels/@me')`)
  out.bridge.discordAgain = await js(discord, patched)
  await go(messenger, new URL('/login.php', messenger.url).href)
  out.bridge.messengerLogin = await js(messenger, patched)
  await go(messenger, messenger.url)
  out.bridge.messenger = await js(messenger, patched)

  // 2. ログインの途中。独自のスキームでアプリへ移ろうとしても残り、本体を別の窓で開こうとしたら元の画面で開く。
  const signin = at(slack)
  const permission = `(async () => ({ state: Notification.permission, request: await Notification.requestPermission() }))()`
  out.permission = { signin: await js(slack, permission) }
  await js(slack, `window.open('multichat-none://open'); document.body.append(Object.assign(document.createElement('iframe'), { src: 'multichat-none://frame' })); location.href = 'multichat-none://move'; 1`)
  await sleep(1500)
  out.scheme = { stayed: at(slack) === signin, external: [...external], windows: popups() }
  await js(slack, `window.open('${slack.origin}/client/T1'); 1`)
  await until(() => at(slack) === `${slack.origin}/client/T1` && !slack.view.webContents.isLoading())
  await sleep(500)
  out.scheme.entered = { windows: popups(), bridge: await js(slack, patched) }
  await js(slack, `location.href = 'multichat-none://move'; 1`)
  await sleep(1000)
  out.scheme.afterLogin = { url: at(slack), external: [...external] }

  // 3. 許可は本体の origin だけ。空の窓は開いた側と同じ扱い、埋め込まれた別のサイトは断る。
  out.permission.home = await js(slack, permission)
  out.permission.blankWindow = await js(slack, `(async () => { const w = window.open('about:blank'); const r = await w.Notification.requestPermission(); w.close(); return r })()`)
  await js(slack, `document.body.append(Object.assign(document.createElement('iframe'), { src: '${gmail.url}' })); 1`)
  const frame = await until(() => slack.view.webContents.mainFrame.frames.find((f) => f.url === gmail.url))
  await sleep(1000)
  out.permission.embedded = await frame.executeJavaScript(permission, true)

  // 4. 外部リンク。同じサイトの別の場所（リンクの中継や別のサービス）も外へ出す。
  external.length = 0
  await js(slack, `window.open('https://example.com/new'); window.open('http://go.${new URL(slack.origin).host}/url'); 1`)
  await js(slack, `(() => { const w = window.open('about:blank'); w.location.href = 'https://example.com/blank' })()`)
  const relay = `http://go.${new URL(slack.origin).host}`
  for (const url of ['https://example.com/same', `${relay}/same`, '/redirect?to=https://example.com/redirect', `/redirect?to=${relay}/redirect`]) {
    await js(slack, `location.href = '${url}'; 1`)
    await sleep(700)
  }
  await sleep(1000)
  out.links = { external: [...external], windows: popups(), stayed: at(slack) === `${slack.origin}/client/T1` }
  await js(slack, `location.href = '${signin}'; 1`) // ログアウトで移る場所は通す
  await until(() => at(slack) === signin)
  out.links.signedOut = external.length === out.links.external.length
  await go(slack, `${slack.origin}/client/T1`)

  // 5. 裏にあるサービスの未読。題名の形ごとに、読んだ数と印を見る。
  const titles = async (s, list) => {
    const seen = []
    for (const title of list) {
      await js(s, `document.title = ${JSON.stringify(title)}; 1`)
      await sleep(300)
      seen.push([title, s.unread.title?.count ?? null, s.unread.title?.mark ?? null])
    }
    return seen
  }
  out.unread = {
    gmail: await titles(gmail, ['Inbox (1,234) - a@example.com - Gmail', '受信トレイ (3) - a@example.com - Gmail', '(9) 件名 - a@example.com - Gmail', '受信トレイ - a@example.com - Gmail']),
    discord: await titles(discord, ['(2) Discord | #general', '• Discord | #general', 'Discord', '別の形の題名']),
    chatwork: await titles(chatwork, ['[5] Chatwork', '(6) Chatwork']),
    slack: await titles(slack, ['* general (Channel) - Team 24 - Slack', 'general (Channel) - Team 24 - 2 new items - Slack']),
    messenger: await titles(messenger, ['(1) Messenger', 'A さんからメッセージ'])
  }
  out.title.unread = win.getTitle()
  await js(messenger, 'navigator.setAppBadge(4)')
  await js(gmail, 'navigator.setAppBadge()')
  await sleep(300)
  out.badge = { messenger: messenger.unread.badge, gmail: gmail.unread.badge, dock: app.getBadgeCount(), title: win.getTitle() }
  await js(gmail, 'navigator.clearAppBadge()')

  // 6. 裏にあるサービスの通知。3つの出し方を1件ずつ。
  for (const via of ['page', 'registration', 'sw']) await get(port, `/send?service=chatwork&n=1&via=${via}`)
  await until(() => chatwork.notified >= 3)
  await sleep(500)
  out.notified = Object.fromEntries(services.map((s) => [s.id, s.notified]))

  // 7. メニューと Cmd+数字。
  const menu = Menu.getApplicationMenu().items.find((i) => i.label === 'Services').submenu.items
  out.menu = menu.map((i) => [i.label, i.accelerator ?? null])
  menu[2].click()
  out.title.menu = win.getTitle()
  for (const type of ['keyDown', 'keyUp']) chatwork.view.webContents.sendInputEvent({ type, keyCode: '5', modifiers: ['meta'] })
  await sleep(500)
  out.title.key = win.getTitle()
  return out
}
