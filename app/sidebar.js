const find = selector => document.querySelector(selector)
const list = find('ol')
const edit = find('#edit')
const reload = find('#reload')
const dialog = find('#addition')
const settings = find('#settings')
const search = find('#search')
const compact = find('#compact')
const kind = find('#kind')
const workspace = find('#workspace')
const { action, onState, onSearch } = window.sidebar
let items = []
let active
let editing = false
let afterExpand
let query = ''

const titles = new Map(Array.from(kind.options, option => [option.value, option.text]))
// Only the default display names include the original account number.
// Reserve those first, then keep each assignment across moves and renames.
const numbers = new Map()
function assignNumbers() {
  const groups = Map.groupBy(items, item => item.kind)
  for (const [kind, group] of groups) {
    if (group.length < 2) continue
    numbers.set(kind, 1)
    const used = new Set(group.map(item => numbers.get(item.id)))
    const prefix = titles.get(kind) + ' '
    for (const { id, label } of group) {
      if (numbers.has(id) || !label.startsWith(prefix)) continue
      const n = Number(label.slice(prefix.length))
      if (Number.isInteger(n) && n > 0 && n <= group.length && !used.has(n)) {
        numbers.set(id, n)
        used.add(n)
      }
    }
    let next = 1
    for (const { id } of group.sort((a, b) => a.id.localeCompare(b.id))) {
      if (numbers.has(id)) continue
      while (used.has(next)) next++
      numbers.set(id, next++)
    }
  }
}

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value
}

function expanded(callback) {
  if (!document.body.classList.contains('compact')) return callback()
  if (!afterExpand) action({ type: 'compact' })
  afterExpand = callback
}

function configure(id) {
  const item = items.find(item => item.id === id)
  const number = numbers.get(id)
  find('#settings-heading').textContent = titles.get(item.kind) + (number ? ' ' + number : '') + ' の設定'
  const name = find('#name')
  name.value = item.label
  name.setCustomValidity('')
  name.oninput = () => name.setCustomValidity('')
  find('#mute').checked = item.muted
  find('#rename').onsubmit = event => {
    event.preventDefault()
    const label = name.value.trim().normalize()
    if (Array.from(label).length > 40 || /[\p{Cc}\p{Bidi_Control}]/u.test(label)) {
      name.setCustomValidity('表示名は制御文字を含めず、40文字以内で入力してください。')
      name.reportValidity()
      return
    }
    if (label !== item.label) action({ type: 'rename', id, name: label })
    if (find('#mute').checked !== item.muted) action({ type: 'mute', id })
    settings.close()
  }
  settings.showModal()
  name.select()
}
find('#dismiss').onclick = () => settings.close()

function makeRow({ id, kind }) {
  const row = find('#row').content.firstElementChild.cloneNode(true)
  row.dataset.id = id
  const [select, up, down, more] = row.children
  const mark = select.querySelector('.mark')
  mark.dataset.kind = kind
  mark.firstElementChild.setAttribute('href', '#icon-' + kind)
  select.onclick = () => {
    clearFilter()
    select.scrollIntoView({ block: 'nearest' })
    action({ type: 'select', id })
  }
  more.onclick = () => expanded(() => {
    const opener = editing ? select : more
    opener.focus()
    configure(id)
  })
  select.oncontextmenu = event => {
    event.preventDefault()
    more.click()
  }
  for (const [button, step] of [[up, -1], [down, 1]]) {
    button.onclick = () => {
      button.focus()
      const to = items.findIndex(item => item.id === id) + step
      action({ type: 'move', id, to })
    }
  }
  return row
}

function render() {
  if (items.length < 2 || query) editing = false
  edit.hidden = items.length < 2 || Boolean(query)
  setText(edit, editing ? '完了' : '並べ替え')
  edit.setAttribute('aria-pressed', String(editing))
  document.body.classList.toggle('editing', editing)
  reload.disabled = !items.some(item => item.id === active)
  find('#empty').hidden = items.length !== 0
  const rows = new Map(Array.from(list.children, row => [row.dataset.id, row]))
  items.forEach((item, index) => {
    const { id, label, kind, status, unread, muted } = item
    const row = rows.get(id) ?? makeRow(item)
    rows.delete(id)
    const [select, up, down, more] = row.children
    const [, name, bell, badge, shortcut, detail, account] = select.children
    const number = numbers.get(id)
    const identity = number ? titles.get(kind) + ' ' + number : ''
    const description = identity && identity !== label ? label + '（' + identity + '）' : label
    account.hidden = !number
    setText(account, String(number ?? ''))
    row.hidden = ![label, titles.get(kind), identity].some(text => text.normalize('NFKC').toLowerCase().includes(query))
    select.draggable = items.length > 1 && !query
    const message = status
    const count = unread === null ? '未読数を取得できません' : '未読' + unread + '件'
    setText(shortcut, index < 9 ? '⌘' + (index + 1) : '')
    select.title = [description, shortcut.textContent, muted && '通知をミュート中', count, message].filter(Boolean).join('、')
    select.setAttribute('aria-label', select.title)
    select.setAttribute('aria-current', String(id === active))
    setText(name, label)
    bell.toggleAttribute('hidden', !muted)
    badge.hidden = !unread || editing
    setText(badge, unread > 999 ? '999+' : String(unread))
    setText(detail, [message, unread === null && (editing ? '未読数不明' : '未読数を取得できません')].filter(Boolean).join('・'))
    detail.hidden = !detail.textContent
    up.hidden = down.hidden = !editing
    const focused = document.activeElement
    up.disabled = index === 0
    down.disabled = index === items.length - 1
    if (focused === up && up.disabled) down.focus()
    if (focused === down && down.disabled) up.focus()
    up.setAttribute('aria-label', description + 'を上へ移動')
    down.setAttribute('aria-label', description + 'を下へ移動')
    more.title = description + 'の設定'
    more.setAttribute('aria-label', more.title)
    const before = list.children[index] ?? null
    if (!row.isConnected) list.insertBefore(row, before)
    else if (row !== before) list.moveBefore(row, before)
  })
  for (const row of rows.values()) row.remove()
  if (document.activeElement.closest('li[hidden]')) search.focus()
  find('#no-results').hidden = !query || Boolean(find('li:not([hidden])'))
}

