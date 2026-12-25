'use strict'
const { contextBridge, ipcRenderer, webFrame } = require('electron')

// パスワードを入れる画面に、こちらのコードを入れない。橋渡しは本体の画面と、その中の同じ origin の枠にだけ入れる。
// about:blank や srcdoc の枠は location に名前が出ないので、origin と一番外のページで見る。
const homes = JSON.parse(process.env.MULTICHAT_HOMES)
const atHome = () => {
  try { return Object.hasOwn(homes, self.origin) && new RegExp(homes[self.origin]).test(top.location.pathname) } catch { return false } // 外のページが別の origin
}

// Notification の動きは変えず、macOS に渡せた時刻とクリックだけを本体へ知らせる。戻り値を呼ぶと元に戻る。
const bridge = () => contextBridge.executeInMainWorld({
  func: (send) => {
    const undo = []
    const replace = (object, name, make) => {
      const original = object && Object.getOwnPropertyDescriptor(object, name)
      if (!original) return
      Object.defineProperty(object, name, { ...original, value: make(original.value) })
      undo.push(() => Object.defineProperty(object, name, original))
    }
    replace(window, 'Notification', (Original) => new Proxy(Original, {
      construct(target, args, newTarget) {
        const n = Reflect.construct(target, args, newTarget)
        for (const type of ['show', 'click', 'error']) n.addEventListener(type, () => send(type, { tag: n.tag }))
        return n
      }
    }))
    replace(window.ServiceWorkerRegistration?.prototype, 'showNotification', () => async function (title, { tag = '', body = '', silent = false } = {}) {
      send('persistent', { title: String(title), tag, body, silent: !!silent, from: 'page' })
    })
    // Electron はページのバッジをそのまま Dock に出すので、サービスどうしで上書きし合う。数だけ受け取り、本体で合計する。
    replace(Navigator.prototype, 'setAppBadge', () => async (count) => send('badge', { count: Number(count ?? 0) || 0, mark: count === undefined }))
    replace(Navigator.prototype, 'clearAppBadge', () => async () => send('badge', { count: 0, mark: false }))
    return () => undo.forEach((f) => f())
  },
  args: [(type, data) => ipcRenderer.send('notification', type, data)]
})

let undo
const check = () => {
  if (atHome()) undo ??= bridge()
  else if (undo) { undo(); undo = null }
}
check()
// ページを読み直さずに、ログイン画面と本体を行き来するサービスがある。
if (top === self) navigation.addEventListener('currententrychange', check)

// 隠れている間にメモリを返す。CSS は同じ処理の中で外すので、ページのコードが display: none の状態を見ることはない。
// 隠れたページは描画の更新をしないので、レイアウトは次に見せるか、ページが寸法を読むまで作り直されない。
// ログイン画面のレイアウトには触らない。
// clearCache は名前と違い、描画プロセス全体に一番強いメモリ不足の知らせを出す（electron_api_web_frame.cc）。V8 の GC もここで動く。
ipcRenderer.on('trim', (_event, layout) => {
  const start = performance.now()
  if (layout && document.body && atHome()) {
    const { scrollWidth, scrollHeight } = document.documentElement // 縮むと、画面全体のスクロール位置が失われる
    const key = webFrame.insertCSS(`html { min-width: ${scrollWidth}px !important; min-height: ${scrollHeight}px !important } body { display: none !important }`, { cssOrigin: 'user' })
    document.elementFromPoint(0, 0) // 描画の直前まで進めさせる。寸法を読むだけだと、前のレイアウトが描画の側に残る
    webFrame.removeInsertedCSS(key)
  }
  webFrame.clearCache()
  ipcRenderer.send('trimmed', performance.now() - start)
})
