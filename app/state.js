'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { services, workspaceName } = require('./services')

const MAX_ACCOUNTS = 50
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function read(dir, file) {
  try {
    return fs.readFileSync(path.join(dir, file), 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return ''
  }
}

function valid(item) {
  const { kind, id, number } = item ?? {}
  if (typeof kind !== 'string' || !Object.hasOwn(services, kind)) return false
  return id === kind || (typeof id === 'string' && uuid.test(id) && Number.isSafeInteger(number) && number >= 1)
}

function restore(dir) {
  for (const name of ['state.json', 'state.backup.json']) {
    const file = path.join(dir, name)
    if (!fs.existsSync(file)) continue
    try {
      const saved = JSON.parse(read(dir, name))
      if (Array.isArray(saved?.items) && saved.items.some(valid)) return saved
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    fs.renameSync(file, file + '.' + randomUUID() + '.invalid')
  }
  return {}
}

function rename(item, value) {
  if (typeof value !== 'string') return false
  const name = value.trim().normalize()
  if (Array.from(name).length > 40 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) return false
  if (name) item.name = name
  else delete item.name
  return true
}

// アイコンの背景。Chatwork と Discord だけは、サービスの色も選べる。
function tones(kind) {
  return ['chatwork', 'discord'].includes(kind) ? ['brand', 'white', 'black'] : ['white', 'black']
}

function paint(item, tone) {
  if (tones(item.kind).includes(tone)) item.tone = tone
}

// 選んでいなければ、同じサービスの2つ目、4つ目を黒にする。
function toneOf({ kind, number = 1, tone }) {
  return tone ?? (number % 2 ? tones(kind)[0] : 'black')
}

function load(dir) {
  const saved = restore(dir)
  const items = []
  const ids = new Set()
  for (const item of Array.isArray(saved?.items) ? saved.items : []) {
    const { id, kind, number, workspace } = item ?? {}
    if (!valid(item) || ids.has(id)) continue
    if (id === kind) items.push({ id, kind })
    else {
      items.push({ id, kind, number, workspace: kind === 'slack' ? workspaceName(workspace) : '' })
    }
    const restored = items.at(-1)
    rename(restored, item.name)
    if (item.muted === true) restored.muted = true
    paint(restored, item.tone)
    ids.add(id)
  }
  if (!items.length) items.push(...Object.keys(services).map(kind => ({ id: kind, kind })))
  const slack = items.find(item => item.id === 'slack')
  if (slack) slack.workspace = workspaceName(read(dir, 'workspace.txt'))
  const active = ids.has(saved?.active) ? saved.active : items[0].id
  const { x, y, width, height } = saved?.bounds ?? {}
  const bounds = [x, y, width, height].every(Number.isSafeInteger) && width > 0 && height > 0
    ? { x, y, width, height } : undefined
  const state = { items, active, bounds }
  const now = Date.now()
  if (Number.isSafeInteger(saved.pauseUntil) && saved.pauseUntil > now && saved.pauseUntil <= now + 4 * 3600000) {
    state.pauseUntil = saved.pauseUntil
  }
  const removed = (Array.isArray(saved.removed) ? saved.removed : [])
    .filter(id => typeof id === 'string' && (uuid.test(id) || Object.hasOwn(services, id)) && !items.some(item => item.id === id))
  if (removed.length) state.removed = removed
  return state
}

function save(dir, state) {
  const contents = JSON.stringify(state)
  for (const name of ['state.json', 'state.backup.json']) {
    const file = path.join(dir, name)
    fs.writeFileSync(file + '.new', contents, { mode: 0o600, flush: true })
    fs.renameSync(file + '.new', file)
  }
}

function add(state, kind, workspace) {
  if (typeof kind !== 'string' || !Object.hasOwn(services, kind)) return
  if (state.items.length >= MAX_ACCOUNTS) return
  const name = kind === 'slack' ? workspaceName(workspace) : ''
  if (kind === 'slack' && workspace && !name) return
  const taken = new Set(state.items.filter(s => s.kind === kind).map(s => s.number ?? 1))
  let number = 1
  while (taken.has(number)) number++
  const item = { id: randomUUID(), kind, number, workspace: name }
  state.items.push(item)
  return item
}

function remove(state, id) {
  const index = state.items.findIndex(item => item.id === id)
  if (index < 0 || state.items.length === 1) return false
  state.items.splice(index, 1)
  state.removed = [...state.removed ?? [], id]
  return true
}

// 削除したアカウントの保存領域を消す。ページを開いている間は消せないので、開く前に呼ぶ。
function sweep(dir, state) {
  if (!state.removed) return
  for (const id of state.removed) fs.rmSync(path.join(dir, 'Partitions', id), { recursive: true, force: true })
  if (state.removed.includes('slack')) fs.rmSync(path.join(dir, 'workspace.txt'), { force: true })
  delete state.removed
  save(dir, state)
}

function move(state, id, to) {
  const from = state.items.findIndex(item => item.id === id)
  if (from < 0 || !Number.isInteger(to) || to < 0 || to >= state.items.length || to === from) return false
  const [item] = state.items.splice(from, 1)
  state.items.splice(to, 0, item)
  return true
}

function label({ kind, number, name: custom }) {
  if (custom) return custom
  const name = services[kind].label
  return number > 1 ? `${name} ${number}` : name
}

module.exports = { MAX_ACCOUNTS, load, save, add, remove, sweep, move, label, rename, tones, paint, toneOf }
