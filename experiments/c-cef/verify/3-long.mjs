// Chromium slows hidden pages further after 5 minutes. Watch one background page for 7 minutes.
import { attach, launch, serve, sleep } from "./lib.mjs";
const policy = process.argv[2] ?? "throttled";
const s = await serve("long");
const app = await launch("long", { policy });
try {
  await app.wait("loaded", null, 5);
  const p = await attach("s2.localhost");
  await p.eval(`(() => { const t = window.__t = []; setInterval(() => t.push(Date.now()), 250); })()`);
  for (let minute = 1; minute <= 7; minute++) {
    await sleep(50000);
    await p.eval("__t.length = 0"); const t = Date.now();
    await s.api("send?service=s2&count=1");
    await sleep(9500);
    const n = await p.eval("__t.length");
    const got = s.log().find((e) => e.event === "received" && e.service === "s2" && e.t >= t);
    const told = app.events("notification", "s2").find((e) => e.t >= t);
    console.log(`${policy} minute ${minute}: 250ms timer ran ${n} times in 9.5 s, message ${got ? Math.round(got.t - t) + "ms" : "LOST"}, notification ${told ? Math.round(told.t - t) + "ms" : "LOST"}`);
  }
} catch (e) { console.log("FAILED", e); } finally { await app.quit(); s.stop(); }
