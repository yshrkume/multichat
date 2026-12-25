'use strict'
// 項目5。外からキー、クリック、選択画面を操作するあいだ、状態だけを記録して待つ。
const fs = require('node:fs')
const path = require('node:path')
const { js, loaded, sleep } = require('./lib')
exports.main = async (ctx) => {
  const { services, config, log, win } = ctx
  for (const s of services) await loaded(s)
  ctx.openExternal = (url) => log('external', { url })
  const cmd = path.join(path.dirname(config.log), 'command.js')
  fs.rmSync(cmd, { force: true })
  log('ready', { bounds: win.getContentBounds() })
  for (const end = Date.now() + (config.seconds ?? 120) * 1000; Date.now() < end; await sleep(100)) {
    if (!fs.existsSync(cmd)) continue
    const code = fs.readFileSync(cmd, 'utf8')
    fs.rmSync(cmd)
    if (code.trim() === 'quit') return
    try { log('answer', { value: await new Function('ctx', 'js', 'sleep', `return (async () => { ${code} })()`)(ctx, js, sleep) }) } catch (e) { log('answer', { error: String(e) }) }
  }
}
