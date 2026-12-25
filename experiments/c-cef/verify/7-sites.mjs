// The five real services, logged out, with the UA untouched. Nothing is typed or clicked.
import { attach, launch, sleep } from "./lib.mjs";
const services = [["slack", "https://slack.com/signin"], ["gmail", "https://accounts.google.com/"], ["chatwork", "https://www.chatwork.com/"],
  ["discord", "https://discord.com/login"], ["messenger", "https://www.facebook.com/messages"]].map(([id, url]) => ({ id, name: id, url }));
const app = await launch("sites", { services, policy: "active" });
try {
  await app.wait("loaded", null, 5, 60000);
  await sleep(6000);
  for (const [i, { id, url }] of services.entries()) {
    app.select(i + 1);
    await sleep(2500);
    const host = new URL(url).hostname.split(".").slice(-2).join(".");
    const p = await attach(host);
    const page = await p.eval(`({ url: location.origin + location.pathname, title: document.title, ua: navigator.userAgent,
      brands: navigator.userAgentData?.brands.map((b) => b.brand + " " + b.version).join(", "),
      warn: (document.body.innerText.match(/[^\\n]*(unsupported|not supported|no longer support|update your browser|supported browser|may not be secure|お使いのブラウザ|サポート(されて|対象)|対応して(い|お)|安全でない)[^\\n]*/gi) ?? []).slice(0, 5),
      inputs: [...document.querySelectorAll("input")].filter((e) => e.offsetParent).map((e) => e.type + ":" + (e.name || e.id)).slice(0, 6),
      text: document.body.innerText.replace(/\\s+/g, " ").slice(0, 220) })`);
    p.close();
    console.log(id, JSON.stringify(page, null, 1));
    console.log(app.shot(`site-${id}.png`));
  }
  console.log(JSON.stringify(app.events().filter((e) => !["switch", "unread"].includes(e.event)).map(({ t, ...e }) => e), null, 1));
} catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); }
