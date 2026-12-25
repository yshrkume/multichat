// Kill helper processes from outside and watch who notices and how fast it comes back.
import { attach, launch, serve, services, sleep } from "./lib.mjs";
const s = await serve("crash");
const app = await launch("crash", { policy: "active" });
const marks = async () => Object.fromEntries(await Promise.all(services().map(async ({ id }) => {
  const p = await attach(`${id}.localhost`); const r = await p.eval(`(window.__mark ??= Math.random().toString(36).slice(2, 7))`); p.close(); return [id, r]; })));
try {
  await app.wait("loaded", null, 5);
  await sleep(1000);
  for (const [what, pick] of [["renderer", (l) => l.filter((p) => p.type === "renderer")[1]], ["gpu-process", (l) => l.find((p) => p.type === "gpu-process")],
    ["network", (l) => l.find((p) => p.sub?.startsWith("network"))], ["storage", (l) => l.find((p) => p.sub?.startsWith("storage"))]]) {
    const before = await marks();
    const victim = pick(app.procs());
    if (!victim) { console.log(`== ${what}: no such process`); continue; }
    const seen = app.events().length, t = Date.now();
    process.kill(victim.pid, "SIGKILL");
    await sleep(6000);
    const after = await marks();
    const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
    console.log(`== killed ${what} ${victim.pid}: browser alive ${app.alive()}, services whose page was replaced: ${JSON.stringify(changed)}`);
    for (const e of app.events().slice(seen)) console.log("  ", `+${Math.round(e.t - t)}ms`, JSON.stringify(e));
    const send = await s.api("send?service=all&count=1");
    await sleep(1500);
    console.log("   message after recovery received by", s.log().filter((e) => e.event === "received" && e.t >= t + 6000).map((e) => e.service).join(","), JSON.stringify(send.clients ?? send));
    console.log("  ", app.shot(`crash-after-${what}.png`));
  }
} catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); s.stop(); }
