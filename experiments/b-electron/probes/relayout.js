'use strict'
// 隠している間にレイアウトを捨てても、ページから見て何も変わらないかを確かめる。
// 同じ操作を、捨てない場合と捨てた場合で行い、位置、入力、焦点、イベントの数を比べる。
const { js, loaded, sleep } = require('./lib')
const SETUP = `(() => {
  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html; const n = t.content.firstElementChild; document.body.append(n); return n }
  const seen = window.seen = {}
  const hit = (name) => { seen[name] = (seen[name] ?? 0) + 1 }
  window.box = el('<div style="height:200px;overflow:auto">' + '<p>row</p>'.repeat(300) + '</div>')
  el('<div style="height:3000px"></div>')
  window.edit = el('<div contenteditable style="position:fixed;top:0">hello world</div>')
  window.anim = el('<div style="width:9px;height:9px;position:fixed;right:0;top:0"></div>')
  const css = document.createElement('style'); css.textContent = '@keyframes spin { to { transform: rotate(1turn) } } .spin { animation: spin 60s linear infinite }'; document.head.append(css)
  anim.addEventListener('animationstart', () => hit('animationstart')); anim.addEventListener('animationcancel', () => hit('animationcancel')); anim.className = 'spin'
  window.frameEl = el('<iframe src="/" style="position:fixed;bottom:0;right:0;width:90px;height:90px"></iframe>'); frameEl.addEventListener('load', () => hit('iframe-load'))
  window.objectEl = el('<object data="/" type="text/html" style="position:fixed;bottom:0;left:0;width:90px;height:90px"></object>'); objectEl.addEventListener('load', () => hit('object-load'))
  new ResizeObserver(() => hit('resize-observer')).observe(box)
  new IntersectionObserver((e) => e.forEach((x) => hit('intersection-' + x.isIntersecting))).observe(box)
  for (const type of ['resize', 'blur', 'focus']) window.addEventListener(type, () => hit('window-' + type))
  for (const type of ['focusin', 'focusout', 'selectionchange']) document.addEventListener(type, () => hit(type))
  document.addEventListener('scroll', (e) => hit('scroll'), true)
  window.minHeight = Infinity
  setInterval(() => { minHeight = Math.min(minHeight, box.offsetHeight) }, 700)
  text.value = 'typed but not sent'; text.focus(); text.setSelectionRange(3, 8)
  box.scrollTop = 1234; scrollTo(0, 321)
  return 1
})()`
const STATE = `({ box: box.scrollTop, page: scrollY, active: document.activeElement.id, value: text.value, selection: [text.selectionStart, text.selectionEnd],
  minHeight, spin: Math.round(anim.getAnimations()[0]?.currentTime / 1000), seen: { ...seen } })`
exports.main = async ({ services, select, log }) => {
  const [front, svc] = services
  await loaded(svc)
  select(svc)
  await js(svc, SETUP)
  await sleep(2000)
  for (const label of ['捨てない', '捨てる', '捨てない2', '捨てる2']) {
    await js(svc, 'for (const k in seen) delete seen[k]; 1')
    select(front)
    await sleep(1500)
    if (label.startsWith('捨てる')) svc.view.webContents.mainFrame.send('trim', true)
    await sleep(4000)
    select(svc)
    await sleep(1500)
    log('relayout', { label, state: await js(svc, STATE) })
  }
}
