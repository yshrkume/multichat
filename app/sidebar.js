const find = selector => document.querySelector(selector)
const list = find('ol')
const dialog = find('#addition')
const settings = find('#settings')
const search = find('#search')
const kind = find('#kind')
const workspace = find('#workspace')
const { action, onState, onSearch, onRename, onCode } = window.sidebar
let items = []
let active
let drawer = false
let afterOpen
let query = ''

const titles = new Map(Array.from(kind.options, option => [option.value, option.text]))
let multiple = new Set()

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value
}

// 入力欄は幅が要るので、引き出しが開いてから使う。
function opened(callback) {
  if (drawer) return callback()
  if (!afterOpen) action({ type: 'drawer', open: true })
  afterOpen = callback
}

function close() {
  action({ type: 'drawer', open: false })
}

function configure(id) {
  const item = items.find(item => item.id === id)
  if (!item) return close()
  const name = find('#name')
  name.value = item.label
  name.setCustomValidity('')
  name.oninput = () => name.setCustomValidity('')
  find('#rename').onsubmit = event => {
    event.preventDefault()
    const label = name.value.trim().normalize()
    if (Array.from(label).length > 40 || /[\p{Cc}\p{Bidi_Control}]/u.test(label)) {
      name.setCustomValidity('表示名は制御文字を含めず、40文字以内で入力してください。')
      name.reportValidity()
      return
    }
    if (label !== item.label) action({ type: 'rename', id, name: label })
    settings.close()
  }
  settings.showModal()
  name.select()
}
find('#dismiss').onclick = () => settings.close()
settings.onclose = close
dialog.onclose = close
onRename(id => opened(() => configure(id)))

const transfer = find('#transfer')
const code = find('#code')
code.oninput = () => code.setCustomValidity('')
transfer.querySelector('[type=button]').onclick = () => transfer.close()
transfer.onclose = () => {
  code.value = ''
  close()
}
transfer.querySelector('form').onsubmit = event => {
  event.preventDefault()
  action({ type: 'import', code: code.value })
}
onCode(error => opened(() => {
  if (!transfer.open) transfer.showModal()
  code.setCustomValidity(error)
  if (error) code.reportValidity()
}))

function makeRow({ id, kind }) {
  const row = find('#row').content.firstElementChild.cloneNode(true)
  row.dataset.id = id
  const [select] = row.children
  const mark = select.querySelector('.mark')
  mark.dataset.kind = kind
  mark.firstElementChild.setAttribute('href', '#icon-' + kind)
  select.onclick = () => {
    clearFilter()
    select.scrollIntoView({ block: 'nearest' })
    action({ type: 'select', id })
  }
  select.oncontextmenu = event => {
    event.preventDefault()
    action({ type: 'menu', id })
  }
  return row
}

function identityOf(item) {
  return multiple.has(item.kind) ? titles.get(item.kind) + ' ' + item.number : ''
}

function render() {
  find('#empty').hidden = items.length !== 0
  const rows = new Map(Array.from(list.children, row => [row.dataset.id, row]))
  const exact = query && items.find(item => identityOf(item).normalize('NFKC').toLowerCase() === query)
  // 黒が続くまとまりの前後だけ間を空ける。交互に並ぶときは空けない。
  const dark = index => items[index]?.tone === 'black'
  const gap = index => index > 0 && dark(index) !== dark(index - 1) && dark(dark(index) ? index + 1 : index - 2)
  items.forEach((item, index) => {
    const { id, label, kind, status, unread, muted, tone } = item
    const row = rows.get(id) ?? makeRow(item)
    rows.delete(id)
    const [select] = row.children
    const [mark, name, bell, badge, shortcut, detail] = select.children
    mark.dataset.tone = tone
    row.classList.toggle('gap', gap(index))
    const identity = identityOf(item)
    const description = identity && identity !== label ? label + '（' + identity + '）' : label
    row.hidden = exact ? item !== exact : ![label, titles.get(kind), identity].some(text => text.normalize('NFKC').toLowerCase().includes(query))
    select.draggable = items.length > 1 && !query
    const message = status
    const count = unread === null ? '未読数を取得できません' : '未読' + unread + '件'
    setText(shortcut, index < 9 ? '⌘' + (index + 1) : '')
    select.title = [description, shortcut.textContent, muted && '通知をミュート中', count, message].filter(Boolean).join('、')
    select.setAttribute('aria-label', select.title)
    select.setAttribute('aria-current', String(id === active))
    setText(name, label)
    bell.toggleAttribute('hidden', !muted)
    badge.hidden = !unread
    setText(badge, unread > 999 ? '999+' : String(unread))
    setText(detail, [message, unread === null && '未読数を取得できません'].filter(Boolean).join('・'))
    detail.hidden = !detail.textContent
    detail.classList.toggle('quiet', !message || message === '読み込み中')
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
  const changed = active !== state.active || drawer !== state.drawer
  if (changed) query = search.value = ''
  drawer = state.drawer
  document.body.classList.toggle('rail', !drawer)
  const added = items.length !== state.items.length
  items = state.items
  if (added) {
    const groups = Map.groupBy(items, item => item.kind)
    multiple = new Set([...groups].filter(([, group]) => group.length > 1).map(([kind]) => kind))
  }
  active = state.active
  render()
  if (changed) find('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  if (afterOpen && drawer) {
    const callback = afterOpen
    afterOpen = null
    callback()
  }
})

function focusSearch() {
  if (find('dialog[open]')) return
  opened(() => {
    search.focus()
    search.select()
  })
}
onSearch(focusSearch)
// 検索のまま別の場所へ移ったら引き出しを閉じる。入力中の画面は残す。
window.onblur = () => {
  if (drawer && !find('dialog[open]')) close()
}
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
    clearFilter()
    if (drawer) close()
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
  if (next < 0 && drawer) search.focus()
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

find('#add').onclick = () => opened(() => {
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
