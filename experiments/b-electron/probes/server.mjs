// 探針用の最小サーバー。使い方: node server.mjs <port> <log.jsonl>
//   GET  /            テストページ（*.localhost ならどの名前でも同じ）
//   GET  /send?service=s1&n=5&gap=1000   WebSocket で番号つきの文を送る
//   GET  /redirect?to=<URL>   転送する
//   POST /report      ページと Service Worker の時刻を記録する
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const [port, logPath] = process.argv.slice(2)
const log = (o) => appendFileSync(logPath, JSON.stringify({ t: Date.now(), ...o }) + '\n')
const sockets = new Map() // service -> Set<socket>
let seq = 0
const file = (name) => readFileSync(path.join(import.meta.dirname, name))
const frame = (text) => {
  const body = Buffer.from(text)
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  return Buffer.concat([head, body])
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const service = url.hostname.split('.')[0]
  if (url.pathname === '/report') {
    let body = ''
    for await (const chunk of req) body += chunk
    log({ service, ...JSON.parse(body) })
    return res.end()
  }
  if (url.pathname === '/send') {
    const to = url.searchParams.get('service')
    const n = Number(url.searchParams.get('n') ?? 1)
    const sent = []
    for (let i = 0; i < n; i++) {
      if (i) await sleep(Number(url.searchParams.get('gap') ?? 0))
      const id = ++seq
      const t = Date.now()
      for (const s of sockets.get(to) ?? []) s.write(frame(JSON.stringify({ id, t, via: url.searchParams.get('via') ?? 'page' })))
      log({ event: 'sent', to, id, clients: sockets.get(to)?.size ?? 0 })
      sent.push({ id, t })
    }
    return res.end(JSON.stringify(sent))
  }
  if (url.pathname === '/redirect') return res.writeHead(302, { location: url.searchParams.get('to') }).end()
  if (url.pathname === '/headers') return res.end(JSON.stringify(req.headers))
  if (url.pathname === '/download') {
    res.setHeader('content-disposition', 'attachment; filename="proto-b-download.txt"')
    return res.end('proto-b download\n')
  }
  if (url.pathname === '/sw.js') { res.setHeader('content-type', 'text/javascript'); return res.end(file('sw.js')) }
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end(file('page.html'))
}).on('upgrade', (req, socket) => {
  const service = req.headers.host.split('.')[0]
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  if (!sockets.has(service)) sockets.set(service, new Set())
  sockets.get(service).add(socket)
  log({ event: 'ws-open', service })
  const drop = () => { if (sockets.get(service).delete(socket)) log({ event: 'ws-close', service }) }
  socket.on('close', drop).on('end', () => socket.end()).on('error', drop).resume()
}).listen(Number(port), '127.0.0.1', () => log({ event: 'listening', port }))
