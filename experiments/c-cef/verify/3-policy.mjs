// What a background page is still allowed to do, per policy, hide method and window state.
//   node 3-policy.mjs [SECONDS_PER_STATE] [HIDE_METHOD]
import { spawn } from "node:child_process";
import { LAB, attach, launch, serve, sleep, ui } from "./lib.mjs";
const SECONDS = Number(process.argv[2] ?? 8);
const PROBE = `(() => { const p = window.__p = { t: [], raf: 0 }; setInterval(() => p.t.push(performance.now()), 100);
  (function f() { p.raf++; requestAnimationFrame(f); })(); })()`;
const READ = `(() => { const p = window.__p, gaps = p.t.slice(1).map((t, i) => t - p.t[i]);
  const r = { visibility: document.visibilityState, timers: p.t.length, maxGapMs: Math.round(Math.max(0, ...gaps)), raf: p.raf }; p.t = []; p.raf = 0; return r; })()`;
const s = await serve("policy");
const CASES = [["active", "hidden"], ["active", "stacked"], ["throttled", "hidden"], ["throttled", "stacked"], ["throttled", "detached"]];
for (const [policy, hide] of CASES.filter(([, h]) => !process.argv[3] || h === process.argv[3])) {
  const app = await launch("policy", { policy, hide });
  try {
    await app.wait("loaded", null, 5);
    const [front, back] = [await attach("s1.localhost"), await attach("s2.localhost")];
    await front.eval(PROBE); await back.eval(PROBE);
    const measure = async (state) => {
      await sleep(1500);
      await front.eval(READ); await back.eval(READ);
      const t = Date.now();
      await s.api("send?service=s2&count=1");
      await sleep(SECONDS * 1000);
      const got = s.log().find((e) => e.event === "received" && e.service === "s2" && e.t >= t);
      const [f, b] = [await front.eval(READ), await back.eval(READ)];
      const row = (r) => `${r.visibility.padEnd(7)} timer ${(r.timers / SECONDS).toFixed(1)}/s maxgap ${r.maxGapMs}ms raf ${(r.raf / SECONDS).toFixed(0)}/s`;
      console.log(`${policy}/${hide} ${state.padEnd(18)} | s1 ${row(f)} | s2 ${row(b)} ws ${got ? Math.round(got.t - t) + "ms" : "NOT RECEIVED"}`);
    };
    await measure("s1 on screen");
    const cover = spawn(`${LAB}/c/build/ui`, ["cover", SECONDS + 4]);
    await measure("window covered");
    await new Promise((r) => cover.on("exit", r));
    ui("minimize", app.pid, 1); await measure("minimized"); ui("minimize", app.pid, 0);
    ui("hide", app.pid, 1); await measure("app hidden"); ui("hide", app.pid, 0);
    front.close(); back.close();
  } catch (e) { console.log("FAILED", policy, hide, e); } finally { await app.quit(); }
  await sleep(1000);
}
// suspended: only the selected page exists; switching closes one and opens the other.
const app = await launch("policy", { policy: "suspended" });
try {
  await app.wait("loaded", "s1");
  const renderers = () => app.procs().filter((p) => p.type === "renderer").length;
  console.log("suspended: renderers with s1 selected", renderers());
  for (const n of [2, 3, 1]) {
    const t = Date.now(), had = app.events("loaded", `s${n}`).length;
    app.select(n);
    await app.wait("loaded", `s${n}`, had + 1);
    const e = app.events();
    const sw = e.filter((x) => x.event === "switch").at(-1), ld = e.filter((x) => x.event === "loaded").at(-1);
    await sleep(1500);
    console.log(`suspended: select s${n}: loaded ${Math.round(ld.t - sw.t)}ms after switch, renderers ${renderers()}`);
  }
} catch (e) { console.log("FAILED suspended", e, app.events()); } finally { await app.quit(); s.stop(); }
