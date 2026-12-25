const find = selector => document.querySelector(selector)
const list = find('ol')
const edit = find('#edit')
const reload = find('#reload')
const dialog = find('dialog')
const kind = find('#kind')
const workspace = find('#workspace')
const { action, onState } = window.sidebar
let items = []
let active
let editing = false

const marks = { slack: '#', gmail: 'M', chatwork: 'C', discord: 'D', messenger: 'M' }
const statuses = new Map([
  ['loading', '読み込み中'],
  ['reconnecting', '再接続中'],
  ['recovering', '復旧中'],
  ['offline', 'オフライン'],
  ['error', '接続エラー'],
  ['ready', ''], ['online', ''], ['connected', ''], ['ok', ''],
])

function makeRow(id) {
  const row = document.createElement('li')
  row.dataset.id = id
  const select = document.createElement('button')
  select.className = 'service'
  select.onclick = () => action({ type: 'select', id })
  for (const name of ['mark', 'label', 'badge', 'status']) {
    const span = document.createElement('span')
    span.className = name
    select.append(span)
  }
  row.append(select)
  for (const [step, arrow] of [[-1, '↑'], [1, '↓']]) {
    const button = document.createElement('button')
    button.textContent = arrow
    button.onclick = () => {
      const to = items.findIndex(item => item.id === id) + step
      action({ type: 'move', id, to })
    }
    row.append(button)
  }
  return row
}

function render() {
  if (items.length < 2) editing = false
  edit.hidden = items.length < 2
  edit.textContent = editing ? '完了' : '並べ替え'
  reload.disabled = !items.some(item => item.id === active)
  find('#empty').hidden = items.length !== 0
  const rows = new Map(Array.from(list.children, row => [row.dataset.id, row]))
  items.forEach(({ id, label, kind, status, unread }, index) => {
    const row = rows.get(String(id)) ?? makeRow(id)
    rows.delete(String(id))
    const [select, up, down] = row.children
    const [mark, name, badge, detail] = select.children
    const message = statuses.get(status) ?? status
    const count = unread === null ? '未読数を取得できません' : '未読' + unread + '件'
    select.title = [label, count, message].filter(Boolean).join('、')
    select.setAttribute('aria-label', select.title)
    select.setAttribute('aria-current', String(id === active))
    mark.dataset.kind = kind
    mark.textContent = marks[kind]
    name.textContent = label
    badge.hidden = !unread || editing
    badge.textContent = unread > 999 ? '999+' : String(unread)
    detail.textContent = [message, unread === null && '未読数を取得できません'].filter(Boolean).join('・')
    detail.hidden = !detail.textContent
    up.hidden = down.hidden = !editing
    up.disabled = index === 0
    down.disabled = index === items.length - 1
    up.setAttribute('aria-label', label + 'を上へ移動')
    down.setAttribute('aria-label', label + 'を下へ移動')
    const before = list.children[index] ?? null
    if (!row.isConnected) list.insertBefore(row, before)
    else if (row !== before) list.moveBefore(row, before)
  })
  for (const row of rows.values()) row.remove()
}

onState(state => {
  const changed = active !== state.active
  items = state.items
  active = state.active
  render()
  if (changed) find('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
})

edit.onclick = () => {
  editing = !editing
  render()
}
reload.onclick = () => action({ type: 'reload', id: active })

function updateWorkspace() {
  workspace.disabled = find('#slack').hidden = kind.value !== 'slack'
  workspace.setCustomValidity('')
}

find('#add').onclick = () => {
  find('form').reset()
  updateWorkspace()
  dialog.showModal()
}
find('#cancel').onclick = () => dialog.close()
kind.onchange = updateWorkspace
workspace.oninput = () => workspace.setCustomValidity('')
find('form').onsubmit = event => {
  event.preventDefault()
  const slug = workspace.disabled ? '' : workspace.value.trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\.slack\.com\/?$/, '')
  if (!workspace.disabled && !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug)) {
    workspace.setCustomValidity('ワークスペースの英数字とハイフンの部分を入力してください。')
    workspace.reportValidity()
    return
  }
  action({ type: 'add', kind: kind.value, workspace: slug })
  dialog.close()
}

action({ type: 'ready' })
