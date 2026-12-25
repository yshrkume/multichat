'use strict'
// サービスごとの決まり。config の services に同じ項目を書くと、そちらを使う（探針用）。
//   origin  ログインしたあとの本体の場所。ここにいないあいだはログインの途中と見なす。通知や通話もここだけに許す
//   path    本体の画面のパス。通知の橋渡しは、同じ origin のログイン画面には入れない
//   inside  origin のほかに、アプリの中の窓で開く URL
//   login   ログアウトやログイン切れのときに、本体の画面から移ってよい場所
//   read    題名から未読を読む。分からない題名には null を返し、前の数を残す
const number = (m) => Number(m?.[1]?.replaceAll(',', '') ?? 0)
// 先頭の (3) や [3] が件数、* ! • は数のない未読の印。Slack の件数は後ろに付くことがある。
// Gmail のほかは、ログイン後の題名をまだ確かめていない。サービス名も数も印もない題名は、分からないとする。
const reader = (name) => (title) => {
  const count = number(/^[([]([\d,]+)\+?[)\]]/.exec(title) ?? /(\d+) ?(?:new items?|件)/i.exec(title))
  const mark = /^[*!•]/.test(title)
  return count || mark || name.test(title) ? { count, mark } : null
}
const readGmail = (title) => {
  const inbox = /^(?:Inbox|受信トレイ)(?: \(([\d,]+)\))? - /.exec(title) // メールを開くと件名に変わる
  return inbox && { count: number(inbox), mark: false }
}

const SERVICES = {
  slack: {
    origin: 'https://app.slack.com', path: '^/client', read: reader(/Slack/),
    inside: '^https://files\\.slack\\.com/', // ファイルは Slack の Cookie がないと開けない
    login: '^https://([a-z0-9-]+\\.)?slack\\.com/'
  },
  gmail: { origin: 'https://mail.google.com', read: readGmail, login: '^https://accounts\\.(google|youtube)\\.com/' },
  chatwork: { origin: 'https://www.chatwork.com', path: '^/$', read: reader(/Chatwork/i), login: '^https://auth\\.chatwork\\.com/' },
  discord: { origin: 'https://discord.com', path: '^/channels/', read: reader(/Discord/) },
  messenger: { origin: 'https://www.facebook.com', path: '^/messages', read: reader(/Messenger|Facebook/) }
}
module.exports = (s) => ({ origin: new URL(s.url).origin, path: '^/', read: reader(/^/), ...SERVICES[s.id], ...s })
