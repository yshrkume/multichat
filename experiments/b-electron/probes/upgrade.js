'use strict'
// Electron の版を変えたあとも、前の版が書いたログインの状態が読めるかを見る。probes/upgrade から呼ぶ。
// config.write があれば、その名前で印を書く。どの場合も、前から残っているものを先に読む。
const { js, loaded } = require('./lib')
exports.main = async ({ services, config }) => {
  const stored = {}
  for (const s of services) {
    await loaded(s)
    // Cookie はページから見えない HttpOnly も含めて、サーバーに届いた形で確かめる。
    const sent = await js(s, `fetch('/headers').then((r) => r.json()).then((h) => h.cookie ?? '')`)
    stored[s.id] = { cookies: sent.split('; ').filter(Boolean).sort(), ...(await js(s, `(async () => {
      const db = await new Promise((ok, ng) => { const r = indexedDB.open('upgrade'); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error) })
      const idb = await new Promise((ok) => { const r = db.transaction('kv').objectStore('kv').getAllKeys(); r.onsuccess = () => ok(r.result) })
      db.close()
      return { local: Object.keys(localStorage).sort(), idb }
    })()`)) }
    if (!config.write) continue
    const cookie = { url: s.url, value: `${s.id}-${config.write}`, expirationDate: Date.now() / 1000 + 86400 * 30 }
    await s.session.cookies.set({ ...cookie, name: `${config.write}-page` })
    await s.session.cookies.set({ ...cookie, name: `${config.write}-login`, httpOnly: true, secure: true, sameSite: 'no_restriction' })
    await js(s, `new Promise((ok, ng) => {
      localStorage['${config.write}'] = '${s.id}'
      const r = indexedDB.open('upgrade')
      r.onsuccess = () => { const t = r.result.transaction('kv', 'readwrite', { durability: 'strict' }); t.objectStore('kv').put('${s.id}', '${config.write}'); t.oncomplete = () => { r.result.close(); ok(1) }; t.onerror = () => ng(t.error) }
    })`)
    await s.session.cookies.flushStore()
    s.session.flushStorageData()
  }
  return { electron: process.versions.electron, chromium: process.versions.chrome, stored }
}
