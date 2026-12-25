// Real key events through the real Japanese input method, and the real open panel.
import fs from "node:fs";
import { LAB, attach, launch, serve, sleep, ui, until } from "./lib.mjs";
const s = await serve("input");
const app = await launch("input", { policy: "active" });
const source = ui("source");
const KEY = { n: 45, i: 34, h: 4, o: 31, g: 5, space: 49, enter: 36 };
try {
  await app.wait("loaded", null, 5);
  await sleep(1000);
  ui("activate", app.pid); await sleep(800);
  console.log("front", ui("front"), "| original input source", source);
  const p = await attach("s1.localhost");
  await p.eval(`(() => { document.body.innerHTML = '<textarea id=t style="position:fixed;left:40px;top:60px;width:600px;height:120px;font-size:20px"></textarea><input type=file id=f style="position:fixed;left:40px;top:220px">';
    const t = document.getElementById("t"), log = window.__log = []; window.__sent = [];
    for (const n of ["compositionstart", "compositionupdate", "compositionend"]) t.addEventListener(n, (e) => log.push([n.slice(11), e.data]));
    t.addEventListener("keydown", (e) => { log.push(["key", e.key, e.keyCode, e.isComposing]); if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); __sent.push(t.value); t.value = ""; } });
    t.focus(); })()`);
  await sleep(300);
  console.log("switch source", ui("source", "com.google.inputmethod.Japanese.base").replace("\n", " -> ")); await sleep(700);
  const type = async (...keys) => { for (const k of keys) { app.key(KEY[k]); await sleep(130); } };
  await type("n", "i", "h", "o", "n", "g", "o"); await sleep(400);
  console.log("while composing", JSON.stringify(await p.eval(`({ value: t.value, focus: document.hasFocus() })`)), app.shot("ime-composing.png"));
  await type("space", "space"); await sleep(600);
  console.log("candidate window", ui("owned", "Google") || "none", "| app window", app.windows().split("\n").filter((l) => l.includes(" true ")).join(" ; "), app.shot("ime-converting.png"));
  await type("enter"); await sleep(400);
  console.log("after the Enter that confirms", JSON.stringify(await p.eval(`({ value: t.value, sent: __sent })`)));
  await type("enter"); await sleep(400);
  console.log("after the Enter that sends", JSON.stringify(await p.eval(`({ value: t.value, sent: __sent })`)));
  console.log("events", JSON.stringify(await p.eval("__log")));
  // Switching services in the middle of a conversion must not lose the page or the app.
  await type("n", "i"); app.select(2); await sleep(600); app.select(1); await sleep(600);
  console.log("after switching away and back", JSON.stringify(await p.eval(`({ value: t.value, focus: document.hasFocus() })`)));
  ui("source", source);

  const file = `${LAB}/c/run/input/添付 1.txt`;
  fs.writeFileSync(file, "attachment");
  await p.eval(`f.onchange = () => window.__file = [f.files[0].name, f.files[0].size]; f.click()`, true);
  await sleep(1500);
  console.log("windows with the panel\n" + app.windows(), "\n", ui("owned", "Open and Save"));
  app.key(KEY.g, "cmdshift"); await sleep(900);
  ui("type", app.pid, file); await sleep(500);
  app.key(KEY.enter); await sleep(900); app.key(KEY.enter); await sleep(1200);
  console.log("file chosen", JSON.stringify(await p.eval("window.__file ?? null")));
  console.log(app.events().filter((e) => !["loaded", "unread", "switch"].includes(e.event)).map((e) => JSON.stringify(e)).join("\n"));
} catch (e) { console.log("FAILED", e, app.events()); } finally { ui("source", source); console.log("input source restored:", ui("source")); await app.quit(); s.stop(); }
