'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { newCode, seal, unseal, pack, unpack } = require('../app/transfer')
const { load, save, add } = require('../app/state')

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
  const cookie = { name: 'sid', value: 'v', domain: 'mail.google.com', hostOnly: true, path: '/', secure: true, httpOnly: true, sameSite: 'lax', expirationDate: 4e9 }
  const wide = { ...cookie, name: 'wide', domain: '.google.com', hostOnly: false }
  const source = sessions({ gmail: [cookie, wide, { ...cookie, name: 'refused' }] })
  const payload = JSON.parse(JSON.stringify(await pack(from, source.of)))

  const to = profile(t)
  store(to, 'gmail', 'old')
  const target = sessions()
  const discarded = []
  const failed = await unpack(to, payload, target.of, async old => {
    discarded.push(old)
    fs.rmSync(old, { recursive: true })
  })
  assert.equal(failed, 1)
  assert.deepEqual(discarded, [path.join(to, 'Partitions')])
  assert.deepEqual(load(to).items, load(from).items)
  const saved = id => path.join(to, 'Partitions', id, 'Local Storage/leveldb')
  assert.equal(fs.readFileSync(path.join(saved('slack'), '000003.log'), 'utf8'), 'slack token')
  assert.equal(fs.readFileSync(path.join(saved(second.id), '000003.log'), 'utf8'), 'discord token')
  assert.ok(!fs.existsSync(path.join(saved('slack'), 'LOCK')))
  assert.ok(!fs.existsSync(saved('messenger')))
  const [host, domain] = target.jars.get('gmail')
  assert.equal(host.url, 'https://mail.google.com/')
  assert.ok(!('domain' in host))
  assert.equal(domain.domain, '.google.com')
  assert.equal(domain.url, 'https://google.com/')
})

test('保存先の外を指すファイル名は書かない', async t => {
  const to = profile(t)
  const payload = { items: [{ id: 'slack', kind: 'slack' }], workspace: '', accounts: { slack: { cookies: [], files: { '../../evil': '' } } } }
  await assert.rejects(unpack(to, payload, sessions().of))
})
