'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MAX_ACCOUNTS, load, save, add, remove, sweep, move, label, paint, toneOf } = require('../app/state')
const { startURL, navigation, allowed } = require('../app/services')

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multichat-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('初回は5サービスを開き、Slack の設定がなければサインインに進む', t => {
  const dir = profile(t)
  const state = load(dir)
  assert.equal(state.active, 'slack')
  assert.deepEqual(state.items.map(item => item.id), ['slack', 'gmail', 'chatwork', 'discord', 'messenger'])
  assert.deepEqual(state.items.map(startURL), [
    'https://slack.com/signin', 'https://mail.google.com/', 'https://www.chatwork.com/',
    'https://discord.com/app', 'https://www.facebook.com/messages/'
  ])
  fs.writeFileSync(path.join(dir, 'workspace.txt'), 'My-Team\n')
  assert.equal(startURL(load(dir).items[0]), 'https://my-team.slack.com/')
})

test('別アカウントを移動しても番号と保存先、選択、窓の位置と大きさが残る', t => {
  const dir = profile(t)
  const state = load(dir)
  const second = add(state, 'slack', 'team-2')
  const third = add(state, 'slack')
  assert.notEqual(second.id, 'slack')
  assert.notEqual(second.id, third.id)
  state.active = second.id
  state.bounds = { x: -1280, y: 45, width: 1120, height: 800 }
  move(state, third.id, 0)
  move(state, 'slack', 6)
  const expected = ['Slack 3', 'Gmail', 'Chatwork', 'Discord', 'Messenger', 'Slack 2', 'Slack']
  assert.deepEqual(state.items.map(label), expected)
  save(dir, state)
  const restored = load(dir)
  assert.deepEqual(restored, state)
  assert.equal(startURL(restored.items[5]), 'https://team-2.slack.com/')
})

test('削除したアカウントは開き直しても戻らず、その保存領域だけを消す', t => {
  const dir = profile(t)
  const state = load(dir)
  const second = add(state, 'gmail')
  fs.writeFileSync(path.join(dir, 'workspace.txt'), 'my-team')
  const folders = ['slack', 'gmail', second.id].map(id => path.join(dir, 'Partitions', id))
  for (const folder of folders) fs.mkdirSync(folder, { recursive: true })
  assert.ok(remove(state, 'gmail'))
  assert.ok(remove(state, 'slack'))
  assert.ok(!remove(state, 'missing'))
  save(dir, state)
  const restored = load(dir)
  assert.deepEqual(restored.items.map(label), ['Chatwork', 'Discord', 'Messenger', 'Gmail 2'])
  sweep(dir, restored)
  assert.deepEqual(folders.map(folder => fs.existsSync(folder)), [false, false, true])
  assert.ok(!fs.existsSync(path.join(dir, 'workspace.txt')))
  assert.deepEqual(load(dir), restored)
  assert.equal(label(add(restored, 'gmail')), 'Gmail')
  save(dir, restored)
  assert.deepEqual(load(dir), restored)
  for (const { id } of restored.items.slice(1)) assert.ok(remove(restored, id))
  assert.ok(!remove(restored, 'chatwork'))
})

test('壊れた削除の記録で、使っているアカウントやほかのフォルダを消さない', t => {
  const dir = profile(t)
  save(dir, { ...load(dir), removed: ['gmail', [['gmail']], '../..', '', null, 'constructor'] })
  assert.equal(load(dir).removed, undefined)
})

test('不正な追加と移動は無視し、保存先に任意のパスや重複IDを使わない', t => {
  const dir = profile(t)
  const state = load(dir)
  add(state, 'constructor')
  add(state, 'slack', 'example.com/')
  move(state, 'gmail', -1)
  move(state, 'gmail', 5)
  move(state, 'missing', 1)
  assert.deepEqual(state, load(dir))
  save(dir, { items: [{ id: '../other', kind: 'gmail' }, ...state.items, ...state.items], active: '../other' })
  assert.deepEqual(load(dir), state)
  fs.writeFileSync(path.join(dir, 'state.json'), '{')
  assert.deepEqual(load(dir), state)
})

