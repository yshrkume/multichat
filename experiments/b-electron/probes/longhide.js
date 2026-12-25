'use strict'
// 項目3。隠して長くたつと Chromium はタイマーをさらに絞る。7分間、1分ごとに数える。
const { js, loaded, sleep, get } = require('./lib')
exports.timeout = 560
exports.main = async ({ services, log }) => {
  for (const s of services) await loaded(s)
  for (let minute = 0; minute < 7; minute++) {
    await Promise.all(services.map((s) => js(s, 'Object.assign(count, { interval: 0, raf: 0, ws: 0, maxGap: 0 }); 1')))
    for (const s of services) get(new URL(s.url).port, `/send?service=${s.id}&n=2&gap=20000`)
    await sleep(60000)
    const row = {}
    for (const s of services) row[s.id] = await js(s, `({ ...count, maxGap: Math.round(count.maxGap), visible: document.visibilityState })`)
    log('sample', { label: `隠して ${minute}〜${minute + 1} 分`, row })
  }
}
