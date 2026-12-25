// One data folder through an engine update and back. Do cookies and localStorage, that is the logins, survive?
//   node 9-upgrade.mjs [--keychain]    uses the real keychain, with an item name of our own.
//   Afterwards: security delete-generic-password -s "Multichat Proto C Test Safe Storage"
import { APP, LAB, attach, launch, serve, services, sleep, ui, until } from "./lib.mjs";
const keychain = process.argv.includes("--keychain") ? "Multichat Proto C Test Safe Storage" : undefined;
const NEXT = `${LAB}/c/try/160.0.8195.19/MultichatC.app`;
const s = await serve("upgrade");
const asked = () => ui("owned", "SecurityAgent");
for (const [i, path] of [APP, APP, NEXT, NEXT, APP].entries()) {
  const app = await launch("upgrade", { services: services(), keychain }, { keep: i > 0, path });
  try {
    await until("load or keychain prompt", () => app.events("loaded").length === 5 || asked()); await sleep(1500);
    if (asked()) { console.log("macOS ASKED", asked()); process.kill(app.pid, "SIGKILL"); break; }
    const p = await attach("s4.localhost");
    const got = await p.eval(`({ version: navigator.userAgentData.brands.find((b) => b.brand === "Chromium").version, cookie: document.cookie, local: localStorage.getItem("who") })`);
    await p.eval(`document.cookie = "who=launch${i + 1}; max-age=86400"; localStorage.setItem("who", "launch${i + 1}")`);
    p.close();
    await s.api("send?service=all&count=1"); await sleep(1500);
    console.log(`launch ${i + 1}`, JSON.stringify(got), "notifications", app.events("notification").length);
  } catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); }
  await sleep(1000);
}
s.stop();
