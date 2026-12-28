'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { newCode, seal, unseal, pack, unpack, rollback } = require('../app/transfer')
const { MAX_ACCOUNTS, load, save, add, remove } = require('../app/state')

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multichat-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function sessions(initial = {}) {
  const jars = new Map(Object.entries(initial))
  return {
    jars,
    of: id => ({ cookies: {
      get: async () => jars.get(id) ?? [],
      set: async cookie => {
        if (cookie.name === 'refused') throw new Error('refused')
        jars.set(id, [...jars.get(id) ?? [], cookie])
      },
      flushStore: async () => {}
    } })
  }
}

function store(dir, id, text) {
  const folder = path.join(dir, 'Partitions', id, 'Local Storage/leveldb')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, '000003.log'), text)
  fs.writeFileSync(path.join(folder, 'LOCK'), '')
  return folder
}

test('コードが合うときだけ開き、書き換えたファイルは開かない', () => {
  const code = newCode()
  assert.match(code, /^(?:[2-9A-HJKMNP-Z]{5}-){3}[2-9A-HJKMNP-Z]{5}$/)
  const data = seal({ secret: 'ログイン' }, code)
  assert.ok(!data.includes('ログイン'))
  assert.deepEqual(unseal(data, ' ' + code.toLowerCase().replaceAll('-', ' ')), { secret: 'ログイン' })
  assert.equal(unseal(data, newCode()), undefined)
  for (const at of [0, 20, 40, 50, data.length - 1]) {
    const broken = Buffer.from(data)
    broken[at] ^= 1
    assert.equal(unseal(broken, code), undefined)
  }
  assert.equal(unseal(data.subarray(0, 30), code), undefined)
})

test('並び順、Cookie、Slack と Discord の保存領域を移し、Messenger の鍵は移さない', async t => {
  const from = profile(t)
  fs.writeFileSync(path.join(from, 'workspace.txt'), 'my-team')
  const state = load(from)
  const second = add(state, 'discord')
  state.items.reverse()
  save(from, state)
  store(from, 'slack', 'slack token')
  store(from, second.id, 'discord token')
  store(from, 'messenger', 'device key')
  fs.writeFileSync(path.join(from, 'Partitions/slack/Local Storage/leveldb/.DS_Store'), '')
  const cookie = { name: 'sid', value: 'v', domain: 'www.chatwork.com', hostOnly: true, path: '/', secure: true, httpOnly: true, sameSite: 'lax', expirationDate: 4e9 }
  const wide = { ...cookie, name: 'wide', domain: '.chatwork.com', hostOnly: false }
  const source = sessions({ chatwork: [cookie, wide, { ...cookie, name: 'plain', secure: false }, { ...cookie, name: 'refused' }] })
  const payload = JSON.parse(JSON.stringify(await pack(from, source.of)))

  const to = profile(t)
  store(to, 'gmail', 'old')
  const target = sessions()
  const flushed = []
  const open = id => {
    // Local Storage は、セッションを開く前に置かないと読まれない。
    if (id === 'slack') assert.ok(fs.existsSync(path.join(saved('slack'), '000003.log')))
    const { cookies } = target.of(id)
    return { cookies: { ...cookies, flushStore: async () => { flushed.push(id) } } }
  }
  const saved = id => path.join(to, 'Partitions', id, 'Local Storage/leveldb')
  const discarded = []
  const failed = await unpack(to, payload, open, async old => {
    assert.equal(flushed.length, 6)
    discarded.push(fs.readFileSync(path.join(old, 'Partitions/gmail/Local Storage/leveldb/000003.log'), 'utf8'))
    fs.rmSync(old, { recursive: true })
  })
  assert.equal(failed, 1)
  assert.deepEqual(discarded, ['old'])
  assert.deepEqual(flushed, load(from).items.map(item => item.id))
  assert.deepEqual(load(to).items, load(from).items)
  assert.equal(fs.readFileSync(path.join(saved('slack'), '000003.log'), 'utf8'), 'slack token')
  assert.equal(fs.readFileSync(path.join(saved(second.id), '000003.log'), 'utf8'), 'discord token')
  assert.ok(!fs.existsSync(path.join(saved('slack'), 'LOCK')))
  assert.ok(!fs.existsSync(saved('messenger')))
  const [host, domain, plain] = target.jars.get('chatwork')
  assert.deepEqual(host, {
    url: 'https://www.chatwork.com/', name: 'sid', value: 'v', path: '/', secure: true, httpOnly: true, sameSite: 'lax', expirationDate: 4e9
  })
  assert.equal(plain.url, 'https://www.chatwork.com/')
  assert.equal(plain.secure, false)
  assert.equal(domain.domain, '.chatwork.com')
  assert.equal(domain.url, 'https://chatwork.com/')
})

