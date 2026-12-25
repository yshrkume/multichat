// Same origin in five profiles: storage must differ between services and survive a restart.
import { attach, launch, serve, sleep } from "./lib.mjs";
import { PORT } from "./lib.mjs";
const s = await serve("storage");
const services = [1, 2, 3, 4, 5].map((n) => ({ id: `s${n}`, name: `S${n}`, url: `http://s1.localhost:${PORT}/?as=s${n}` }));
const each = async (f) => { for (const { id } of services) { const p = await attach(`as=${id}`); try { await f(id, p); } finally { p.close(); } } };
const write = (id) => `(async () => {
  document.cookie = "persistent=${id}; max-age=86400"; document.cookie = "session=${id}";
  localStorage.setItem("who", "${id}");
  await new Promise((ok, no) => { const r = indexedDB.open("d", 1); r.onupgradeneeded = () => r.result.createObjectStore("o");
    r.onerror = no; r.onsuccess = () => { const t = r.result.transaction("o", "readwrite"); t.objectStore("o").put("${id}", "who"); t.oncomplete = ok; }; });
})()`;
const read = `(async () => ({ cookie: document.cookie, local: localStorage.getItem("who"),
  sw: (await navigator.serviceWorker.getRegistrations()).length,
  idb: await new Promise((ok) => { const r = indexedDB.open("d", 1); r.onupgradeneeded = () => r.result.createObjectStore("o");
    r.onsuccess = () => { const g = r.result.transaction("o").objectStore("o").get("who"); g.onsuccess = () => ok(g.result ?? null); }; }) }))()`;
for (const [round, kill] of [["fresh, then written", "SIGTERM"], ["after a normal quit", "SIGKILL"], ["after SIGKILL", "SIGTERM"]]) {
  const app = await launch("storage", { services }, { keep: round !== "fresh, then written" });
  try {
    await app.wait("loaded", null, 5);
    await sleep(500);
    console.log(`== ${round}`);
    await each(async (id, p) => {
      if (round.startsWith("fresh")) { console.log(id, "before", JSON.stringify(await p.eval(read))); await p.eval(write(id)); }
      console.log(id, JSON.stringify(await p.eval(read)));
    });
    console.log(app.procs().filter((p) => p.type === "renderer").length, "renderers", JSON.stringify(app.procs().map((p) => [p.type, p.sub])));
    if (kill === "SIGKILL") { await sleep(35000); process.kill(app.pid, "SIGKILL"); await sleep(1000); }
  } catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); }
  await sleep(1000);
}
s.stop();
