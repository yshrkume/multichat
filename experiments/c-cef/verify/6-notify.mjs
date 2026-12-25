// Do page, ServiceWorker and Web Push notifications from background services reach macOS?
//   node 6-notify.mjs [--push]     --push registers a throwaway subscription with Google's push service.
import crypto from "node:crypto";
import http from "node:http";
import { attach, launch, serve, services, sleep, ui, until } from "./lib.mjs";

const s = await serve("notify");
for (const mode of ["page", "sw", "worker"]) {
  const app = await launch("notify", { policy: "throttled", services: services(`?notify=${mode}`) });
  try {
    await app.wait("loaded", null, 5);
    await sleep(2500);
    if (mode === "page") console.log("macOS permission", JSON.stringify(app.events("macos-permission")));
    for (const state of ["in window", "minimized"]) {
      if (state === "minimized") { ui("minimize", app.pid, 1); await sleep(1500); }
      const t = Date.now();
      await s.api("send?service=all&count=3&gap_ms=200");
      await sleep(4000);
      const sent = s.log().filter((e) => e.event === "sent" && e.t >= t - 5);
      const got = app.events().filter((e) => /^notification(-refused)?$/.test(e.event) && e.t >= t);
      const lat = got.map((g) => { const x = sent.find((e) => e.service === g.service && String(e.id) === g.tag); return x ? g.t - x.t : NaN; }).sort((a, b) => a - b);
      console.log(`${mode} / ${state}: accepted by macOS ${got.filter((g) => g.event === "notification").length}, refused ${got.filter((g) => g.event === "notification-refused").length}, of ${sent.length} sent`,
        `latency ms min ${lat[0]?.toFixed(1)} max ${lat.at(-1)?.toFixed(1)}`, "unread", JSON.stringify(Object.fromEntries(app.events("unread").map((e) => [e.service, e.count]))));
      if (got[0]) console.log("  e.g.", JSON.stringify(got[0]), "| in Notification Center", app.events("notification-center").at(-1)?.count);
    }
  } catch (e) { console.log("FAILED", mode, e, app.events()); } finally { await app.quit(); }
  await sleep(1000);
}
// A click on s4's notification while s1 is on screen: the page's onclick runs and s4 comes forward.
const app = await launch("notify", { policy: "throttled", clickNotifications: true });
try {
  await app.wait("loaded", null, 5); await sleep(1500);
  await s.api("send?service=s4&count=1"); await sleep(2500);
  console.log("click:", app.events().filter((e) => e.event !== "unread").slice(-3).map((e) => `${e.event} ${e.service}`).join(", "), "| page saw", s.log().filter((e) => e.event === "notification_clicked").map((e) => e.service).join(",") || "nothing");
  const p = await attach("s1.localhost");
  await p.eval(`new Notification("stays on screen", { tag: "sticky", requireInteraction: true }); 1`); await sleep(3000);
  console.log("requireInteraction:", app.events("notification").some((e) => e.tag === "sticky") ? "accepted by macOS" : "lost");
} catch (e) { console.log("FAILED click", e); } finally { await app.quit(); s.stop(); }

if (process.argv.includes("--push")) {
  const PUSH = 47131;
  const sw = `self.addEventListener("install", () => skipWaiting()); self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
    self.addEventListener("push", (e) => e.waitUntil(registration.showNotification("push arrived", { tag: "push-" + Date.now() })));`;
  const web = http.createServer((q, r) => {
    r.setHeader("content-type", q.url === "/sw.js" ? "text/javascript" : "text/html");
    r.end(q.url === "/sw.js" ? sw : "<title>push</title>push test");
  }).listen(PUSH, "127.0.0.1");
  const key = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = key.publicKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
  const push = async (endpoint) => {
    const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const head = `${b({ typ: "JWT", alg: "ES256" })}.${b({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: "mailto:test@example.com" })}`;
    const sig = crypto.sign("sha256", Buffer.from(head), { key: key.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
    const r = await fetch(endpoint, { method: "POST", headers: { TTL: "60", Urgency: "high", Authorization: `vapid t=${head}.${sig}, k=${pub}` } });
    return `${r.status} ${(await r.text()).slice(0, 120)}`;
  };
  const list = [{ id: "s1", name: "S1", url: `http://127.0.0.1:${PUSH}/` }, { id: "s2", name: "S2", url: `http://localhost:${PUSH}/` }];
  const app = await launch("push", { services: list, policy: "suspended" });
  try {
    await app.wait("loaded", "s1");
    await sleep(3000);
    const p = await attach(`127.0.0.1:${PUSH}`);
    const endpoint = await p.eval(`(async () => { await navigator.serviceWorker.register("/sw.js"); const r = await navigator.serviceWorker.ready;
      try { return await Promise.race([r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: "${pub}" }).then((x) => x.endpoint), new Promise((ok) => setTimeout(() => ok("ERROR no answer in 30 s"), 30000))]); } catch (e) { return "ERROR " + e; } })()`);
    p.close();
    console.log("push subscription:", endpoint.startsWith("ERROR") ? endpoint : new URL(endpoint).origin + "/...");
    if (!endpoint.startsWith("ERROR")) {
      for (const state of ["page open", "page closed by the suspended policy"]) {
        if (state !== "page open") { app.select(2); await app.wait("loaded", "s2"); await sleep(3000); }
        const t = Date.now(), n = app.events().filter((e) => e.event.startsWith("notification")).length;
        console.log(state, "| push service answered", await push(endpoint));
        await until("push", () => app.events().filter((e) => e.event.startsWith("notification")).length > n, 30000).catch(() => {});
        const e = app.events().filter((x) => x.event.startsWith("notification"))[n];
        console.log(state, "|", e ? `${e.event} after ${Math.round(e.t - t)}ms service=${e.service} ${e.error}` : "nothing within 30 s");
      }
    }
  } catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); web.close(); web.closeAllConnections(); }
}