test('Gmail は並び順だけを移し、ログインは書き出さない', async t => {
  const from = profile(t)
  const state = load(from)
  const second = add(state, 'gmail')
  save(from, state)
  const cookie = { name: 'sid', value: 'v', domain: '.google.com', hostOnly: false, path: '/', secure: true }
  const source = sessions({ gmail: [cookie], [second.id]: [cookie], chatwork: [{ ...cookie, domain: '.chatwork.com' }] })
  const payload = JSON.parse(JSON.stringify(await pack(from, source.of)))
  assert.deepEqual(payload.accounts.gmail.cookies, [])
  assert.deepEqual(payload.accounts[second.id].cookies, [])

  // 旧版のファイルには Gmail の Cookie が含まれる。
  payload.accounts.gmail.cookies = [cookie]
  payload.accounts[second.id].cookies = [{ ...cookie, domain: 'mail.google.com' }]

  const to = profile(t)
  const target = sessions()
  assert.equal(await unpack(to, payload, target.of, () => {}), 0)
  assert.deepEqual(load(to).items, state.items)
  assert.deepEqual([...target.jars.keys()], ['chatwork'])
})

test('Slack の書き出しと旧版からの取り込みで、外部のログイン先の Cookie を除く', async t => {
  const cookie = domain => ({ name: 'example', value: 'test', path: '/', domain, secure: true })
  const own = ['.slack.com', 'app.slack.com'].map(cookie)
  const mixed = [...own, ...['.google.com', 'accounts.google.com', 'notslack.com', 'slack.com.example'].map(cookie)]
  const payload = await pack(profile(t), sessions({ slack: mixed }).of)
  assert.deepEqual(payload.accounts.slack.cookies, own)

  payload.accounts.slack.cookies = mixed
  const target = sessions()
  assert.equal(await unpack(profile(t), payload, target.of, () => {}), 0)
  assert.deepEqual(target.jars.get('slack').map(c => c.domain), own.map(c => c.domain))
})

test('削除したアカウントは、移した先でも戻らない', async t => {
  const from = profile(t)
  const state = load(from)
  remove(state, 'slack')
  save(from, state)
  const payload = JSON.parse(JSON.stringify(await pack(from, sessions().of)))
  const to = profile(t)
  await unpack(to, payload, sessions().of, () => {})
  assert.deepEqual(load(to).items, state.items)
})

test('保存先の外を指すファイル名は書かない', async t => {
  const to = profile(t)
  const payload = { items: [{ id: 'slack', kind: 'slack' }], workspace: '', accounts: { slack: { cookies: [], files: { '../../evil': '' } } } }
  await assert.rejects(unpack(to, payload, sessions().of))
  assert.deepEqual(fs.readdirSync(to), [])
})

test('多すぎるアカウントと、空き容量の不足は、前の状態に触れる前に断る', async t => {
  const to = profile(t)
  const many = { items: Array(MAX_ACCOUNTS + 1).fill({ id: 'slack', kind: 'slack' }), workspace: '', accounts: {} }
  await assert.rejects(unpack(to, many, sessions().of))
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 10e6, bsize: 1 }))
  await assert.rejects(unpack(to, { ...many, items: [] }, sessions().of))
  assert.deepEqual(fs.readdirSync(to), [])
})

test('取り込みの間に空き容量がなくなったら、前のログインを捨てない', async t => {
  const to = profile(t)
  store(to, 'gmail', 'old login')
  const free = [1e9, 0]
  t.mock.method(fs, 'statfsSync', () => ({ bavail: free.shift(), bsize: 1 }))
  let discarded = false
  await assert.rejects(unpack(to, { items: [], workspace: '', accounts: {} }, sessions().of, () => { discarded = true }))
  assert.ok(!discarded)
  assert.ok(rollback(to))
  assert.equal(fs.readFileSync(path.join(to, 'Partitions/gmail/Local Storage/leveldb/000003.log'), 'utf8'), 'old login')
})

test('取り込みが途中で止まったら、前のログインと並び順に戻す', async t => {
  const to = profile(t)
  fs.writeFileSync(path.join(to, 'workspace.txt'), 'old-team')
  const state = load(to)
  const second = add(state, 'gmail')
  save(to, state)
  store(to, second.id, 'old login')
  const payload = { items: [{ id: 'slack', kind: 'slack' }], workspace: 'new-team', accounts: { slack: { cookies: [], files: { '000003.log': '' } } } }
  await assert.rejects(unpack(to, payload, () => { throw new Error('disk full') }))
  assert.deepEqual(load(to).items.map(item => item.id), ['slack'])
  assert.ok(rollback(to))
  assert.deepEqual(load(to).items, state.items)
  assert.equal(load(to).items[0].workspace, 'old-team')
  assert.equal(fs.readFileSync(path.join(to, 'Partitions', second.id, 'Local Storage/leveldb/000003.log'), 'utf8'), 'old login')
  assert.ok(!rollback(to))
})
