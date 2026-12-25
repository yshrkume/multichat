'use strict'
// 何もしないまま 40 秒置いてから、内訳を取る。
module.exports = async ({ sleep, snapshot, trace }) => {
  await sleep(40000)
  await snapshot('idle', true)
  await trace('idle')
}
