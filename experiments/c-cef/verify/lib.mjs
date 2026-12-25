// Runs the prototype against the mock services and watches it from outside.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const LAB = process.env.MULTICHAT_LAB ?? path.join(os.homedir(), "multichat-lab");
const HERE = import.meta.dirname;
export const RAW = path.resolve(HERE, "../../../evidence/raw/proto-c");
export const APP = process.env.APP ?? `${LAB}/c/build/MultichatC.app`;
export const PORT = 47130;
export const CDP = 47139;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sh = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" });
fs.mkdirSync(RAW, { recursive: true });
// The exit handlers below stop the app and the service, and Node skips them when a signal ends it.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1));
const answers = (port) => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);
const mustBeFree = async (port) => { if (await answers(port)) throw new Error(`port ${port} is taken by an earlier run`); };

const UI = `${LAB}/c/build/ui`;
if (!fs.existsSync(UI) || fs.statSync(UI).mtimeMs < fs.statSync(`${HERE}/ui.swift`).mtimeMs)
  sh("xcrun", "swiftc", "-o", UI, `${HERE}/ui.swift`);
export const ui = (...args) => sh(UI, ...args.map(String)).trim();

export async function until(what, test, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}
const jsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(JSON.parse) : []);

export async function serve(name, ...args) {
  const log = `${LAB}/c/run/${name}/serve.jsonl`;
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.rmSync(log, { force: true });
  await mustBeFree(PORT);
  const child = spawn(`${LAB}/c/benchsrc/bench/serve`, ["--port", PORT, "--log", log, ...args], { stdio: "inherit" });
  process.on("exit", () => child.kill());
  await until("test service", () => fetch(`http://127.0.0.1:${PORT}/api/state`).then((r) => r.ok, () => false));
  return {
    api: (p) => fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: "POST" }).then((r) => r.json()),
    log: () => jsonl(log),
    stop: () => child.kill(),
  };
}

export const services = (query = "") =>
  [1, 2, 3, 4, 5].map((n) => ({ id: `s${n}`, name: `S${n}`, url: `http://s${n}.localhost:${PORT}/${query}` }));

export async function launch(name, config, { keep = false, direct = false, path: app = APP } = {}) {
  const dir = `${LAB}/c/run/${name}`;
  await mustBeFree(CDP);
  if (!keep) fs.rmSync(`${dir}/data`, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const log = `${dir}/events.jsonl`;
  fs.rmSync(log, { force: true });
  const file = `${dir}/config.json`;
  fs.writeFileSync(file, JSON.stringify({ dataDir: `${dir}/data`, log, policy: "active", services: services(), debugPort: CDP, ...config }, null, 1));
  // `direct` keeps this shell as the responsible process, so the app borrows its privacy grants.
  if (direct) spawn(`${app}/Contents/MacOS/MultichatC`, ["--config", file], { stdio: "ignore", detached: true }).unref();
  else sh("open", "-n", "--stderr", `${dir}/stderr.log`, app, "--args", "--config", file);
  const events = (event, service) => jsonl(log).filter((e) => (!event || e.event === event) && (!service || e.service === service));
  const { pid } = await until("launch", () => events("launched")[0]);
  let done = false;
  process.on("exit", () => { try { if (!done) process.kill(pid, "SIGKILL"); } catch {} });
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  return {
    pid, dir, events, alive,
    wait: (event, service, count = 1, ms) => until(`${event} ${service ?? ""}`, () => events(event, service).length >= count && events(event, service), ms),
    key: (code, ...mods) => ui("key", pid, code, ...mods),
    select: (n) => ui("key", pid, [18, 19, 20, 21, 23][n - 1], "cmd"),
    windows: () => ui("windows", pid),
    shot(file) {
      const id = this.windows().split("\n").filter((l) => l.includes(" true layer=0 "))[0]?.split(" ")[0];
      if (!id) return null;
      sh("screencapture", "-x", "-o", "-l", id, `${RAW}/${file}`);
      return `${RAW}/${file}`;
    },
    procs: () => sh("ps", "-axo", "pid=,ppid=,command=").split("\n").map((l) => l.trim().match(/^(\d+) +(\d+) +(.*)$/)).filter(Boolean)
      .filter((m) => m[1] == pid || m[2] == pid)
      .map((m) => ({ pid: +m[1], type: m[3].match(/--type=(\S+)/)?.[1] ?? "browser", sub: m[3].match(/--utility-sub-type=(\S+)/)?.[1], id: m[3].match(/--renderer-client-id=(\d+)/)?.[1] })),
    async quit() {
      if (alive()) ui("quit", pid);
      await until("quit", () => !alive(), 10000).catch(() => { console.log("DID NOT QUIT in 10 s, killed"); process.kill(pid, "SIGKILL"); });
      if (!events("quit").length) console.log("NO CLEAN EXIT");
      done = true;
    },
  };
}

export const targets = () => fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json());
export async function attach(match, type = "page") {
  const t = await until(`target ${match}`, async () => (await targets().catch(() => [])).find((t) => t.type === type && t.url.includes(match)));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0;
  const waiting = new Map();
  const listeners = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { waiting.get(d.id)?.(d); waiting.delete(d.id); } else listeners.forEach((f) => f(d));
  };
  const send = (method, params = {}) => new Promise((ok, no) => {
    waiting.set(++id, (d) => (d.error ? no(new Error(`${method}: ${d.error.message}`)) : ok(d.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  return {
    send, target: t, on: (f) => listeners.push(f), close: () => ws.close(),
    async eval(expression, userGesture = false) {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
  };
}
