// Can a page start an app or open a file through a link? A small app of our own takes a scheme and records every start.
import fs from "node:fs";
import { LAB, attach, launch, serve, sh, sleep } from "./lib.mjs";
const DIR = `${LAB}/c/probe`, PROBE = `${DIR}/Probe.app`, STARTED = `${DIR}/started`, SCHEME = "multichat-c-probe";
const REGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(`${PROBE}/Contents/MacOS`, { recursive: true });
fs.writeFileSync(`${PROBE}/Contents/MacOS/Probe`, `#!/bin/sh\necho started >>"${STARTED}"\n`, { mode: 0o755 });
fs.writeFileSync(`${PROBE}/Contents/Info.plist`, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Probe</string><key>CFBundleIdentifier</key><string>dev.yshrkume.multichat.proto-c.probe</string>
<key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>probe</string><key>CFBundleURLSchemes</key><array><string>${SCHEME}</string></array></dict></array>
</dict></plist>`);
sh(REGISTER, "-f", PROBE);
process.on("exit", () => { sh(REGISTER, "-u", PROBE); fs.rmSync(DIR, { recursive: true, force: true }); });
const starts = async () => { await sleep(1500); const n = fs.existsSync(STARTED) ? fs.readFileSync(STARTED, "utf8").split("\n").length - 1 : 0; fs.rmSync(STARTED, { force: true }); return n; };
const LINKS = [`${SCHEME}://x`, `file://${PROBE}`];
for (const link of LINKS) { try { sh("open", link); } catch {} console.log("control: open", link.split(":")[0], "starts it", await starts(), "time(s)"); }

const s = await serve("links");
const app = await launch("links", { policy: "throttled", openExternal: true });
try {
  await app.wait("loaded", null, 5);
  await sleep(800);
  const WAYS = {
    "window.open": (u) => `window.open("${u}"); 1`,
    "window.open with a size": (u) => `window.open("${u}", "w" + Math.random(), "width=300,height=200"); 1`,
    "target=_blank": (u) => `(() => { const a = document.createElement("a"); a.href = "${u}"; a.target = "_blank"; a.click(); })()`,
    "iframe": (u) => `(() => { const f = document.createElement("iframe"); f.src = "${u}"; document.body.append(f); })()`,
    "same window": (u) => `location.href = "${u}"; 1`,
  };
  for (const [i, link] of LINKS.entries()) for (const [way, code] of Object.entries(WAYS)) {
    if (way === "window.open") { app.select(i + 1); await sleep(500); }  // "same window" leaves an error page behind.
    const p = await attach(`s${i + 1}.localhost`), had = app.events("external").length;
    await p.eval(code(link), true);
    const n = await starts();
    p.close();
    const logged = app.events("external").slice(had).map((e) => `opened=${e.opened}`).join(",") || "no event";
    console.log(`${n ? "STARTED" : "nothing started"} | ${link.split(":")[0]} | ${way} | ${logged}`);
  }
} catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); s.stop(); process.exit(); }
