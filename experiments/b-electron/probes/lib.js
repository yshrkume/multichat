'use strict'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const js = (svc, code) => svc.view.webContents.executeJavaScript(code, true)
async function until(test, ms = 20000, step = 100) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) { const v = await test(); if (v) return v }
  throw new Error(`timeout: ${test}`)
}
const loaded = (svc) => until(() => svc.view && js(svc, `document.readyState === 'complete' && window.count?.interval > 2`).catch(() => false))
const get = async (port, path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json()
module.exports = { sleep, js, until, loaded, get }
