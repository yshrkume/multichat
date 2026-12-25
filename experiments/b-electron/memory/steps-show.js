'use strict'
// 隠れたサービスに戻ったとき、ページが新しい1コマを作り終えるまでの時間。レイアウトを捨てた場合と捨てない場合を交互に測る。
// 画面の計測（measure）は前のコマが見えた時刻を拾うので、ページの側の時間をここで別に見る。
const WATCH = `window.first = new Promise((done) => document.addEventListener('visibilitychange', () => {
  const start = performance.now()
  requestAnimationFrame(() => {
    const frame = performance.now()
    void document.body.offsetHeight
    const laid = performance.now()
    setTimeout(() => done({ frame: frame - start, layout: laid - frame, total: performance.now() - start }), 0)
  })
}, { once: true })); 1`
module.exports = async ({ services, hidden, select, js, sleep, log }) => {
  await sleep(10000)
  for (let lap = 0; lap < 6; lap++) {
    const trimmed = lap % 2 === 1
    if (trimmed) hidden().forEach((s) => s.view.webContents.mainFrame.send('trim', true))
    await sleep(4000)
    for (const s of hidden()) {
      await js(s, WATCH)
      select(s)
      const found = await js(s, 'window.first')
      log('first-frame', { service: s.id, trimmed, ...Object.fromEntries(Object.entries(found).map(([k, v]) => [k, +v.toFixed(1)])) })
      await sleep(1000)
      select(services[0])
      await sleep(500)
    }
  }
}
