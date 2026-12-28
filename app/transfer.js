'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { services } = require('./services')
const { MAX_ACCOUNTS, load, save } = require('./state')

const MAGIC = Buffer.from('MULTICHAT-LOGIN-1\n')
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
const LEVELDB = path.join('Local Storage', 'leveldb')
const FILE = /^(?:\d+\.(?:ldb|log|sst)|MANIFEST-\d+|CURRENT)$/

function newCode() {
  const letters = Array.from({ length: 20 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')
  return letters.match(/.{5}/g).join('-')
}

function keyOf(code, salt) {
  const letters = code.normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '')
  return crypto.scryptSync(letters, salt, 32)
}

function seal(payload, code) {
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(code, salt), iv)
  cipher.setAAD(MAGIC)
  const body = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()])
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body])
}

// コードが違うか、ファイルが壊れていれば undefined を返す。
function unseal(data, code) {
  let at = MAGIC.length
  if (data.length < at + 44 || !data.subarray(0, at).equals(MAGIC)) return
  const take = size => data.subarray(at, at += size)
  const salt = take(16)
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyOf(code, salt), take(12), { authTagLength: 16 })
  decipher.setAAD(MAGIC)
  decipher.setAuthTag(take(16))
  try {
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(at)), decipher.final()]))
  } catch {}
}

const partition = (dir, id) => path.join(dir, 'Partitions', id)

// 旧版のファイルにも外部の認証先の Cookie が含まれ得るため、両方向で絞る。
function serviceCookies(kind, cookies) {
  const root = services[kind].cookieDomain
  if (!root) return []
  return cookies.filter(({ domain }) => domain === root || domain?.endsWith('.' + root))
}

// ページを開く前に呼ぶ。Discord は閉じるときにログインを保存領域へ書き戻すので、動作中の写しでは足りない。
async function pack(dir, sessionOf) {
  const { items } = load(dir)
  const accounts = {}
  for (const { id, kind } of items) {
    const files = {}
    const folder = path.join(partition(dir, id), LEVELDB)
    if (services[kind].storage && fs.existsSync(folder)) {
      for (const name of fs.readdirSync(folder)) {
        if (FILE.test(name)) files[name] = fs.readFileSync(path.join(folder, name), 'base64')
      }
    }
    accounts[id] = { files }
  }
  for (const { id, kind } of items) {
    accounts[id].cookies = services[kind].cookieDomain
      ? serviceCookies(kind, await sessionOf(id).cookies.get({}))
      : []
  }
  return { items, workspace: items.find(item => item.id === 'slack')?.workspace ?? '', accounts }
}

function cookieDetails({ name, value, domain, hostOnly, path: scope, secure, httpOnly, sameSite, expirationDate }) {
  // http の URL で渡すと、同じ名前の Secure Cookie があるときに Chromium が拒む。
  const url = `https://${domain.replace(/^\./, '')}${scope}`
  return { url, name, value, path: scope, secure, httpOnly, sameSite, expirationDate, ...(!hostOnly && { domain }) }
}

// 取り込みが終わるまで、前の状態をここに残す。起動時に残っていれば、途中で止まっている。
const before = dir => path.join(dir, 'before-import')
const interrupted = dir => fs.existsSync(before(dir))
const kept = ['Partitions', 'workspace.txt', 'state.backup.json', 'state.json']

function setAside(dir) {
  fs.mkdirSync(path.join(dir, 'Partitions'), { recursive: true, mode: 0o700 })
  for (const name of kept.slice(1)) fs.closeSync(fs.openSync(path.join(dir, name), 'a', 0o600))
  fs.mkdirSync(before(dir), { mode: 0o700 })
  for (const name of kept) fs.renameSync(path.join(dir, name), path.join(before(dir), name))
}

function rollback(dir) {
  if (!interrupted(dir)) return false
  for (const name of kept) {
    const old = path.join(before(dir), name)
    if (!fs.existsSync(old)) continue
    fs.rmSync(path.join(dir, name), { recursive: true, force: true })
    fs.renameSync(old, path.join(dir, name))
  }
  fs.rmSync(before(dir), { recursive: true })
  return true
}

// Chromium は、Cookie をディスクに書けなくても知らせない。
function requireRoom(dir, size) {
  const { bavail, bsize } = fs.statfsSync(dir)
  if (bavail * bsize < size + 50e6) throw new Error('Not enough space')
}

// ページを開く前に呼ぶ。移せなかった Cookie の数を返す。前の状態は、すべて済んでから discard に渡す。
async function unpack(dir, { items, workspace, accounts }, sessionOf, discard) {
  const names = Object.values(accounts).flatMap(({ files }) => Object.keys(files))
  if (!Array.isArray(items) || items.length > MAX_ACCOUNTS || typeof workspace !== 'string' || !names.every(name => FILE.test(name))) {
    throw new Error('Unexpected contents')
  }
  requireRoom(dir, 2 * JSON.stringify(accounts).length)
  setAside(dir)
  fs.writeFileSync(path.join(dir, 'workspace.txt'), workspace, { mode: 0o600 })
  save(dir, { items })
  const state = load(dir)
  save(dir, state)
  for (const { id, kind } of state.items) {
    const files = Object.entries(accounts[id]?.files ?? {})
    if (!services[kind].storage || !files.length) continue
    const folder = path.join(partition(dir, id), LEVELDB)
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (const [name, data] of files) {
      fs.writeFileSync(path.join(folder, name), data, { encoding: 'base64', mode: 0o600 })
    }
  }
  let failed = 0
  for (const { id, kind } of state.items) {
    const { cookies } = sessionOf(id)
    for (const cookie of serviceCookies(kind, accounts[id]?.cookies ?? [])) {
      await cookies.set(cookieDetails(cookie)).catch(() => failed++)
    }
    await cookies.flushStore()
  }
  requireRoom(dir, 0)
  await discard(before(dir))
  return failed
}

module.exports = { newCode, seal, unseal, pack, unpack, rollback, interrupted }
