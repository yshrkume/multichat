'use strict'
// 項目5。マイクとカメラは Chromium の偽の装置で、許可の流れと配線だけを見る（switches で指定する）。
const fs = require('node:fs')
const path = require('node:path')
const { js, loaded, sleep, until } = require('./lib')
exports.main = async (ctx) => {
  const { services, config, log, win, electron: { app, BrowserWindow, systemPreferences, desktopCapturer } } = ctx
  const [s, b] = services
  await loaded(s); await loaded(b)
  const out = {}
  out.tcc = Object.fromEntries(['microphone', 'camera', 'screen'].map((k) => [k, systemPreferences.getMediaAccessStatus(k)]))
  out.userMedia = await js(s, `navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then((m) => { window.media = m; return m.getTracks().map((t) => [t.kind, t.label, t.readyState]) }, String)`)
  out.webrtc = await js(s, `(async () => {
    const a = new RTCPeerConnection(), c = new RTCPeerConnection()
    a.onicecandidate = (e) => c.addIceCandidate(e.candidate); c.onicecandidate = (e) => a.addIceCandidate(e.candidate)
    window.media.getTracks().forEach((t) => a.addTrack(t, window.media))
    const got = []; c.ontrack = (e) => got.push(e.track.kind)
    await a.setLocalDescription(await a.createOffer()); await c.setRemoteDescription(a.localDescription)
    await c.setLocalDescription(await c.createAnswer()); await a.setRemoteDescription(c.localDescription)
    await new Promise((r) => setTimeout(r, 4000))
    const stats = [...(await c.getStats()).values()].filter((x) => x.type === 'inbound-rtp').map((x) => ({ kind: x.kind, packets: x.packetsReceived, frames: x.framesDecoded }))
    return { state: c.connectionState, got, stats }
  })()`)
  // 通話中に裏へ回しても音声と映像が流れ続けるか。
  ctx.select(b)
  await sleep(6000)
  out.hiddenCall = await js(s, `({ visible: document.visibilityState, live: window.media.getTracks().map((t) => [t.kind, t.readyState, t.muted]), interval: count.interval })`)
  ctx.select(s)
  await js(s, `window.media.getTracks().forEach((t) => t.stop()); 1`)

  // 窓とリンク
  const opened = []
  ctx.openExternal = (url) => { opened.push(url); log('external', { url }) }
  await js(s, `document.getElementById('ext').click(); 1`)
  await js(s, `document.getElementById('pop').click(); 1`)
  await sleep(2000)
  const pops = BrowserWindow.getAllWindows()
  out.links = { external: opened, popups: await Promise.all(pops.map(async (w) => ({ url: w.webContents.getURL(), sameSession: w.webContents.session === s.session, cookie: await w.webContents.executeJavaScript('document.cookie') }))) }
  pops.forEach((w) => w.close())
  const back = new Promise((r) => app.once('open-url', (_e, url) => r(url)))
  await ctx.electron.shell.openExternal('multichat-proto-b://handoff')
  out.openExternalReachedLaunchServices = await Promise.race([back, sleep(5000).then(() => null)])

  // 保存。場所を決めておけば保存の画面は出ない。
  const saved = path.join(path.dirname(config.log), 'downloaded.txt')
  const done = new Promise((r) => s.session.once('will-download', (_e, item) => { item.setSavePath(saved); item.once('done', (_e2, state) => r({ state, name: item.getFilename() })) }))
  await js(s, `document.getElementById('dl').click(); 1`)
  out.download = { ...(await Promise.race([done, sleep(5000).then(() => ({ state: 'timeout' }))])), body: fs.existsSync(saved) && fs.readFileSync(saved, 'utf8') }
  return out
}