test('認証中の別窓と本体への復帰、外部リンク、禁止スキームを区別する', () => {
  const slack = 'https://app.slack.com/client/T1'
  const login = 'https://team.slack.com/'
  const outside = 'https://example.org/'
  assert.equal(navigation('slack', login, outside, true), 'allow')
  assert.equal(navigation('slack', login, slack, true), 'return')
  assert.equal(navigation('slack', slack, 'https://files.slack.com/a', true), 'allow')
  assert.equal(navigation('slack', slack, outside, true), 'external')
  assert.equal(navigation('slack', slack, 'https://app.slack.com.example.org/', false), 'external')
  assert.equal(navigation('gmail', 'https://mail.google.com/', 'https://accounts.google.com/', false), 'allow')
  for (const url of ['slack://open', 'javascript:void(0)', 'file:///etc/', 'https://x@example.org/']) {
    assert.equal(navigation('slack', login, url, true), 'deny')
  }
})

test('通知と通話は本体の origin に限る', () => {
  const origin = 'https://mail.google.com'
  for (const permission of ['notifications', 'media', 'display-capture']) {
    assert.equal(allowed(origin, permission, origin + '/mail/'), true)
    assert.equal(allowed(origin, permission, 'https://accounts.google.com/'), false)
    assert.equal(allowed(origin, permission, origin + '.example.org/'), false)
  }
  assert.equal(allowed(origin, 'openExternal', origin), false)
})

test('7件の名前とミュート、背景色を破損後も復元し、別アカウントに適用しない', t => {
  const { rename } = require('../app/state')
  const dir = profile(t)
  const state = load(dir)
  add(state, 'slack')
  const mail = add(state, 'gmail')
  assert.ok(rename(mail, '  仕事用  '))
  assert.equal(rename(mail, '\u202eabc'), false)
  assert.equal(rename(mail, 'x'.repeat(41)), false)
  mail.muted = true
  state.active = mail.id
  paint(mail, 'white')
  paint(state.items[2], 'black')
  save(dir, state)
  for (const bad of ['', 'null', '{', '{"items":[]}', '{"items":[null]}']) {
    fs.writeFileSync(path.join(dir, 'state.json'), bad)
    const restored = load(dir)
    assert.deepEqual(restored, state)
    assert.equal(label(restored.items[6]), '仕事用')
    assert.equal(label(restored.items[1]), 'Gmail')
    rename(restored.items[6], '')
    assert.equal(label(restored.items[6]), 'Gmail 2')
  }
})

test('取り込める数を超えるアカウントは追加しない', t => {
  const dir = profile(t)
  const state = load(dir)
  while (add(state, 'gmail')) {}
  assert.equal(state.items.length, MAX_ACCOUNTS)
})

test('番号は、使っていない最小のものを付ける', t => {
  const state = load(profile(t))
  add(state, 'gmail').number = Number.MAX_SAFE_INTEGER
  assert.equal(add(state, 'gmail').number, 2)
  assert.equal(add(state, 'gmail').number, 3)
})

test('背景は2つ目のアカウントを黒にし、選んだ色だけを個別に残す', t => {
  const dir = profile(t)
  const state = load(dir)
  add(state, 'gmail')
  add(state, 'gmail')
  assert.deepEqual(state.items.map(toneOf), ['white', 'white', 'brand', 'brand', 'white', 'black', 'white'])
  paint(state.items[1], 'black')
  paint(state.items[2], 'white')
  paint(state.items[4], 'brand')
  paint(state.items[5], 'url(x)')
  save(dir, { ...state, items: state.items.map((item, i) => i === 6 ? { ...item, tone: 'pink' } : item) })
  const restored = load(dir)
  assert.deepEqual(restored, state)
  assert.deepEqual(restored.items.map(toneOf), ['white', 'black', 'white', 'brand', 'white', 'black', 'white'])
})

test('通知の停止は期限内だけ復元し、破損した期限と個別ミュートを分ける', t => {
  const dir = profile(t)
  const state = load(dir)
  state.items[0].muted = true
  const now = Date.now()
  const quarter = now + 15 * 60000
  const hour = now + 3600000
  const fourHours = now + 4 * 3600000
  for (const [deadline, expected] of [
    [now - 1, undefined], ['never', undefined], [now + 86400000, undefined],
    [quarter, quarter], [hour, hour], [fourHours, fourHours]
  ]) {
    state.pauseUntil = deadline
    save(dir, state)
    const restored = load(dir)
    assert.equal(restored.pauseUntil, expected)
    assert.equal(restored.items[0].muted, true)
  }
})
