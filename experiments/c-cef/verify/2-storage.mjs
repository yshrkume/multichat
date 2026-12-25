// Same origin in five profiles: storage must differ between services and survive a restart.
import { attach, launch, serve, sleep, until } from "./lib.mjs";
import { PORT } from "./lib.mjs";
const s = await serve("storage");
const services = [1, 2, 3, 4, 5].map((n) => ({ id: `s${n}`, name: `S${n}`, url: `http://s1.localhost:${PORT}/?as=s${n}` }));
const each = async (f) => { for (const { id } of services) { const p = await attach(`as=${id}`); try { await f(id, p); } finally { p.close(); } } };
const write = (value) => `(async () => {
  document.cookie = "persistent=${value}; max-age=86400"; document.cookie = "session=${value}";
  localStorage.setItem("who", "${value}");
  await new Promise((ok, no) => { const r = indexedDB.open("d", 1); r.onupgradeneeded = () => r.result.createObjectStore("o");
    r.onerror = no; r.onsuccess = () => { const t = r.result.transaction("o", "readwrite"); t.objectStore("o").put("${value}", "who"); t.oncomplete = ok; }; });
})()`;
const read = `(async () => ({ cookie: document.cookie, local: localStorage.getItem("who"),
  idb: await new Promise((ok) => { const r = indexedDB.open("d", 1); r.onupgradeneeded = () => r.result.createObjectStore("o");
    r.onsuccess = () => { const g = r.result.transaction("o").objectStore("o").get("who"); g.onsuccess = () => ok(g.result ?? null); }; }) }))()`;
// Each round reads what the previous one left, writes new values, and leaves in another way.
let expected = null;
for (const [n, leave, wait] of [[1, "Cmd+Q", 500], [2, "Dock > Quit", 0], [3, "SIGTERM", 500], [4, "SIGKILL", 40000], [5, "Cmd+Q", 0], [6, "Dock > Quit", 0]]) {
  const app = await launch("storage", { services }, { keep: n > 1 });
  try {
    await app.wait("loaded", null, 5);
    await sleep(500);
    const bad = [];
    await each(async (id, p) => {
      const got = JSON.stringify(await p.eval(read)), v = expected && `${id}-${expected}`;
      const want = JSON.stringify(v ? { cookie: `persistent=${v}; session=${v}`, local: v, idb: v } : { cookie: "", local: null, idb: null });
      if (got !== want) bad.push(`${id} ${got}`);
      await p.eval(write(`${id}-round${n}`));
    });
    console.log(`round ${n}: ${bad.length ? "WRONG " + bad.join(" ; ") : expected ? `all five kept their own values from ${expected}` : "all five start empty"}`,
      `| ${app.procs().filter((p) => p.type === "renderer").length} renderers`);
    expected = `round${n}`;
    await sleep(wait);
    console.log(`  leaving by ${leave} ${wait} ms after the last write`);
    if (leave === "Cmd+Q") { app.key(12, "cmd"); await until("quit", () => !app.alive(), 10000); }
    if (leave === "SIGTERM") { process.kill(app.pid, "SIGTERM"); await until("quit", () => !app.alive(), 10000); }
    if (leave === "SIGKILL") { process.kill(app.pid, "SIGKILL"); await sleep(1500); }
  } catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); }
  await sleep(1000);
}
s.stop();
