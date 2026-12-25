// Calls, screen share, files, popups and links. Fake devices, so no privacy prompt appears.
import fs from "node:fs";
import { attach, launch, serve, sleep } from "./lib.mjs";
// --screen captures the real screen. macOS asks for permission the first time.
const real = process.argv.includes("--screen");
const s = await serve("media");
const app = await launch("media", { policy: "active", style: process.env.STYLE,
  switches: [...(real ? [] : ["use-fake-device-for-media-stream"]), ...(process.env.SWITCHES?.split(" ") ?? [])] }, { direct: real });
const run = async (name, f) => { try { console.log(name, JSON.stringify(await f())); } catch (e) { console.log(name, "FAILED", e.message.split("\n")[0]); } };
try {
  await app.wait("loaded", null, 5);
  await sleep(1000);
  const p = await attach("s1.localhost");
  await run("codecs", () => p.eval(`(() => { const v = document.createElement("video"), t = {};
    for (const c of ['video/mp4; codecs="avc1.42E01E"', 'video/mp4; codecs="avc1.640028"', 'audio/mp4; codecs="mp4a.40.2"', "audio/mpeg", 'video/mp4; codecs="hvc1.1.6.L93.B0"', 'video/webm; codecs="vp9"', 'video/mp4; codecs="av01.0.04M.08"', 'audio/webm; codecs="opus"'])
      t[c] = [v.canPlayType(c) || "no", MediaSource.isTypeSupported(c)];
    const rtc = (k, d) => [...new Set((d === "send" ? RTCRtpSender : RTCRtpReceiver).getCapabilities(k).codecs.map((c) => c.mimeType))].join(" ");
    return { ...t, rtcVideoSend: rtc("video", "send"), rtcVideoRecv: rtc("video", "recv"), rtcAudio: rtc("audio", "send") }; })()`));
  if (!real) {
    await run("mic+camera", () => p.eval(`navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(async (m) => { const r = m.getTracks().map((t) => [t.kind, t.label, t.readyState]);
      const devices = (await navigator.mediaDevices.enumerateDevices()).map((d) => d.kind); m.getTracks().forEach((t) => t.stop()); return { r, devices }; })`, true));
    await run("webrtc loopback", () => p.eval(`(async () => { const m = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      const a = new RTCPeerConnection(), b = new RTCPeerConnection(); a.onicecandidate = (e) => b.addIceCandidate(e.candidate); b.onicecandidate = (e) => a.addIceCandidate(e.candidate);
      m.getTracks().forEach((t) => a.addTrack(t, m)); await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription);
      await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription); await new Promise((r) => setTimeout(r, 6000));
      const out = []; (await b.getStats()).forEach((x) => { if (x.type === "inbound-rtp") out.push([x.kind, x.framesDecoded ?? x.packetsReceived, x.decoderImplementation]); });
      const codecs = []; (await a.getStats()).forEach((x) => { if (x.type === "codec") codecs.push(x.mimeType); }); a.close(); b.close(); m.getTracks().forEach((t) => t.stop()); return { out, codecs, state: b.iceConnectionState }; })()`, true));
  }
  if (real) await run("screen share", () => p.eval(`Promise.race([navigator.mediaDevices.getDisplayMedia({ video: true }).then(async (m) => { const t = m.getVideoTracks()[0], v = document.createElement("video");
      v.srcObject = m; v.muted = true; await v.play(); await new Promise((r) => setTimeout(r, 1500)); const c = document.createElement("canvas"); c.width = 64; c.height = 36; const g = c.getContext("2d"); g.drawImage(v, 0, 0, 64, 36);
      const colors = new Set(g.getImageData(0, 0, 64, 36).data).size; const r = { settings: t.getSettings(), label: t.label, distinctValues: colors }; t.stop(); return r; }),
    new Promise((r) => setTimeout(() => r("still waiting after 8 s"), 8000))])`, true));
  console.log("windows during/after share\n" + app.windows(), app.shot(`media-share${real ? "-real" : ""}.png`));
  await run("download", async () => { await p.eval(`(() => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["日本語 body"])); a.download = "報告 1.txt"; a.click(); })()`, true);
    const [d] = await app.wait("downloaded", "s1", 1, 8000); return { name: d.path.split("/").at(-1), text: fs.readFileSync(d.path, "utf8") }; });
  await run("external link", async () => { await p.eval(`(() => { const a = document.createElement("a"); a.href = "https://example.com/x"; a.target = "_blank"; a.click(); })()`, true); return (await app.wait("external", "s1", 1, 5000))[0].url; });
  await run("popup keeps opener and profile", async () => {
    await p.eval(`document.cookie = "who=s1"; addEventListener("message", (e) => window.__msg = e.data); window.__pop = open("/?pop", "pop", "width=500,height=400"); 1`, true);
    await app.wait("popup-opened", "s1", 1, 8000); await sleep(1500);
    const q = await attach("?pop"); const r = await q.eval(`(opener.postMessage("hello from popup", "*"), { opener: !!opener, cookie: document.cookie, size: [innerWidth, innerHeight] })`); q.close();
    await sleep(300); const msg = await p.eval("window.__msg"); console.log(app.windows()); await p.eval("window.__pop.close()"); await app.wait("popup-closed", "s1", 1, 5000); return { ...r, msg }; });
  await run("main page alive after popup", () => p.eval("document.title"));
  console.log(app.events().filter((e) => !["loaded", "switch"].includes(e.event)).map((e) => JSON.stringify(e)).join("\n"));
} catch (e) { console.log("FAILED", e, app.events()); } finally { await app.quit(); s.stop(); }
