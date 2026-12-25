'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { services, workspaceName } = require('./services')

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function read(dir, file) {
  try {
    return fs.readFileSync(path.join(dir, file), 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return ''
  }
}

function load(dir) {
  let saved
  try {
    saved = JSON.parse(read(dir, 'state.json') || '{}')
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    fs.renameSync(path.join(dir, 'state.json'), path.join(dir, `state-${Date.now()}.invalid`))
  }
  const items = []
  const ids = new Set()
  for (const item of Array.isArray(saved?.items) ? saved.items : []) {
    const { id, kind, number, workspace } = item ?? {}
    if (typeof kind !== 'string' || !Object.hasOwn(services, kind) || ids.has(id)) continue
    if (id === kind) items.push({ id, kind })
    else if (typeof id === 'string' && uuid.test(id) && Number.isSafeInteger(number) && number >= 2) {
      items.push({ id, kind, number, workspace: kind === 'slack' ? workspaceName(workspace) : '' })
    } else continue
    ids.add(id)
  }
  for (const kind of Object.keys(services)) {
    if (!ids.has(kind)) items.push({ id: kind, kind })
  }
  items.find(item => item.id === 'slack').workspace = workspaceName(read(dir, 'workspace.txt'))
  const active = ids.has(saved?.active) ? saved.active : items[0].id
  const { x, y, width, height } = saved?.bounds ?? {}
  const bounds = [x, y, width, height].every(Number.isSafeInteger) && width > 0 && height > 0
    ? { x, y, width, height } : undefined
  return { items, active, bounds }
}

function save(dir, state) {
  const file = path.join(dir, 'state.json')
  fs.writeFileSync(file + '.new', JSON.stringify(state), { mode: 0o600 })
  fs.renameSync(file + '.new', file)
}

function add(state, kind, workspace) {
  if (typeof kind !== 'string' || !Object.hasOwn(services, kind)) return
  const name = kind === 'slack' ? workspaceName(workspace) : ''
  if (kind === 'slack' && workspace && !name) return
  const number = 1 + Math.max(...state.items.filter(s => s.kind === kind).map(s => s.number ?? 1))
  const item = { id: randomUUID(), kind, number, workspace: name }
  state.items.push(item)
  return item
}

function move(state, id, to) {
  const from = state.items.findIndex(item => item.id === id)
  if (from < 0 || !Number.isInteger(to) || to < 0 || to >= state.items.length || to === from) return false
  const [item] = state.items.splice(from, 1)
  state.items.splice(to, 0, item)
  return true
}

function label({ kind, number }) {
  const name = services[kind].label
  return number ? `${name} ${number}` : name
}

module.exports = { load, save, add, move, label }
