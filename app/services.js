'use strict'

// storage: ログインを Cookie だけでなく localStorage にも置くサービス。
// cookieDomain: 移行を許す自社ドメイン。指定しないサービスは新しい Mac でログインする。
// Messenger は端末ごとの暗号鍵を持つので、Cookie だけを移し、鍵は新しい Mac で作らせる。
const services = {
  slack: {
    label: 'Slack', cookieDomain: 'slack.com', origin: 'https://app.slack.com', storage: true,
    login: /^https:\/\/(?:[a-z0-9-]+\.)?slack\.com\//,
    files: 'https://files.slack.com'
  },
  gmail: {
    label: 'Gmail', origin: 'https://mail.google.com',
    login: /^https:\/\/accounts\.(?:google|youtube)\.com\//
  },
  chatwork: {
    label: 'Chatwork', cookieDomain: 'chatwork.com', origin: 'https://www.chatwork.com',
    login: /^https:\/\/auth\.chatwork\.com\//
  },
  discord: { label: 'Discord', cookieDomain: 'discord.com', origin: 'https://discord.com', path: '/app', storage: true },
  messenger: { label: 'Messenger', cookieDomain: 'facebook.com', origin: 'https://www.facebook.com', path: '/messages/' }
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

module.exports = { services, workspaceName, startURL, navigation, allowed }