function clearFilter() {
  if (!search.value && !query) return
  query = ''
  search.value = ''
  render()
}

onState(state => {
  const changed = active !== state.active || Boolean(state.compact) !== document.body.classList.contains('compact')
  if (changed) query = search.value = ''
  if (state.compact) editing = false
  document.body.classList.toggle('compact', Boolean(state.compact))
  compact.title = state.compact ? 'サイドバーを展開' : 'サイドバーを折りたたむ'
  compact.setAttribute('aria-label', compact.title)
  const moved = editing && items.some((item, index) => item.id !== state.items[index]?.id)
  const added = items.length !== state.items.length
  items = state.items
  if (added) assignNumbers()
  active = state.active
  render()
  if (moved) list.querySelector(':focus')?.scrollIntoView({ block: 'nearest' })
  if (changed) find('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  if (afterExpand && !state.compact) {
    const callback = afterExpand
    afterExpand = null
    callback()
  }
})

compact.onclick = () => action({ type: 'compact' })
edit.onclick = () => {
  editing = !editing
  render()
  if (editing) find('[aria-current="true"]')?.focus()
  else edit.focus()
}
reload.onclick = () => action({ type: 'reload', id: active })

function focusSearch() {
  if (find('dialog[open]')) return
  expanded(() => {
    if (editing) edit.click()
    search.focus()
    search.select()
  })
}
onSearch(focusSearch)
find('#open-search').onclick = focusSearch
function filter(event) {
  if (event.isComposing) return
  query = search.value.trim().normalize('NFKC').toLowerCase()
  render()
}
search.oninput = filter
search.addEventListener('compositionend', filter)
document.onkeydown = event => {
  if (event.isComposing || event.keyCode === 229 || find('dialog[open]') || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'Escape') {
    event.preventDefault()
    if (editing) edit.click()
    clearFilter()
    find('[aria-current="true"]')?.focus()
    return
  }
  const target = event.target
  if (target !== search && !target.matches('.service')) return
  const buttons = Array.from(list.querySelectorAll('li:not([hidden]) .service'))
  if (event.key === 'Enter') {
    event.preventDefault()
    const choice = target === search ? buttons[0] : target
    choice?.focus()
    choice?.click()
    return
  }
  const index = buttons.indexOf(target)
  let next
  if (event.key === 'ArrowDown') next = index + 1
  else if (event.key === 'ArrowUp') next = index < 0 ? buttons.length - 1 : index - 1
  else if (target !== search && event.key === 'Home') next = 0
  else if (target !== search && event.key === 'End') next = buttons.length - 1
  else return
  event.preventDefault()
  if (next < 0 && !document.body.classList.contains('compact')) search.focus()
  else buttons[next]?.focus()
}

let dragging
const nav = find('nav')
list.ondragstart = event => {
  dragging = event.target.closest('li')
  event.dataTransfer.effectAllowed = 'move'
  dragging.classList.add('dragging')
}

function clearDrop() {
  find('.before, .after')?.classList.remove('before', 'after')
}

function insertionIndex(y) {
  for (let i = 0; i < list.children.length; i++) {
    const rect = list.children[i].getBoundingClientRect()
    if (y < rect.top + rect.height / 2) return i
  }
  return items.length
}

nav.ondragover = event => {
  if (!dragging) return
  event.preventDefault()
  const index = insertionIndex(event.clientY)
  clearDrop()
  if (index === items.length) list.lastElementChild.classList.add('after')
  else list.children[index].classList.add('before')
}
nav.ondragleave = event => {
  if (!nav.contains(event.relatedTarget)) clearDrop()
}
nav.ondrop = event => {
  if (!dragging) return
  event.preventDefault()
  const index = insertionIndex(event.clientY)
  const id = dragging.dataset.id
  const from = items.findIndex(item => item.id === id)
  const to = index > from ? index - 1 : index
  if (to !== from) action({ type: 'move', id, to })
}
list.ondragend = () => {
  clearDrop()
  dragging?.classList.remove('dragging')
  dragging = null
}

function updateWorkspace() {
  workspace.disabled = find('#slack').hidden = kind.value !== 'slack'
  workspace.setCustomValidity('')
}

find('#add').onclick = () => expanded(() => {
  dialog.querySelector('form').reset()
  updateWorkspace()
  dialog.showModal()
})
find('#cancel').onclick = () => dialog.close()
kind.onchange = updateWorkspace
workspace.oninput = () => workspace.setCustomValidity('')
dialog.querySelector('form').onsubmit = event => {
  event.preventDefault()
  const slug = workspace.disabled ? '' : workspace.value.trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\.slack\.com\/?$/, '')
  if (!workspace.disabled && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) {
    workspace.setCustomValidity('ワークスペースの英数字とハイフンの部分を入力してください。')
    workspace.reportValidity()
    return
  }
  action({ type: 'add', kind: kind.value, workspace: slug })
  dialog.close()
}

action({ type: 'ready' })
