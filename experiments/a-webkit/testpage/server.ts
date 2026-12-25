// Minimal test pages for prototype A. The shared test services live in bench/;
// this one adds pages for capabilities that bench/ does not cover.
//
//   usage: bun experiments/a-webkit/testpage/server.ts <events.jsonl>
//
//   http://<name>.localhost:47180/       chat page (WebSocket, title, Notification)
//   http://<name>.localhost:47180/caps   capture, files, IME, windows, service worker
//   POST /send                           one message to every connected page
//   POST /start?ms=5000, POST /stop      repeat it
import { appendFileSync } from "node:fs";

const out = process.argv[2];
const t = () => performance.timeOrigin + performance.now();
const log = (row: object) => appendFileSync(out, JSON.stringify({ t: t(), ...row }) + "\n");
const sockets = new Set<any>();
let seq = 0;
let timer: Timer | undefined;

const send = () => {
  seq++;
  log({ event: "sent", seq, to: [...sockets].map((s) => s.data.service) });
  for (const s of sockets) s.send(JSON.stringify({ seq, t: t() }));
  return seq;
};
const page = (name: string, type: string) => new Response(Bun.file(`${import.meta.dir}/${name}`), { headers: { "content-type": type, "cache-control": "no-store" } });

Bun.serve({
  hostname: "127.0.0.1",
  port: 47180,
  fetch(req, server) {
    const url = new URL(req.url);
    const service = url.hostname.split(".")[0];
    switch (url.pathname) {
      case "/":
        log({ event: "request", service, userAgent: req.headers.get("user-agent") });
        return page("chat.html", "text/html; charset=utf-8");
      case "/caps": return page("caps.html", "text/html; charset=utf-8");
      case "/sw.js": return page("sw.js", "text/javascript");
      case "/ws": return server.upgrade(req, { data: { service } }) ? undefined : new Response("no", { status: 400 });
      case "/send": return Response.json({ seq: send() });
      case "/start":
        clearInterval(timer);
        timer = setInterval(send, Number(url.searchParams.get("ms") ?? 5000));
        return Response.json({ ok: true });
      case "/go": return Response.redirect(url.searchParams.get("to")!);
      case "/stop": clearInterval(timer); return Response.json({ seq });
      case "/file": return new Response("保存の確認\n", { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename*=UTF-8''%E3%83%86%E3%82%B9%E3%83%88.txt" } });
      default: return new Response("not found", { status: 404 });
    }
  },
  websocket: {
    open(ws) { sockets.add(ws); log({ event: "open", service: ws.data.service }); },
    close(ws) { sockets.delete(ws); log({ event: "close", service: ws.data.service }); },
    message(ws, data) { log({ service: ws.data.service, ...JSON.parse(String(data)) }); },
  },
});
