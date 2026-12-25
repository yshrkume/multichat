// Chrome style for comparison: one window per service, Chrome's own prompts and share picker.
import { attach, launch, serve, sleep } from "./lib.mjs";
const s = await serve("style");
const app = await launch("style", { policy: "throttled", style: "chrome" }, { direct: true });
try {
  await app.wait("loaded", null, 5); await sleep(2500);
  const on = () => app.windows().split("\n").filter((l) => l.includes(" true "));
  console.log("windows on screen\n " + on().join("\n "), "\n", app.shot("chrome-style-s1.png"));
  app.select(3); await sleep(1500);
  console.log("after Cmd+3\n " + on().join("\n "), "\n", app.shot("chrome-style-s3.png"));
  await s.api("send?service=s2&count=1"); await sleep(1500);
  console.log("notification for s2", app.events("notification", "s2").length, "events", app.events().map((e) => e.event).join(" "));
  const p = await attach("s3.localhost");
  p.eval(`navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 1, (e) => String(e))`, true).then((r) => console.log("share ended:", r), () => {});
  await sleep(3000);
  console.log("while sharing is asked\n " + on().join("\n "), "\n", app.shot("chrome-style-share.png"));
} catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); s.stop(); process.exit(0); }
