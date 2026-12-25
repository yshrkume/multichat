import { launch, serve, attach, services, sleep, targets, ui } from "./lib.mjs";
const s = await serve("smoke");
const app = await launch("smoke", { policy: "active" });
try {
  await app.wait("loaded", null, 5);
  await sleep(1500);
  console.log(app.procs());
  console.log("sandboxed (1 = yes)\n" + ui("sandboxed", ...app.procs().map((p) => p.pid)));
  console.log(app.windows());
  console.log(app.shot("smoke-s1.png"));
  console.log((await targets()).map((t) => [t.type, t.url]));
  for (const { id } of services()) {
    const p = await attach(`${id}.localhost`);
    console.log(id, await p.eval(`({v: document.visibilityState, perm: window.Notification?.permission, ua: navigator.userAgent, w: innerWidth, h: innerHeight, focus: document.hasFocus()})`));
    p.close();
  }
  await s.api("send?service=all&count=2");
  await sleep(2500);
  app.select(3);
  await sleep(800);
  console.log(app.shot("smoke-s3.png"));
  console.log(app.events());
  console.log(s.log().filter((e) => !["sent"].includes(e.event)).map((e) => JSON.stringify(e)).join("\n"));
} catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); s.stop(); }
