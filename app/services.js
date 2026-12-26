'use strict'

const services = {
  slack: {
    label: 'Slack', origin: 'https://app.slack.com',
    login: /^https:\/\/(?:[a-z0-9-]+\.)?slack\.com\//,
    files: 'https://files.slack.com'
  },
  gmail: {
    label: 'Gmail', origin: 'https://mail.google.com',
    login: /^https:\/\/accounts\.(?:google|youtube)\.com\//
  },
  chatwork: {
    label: 'Chatwork', origin: 'https://www.chatwork.com',
    login: /^https:\/\/auth\.chatwork\.com\//
  },
  discord: { label: 'Discord', origin: 'https://discord.com', path: '/app' },
  messenger: { label: 'Messenger', origin: 'https://www.facebook.com', path: '/messages/' }
}

function workspaceName(value) {
  if (typeof value !== 'string') return ''
  const name = value.trim().toLowerCase()
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name : ''
}

function startURL({ kind, workspace }) {
  if (kind === 'slack') {
    const name = workspaceName(workspace)
    return name ? `https://${name}.slack.com/` : 'https://slack.com/signin'
  }
  const { origin, path } = services[kind]
  return origin + (path ?? '/')
}

function navigation(kind, current, target, popup) {
  const { origin, files, login } = services[kind]
  if (target === 'about:blank' && popup) return 'allow'
  const url = URL.parse(target)
  if (!url || url.username || url.password) return 'deny'
  if (url.protocol === 'https:') {
    const signingIn = current && URL.parse(current)?.origin !== origin
    if (popup && signingIn && url.origin === origin) return 'return'
    if (url.origin === origin || url.origin === files || login?.test(url.href) || signingIn) return 'allow'
  }
  return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? 'external' : 'deny'
}

const permissions = new Set(['notifications', 'media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write'])

function allowed(origin, permission, source) {
  return permissions.has(permission) && URL.parse(source)?.origin === origin
}

// Slack のクライアントでだけ、末尾の明示的な新着件数を補助情報として使う。
function slackTitleCount(url, title) {
  const page = URL.parse(url)
  if (page?.origin !== services.slack.origin || !/^\/client(?:\/|$)/.test(page.pathname)) return null
  const part = title.trim().replace(/ - Slack$/, '').split(' - ').at(-1)
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)\s*(?:(?:new|unread) messages?|new items?|件(?:の(?:新着|新しい|未読)(?:アイテム|メッセージ))?)$/i.exec(part)
  if (!match) return null
  const value = Number(match[1].replaceAll(',', ''))
  return Number.isSafeInteger(value) ? value : null
}

module.exports = { slackTitleCount, services, workspaceName, startURL, navigation, allowed }
