#!/usr/bin/env python3
"""Probes that drive Chrome directly, without ProtoD.

  usage: scripts/machine-lock measure -- experiments/d-chrome/probe/web.py <probe> [arguments]
"""
import base64
import hashlib
import json
import os
import struct
import subprocess
import sys
import time
import zlib

from lib import (BUNDLE, CFT, CHROME, KEEP_AWAKE, LAB, PORT, ROOT, TESTING, Bench, Chrome, Raw, family, fresh, kind, processes, tool, url)



def png(size, rgb):
    chunk = lambda name, data: struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress((b"\0" + bytes(rgb) * size) * size)) + chunk(b"IEND", b""))


ICON = base64.b64encode(png(192, (230, 25, 75))).decode()
FRAME = {"left": 300, "top": 120, "width": 1000, "height": 700}


def app_window(name, address, flags=(), exe=TESTING, pipe=True, **bounds):
    """One Chrome with one app window. Returns (chrome, target, session)."""
    chrome = Chrome(fresh(name), [*flags, f"--app={address}"], exe=exe, pipe=pipe)
    if not pipe:
        return chrome, None, None
    target = chrome.page(address.split("//")[-1].split("/")[0])
    session = chrome.attach(target)
    chrome.bounds(target, **(bounds or FRAME))
    return chrome, target, session


# --- 3. occlusion -----------------------------------------------------------------------------

COUNT = """new Promise(done=>{let t=0,f=0;const i=setInterval(()=>t++,100);const r=()=>{f++;requestAnimationFrame(r)};
requestAnimationFrame(r);const s=performance.now();const c=new MessageChannel();
const w=new Worker(URL.createObjectURL(new Blob(['setTimeout(()=>postMessage(0),SECONDS*1000)'])));
w.onmessage=()=>{clearInterval(i);done({visibility:document.visibilityState,seconds:Math.round((performance.now()-s)/100)/10,timer_ticks:t,frames:f})}})"""


def occlusion(length="short"):
    """How a page's timers, frames and socket behave in each way of being out of sight."""
    raw = Raw(f"occlusion-{length}")
    bench = Bench(raw)
    try:
        for label, flags in (("default", []), ("flags", KEEP_AWAKE)):
            if length == "long" and label == "flags":
                continue
            page, target, session = app_window(f"occ-{label}", url("s1"), flags)
            cover = None
            try:
                bench.wait_clients(1)

                def sample(state, seconds=10):
                    mark = time.time() * 1000
                    result = page.eval(session, COUNT.replace("SECONDS", str(seconds)), timeout=seconds + 30)
                    sent = bench.post("/api/send", service="s1")["sent"][0]
                    time.sleep(2)
                    got = [e for e in bench.events("received", since=mark) if e["id"] == sent["id"]]
                    raw.note("sample", flags=label, state=state, message_ms=round(got[0]["page_t"] - sent["t"]) if got else None, **result)

                time.sleep(2)
                if length == "short":
                    sample("in front")
                cover, _, _ = app_window(f"cover-{label}", url("s2"), [], left=280, top=100, width=1060, height=760)
                tool("axfront", cover.pid)
                time.sleep(3)
                raw.note("stack", front_to_back=[{page.pid: "page", cover.pid: "cover"}[w["pid"]] for w in tool("windows", page.pid, cover.pid)])
                if length == "long":
                    # Chrome slows hidden pages further after five minutes.
                    for minute in range(7):
                        sample(f"covered, minute {minute}", 20)
                        time.sleep(38)
                    continue
                sample("fully covered by another Chrome")
                plain = subprocess.Popen([ROOT + "/build/dtool", "cover", "280", "100", "1060", "760", "16"])
                time.sleep(2)
                sample("fully covered by a plain opaque window")
                plain.wait()
                tool("hide", page.pid)
                time.sleep(2)
                sample("app hidden with Cmd+H's API")
                tool("unhide", page.pid)
                time.sleep(1)
                page.bounds(target, windowState="minimized")
                time.sleep(2)
                sample("minimized")
            finally:
                page.stop()
                if cover:
                    cover.stop()
    finally:
        bench.stop()


# --- 6. the real sites, logged out ------------------------------------------------------------

SITES = {"slack": "https://slack.com/signin", "google": "https://accounts.google.com/", "chatwork": "https://www.chatwork.com/login.php",
         "discord": "https://discord.com/login", "facebook": "https://www.facebook.com/messages"}


def sites(brand="installed"):
    """Look at each login page without typing. The installed Chrome, in throwaway data folders."""
    raw = Raw(f"sites-{brand}")
    exe = CHROME if brand == "installed" else TESTING
    for name, address in SITES.items():
        chrome = Chrome(fresh(f"site-{name}"), [f"--app={address}"], exe=exe)
        try:
            time.sleep(10)
            page = chrome.pages()[0]
            session = chrome.attach(page["targetId"])
            chrome.bounds(page["targetId"], left=300, top=100, width=1280, height=832)
            time.sleep(2)
            seen = chrome.eval(session, """({url:location.href,title:document.title,webdriver:navigator.webdriver,
                fields:[...document.querySelectorAll('input:not([type=hidden])')].filter(e=>e.offsetParent).map(e=>e.type+':'+(e.name||e.id)),
                buttons:[...document.querySelectorAll('button,[role=button]')].filter(e=>e.offsetParent).map(e=>e.innerText.trim()).filter(Boolean).slice(0,12),
                text:document.body.innerText.replace(/\\s+/g,' ').slice(0,300)})""")
            raw.note(name, windows=len(chrome.pages()), frame=chrome.eval(session, "outerHeight-innerHeight"), **seen)
            chrome.shot(session, f"{raw.dir}/{name}.png")
        finally:
            chrome.stop()
        # Without DevTools: does the page look the same, and what can be read from outside?
        plain = Chrome(fresh(f"plain-{name}"), [f"--app={address}"], exe=exe, pipe=False)
        try:
            time.sleep(9)
            windows = [w for w in tool("windows", plain.pid) if w["on"] and w["b"][3] > 300]
            raw.note(name + "-no-devtools", ax=[w["title"] for w in tool("axwindows", plain.pid)], cg=[w["name"] for w in windows])
            if windows:
                raw.screen(name + "-no-devtools", windows[0]["id"])
        finally:
            plain.stop()


def automation(name="discord", rounds="3"):
    """Does being driven over DevTools change what a real login page shows? Judged from the screen only.
    Chrome reports navigator.webdriver=true for the pipe, and not for a fixed port."""
    raw = Raw(f"automation-{name}")
    port = PORT + 1
    ways = {"no DevTools": [], "pipe": None, "fixed port": [f"--remote-debugging-port={port}"]}
    for number in range(int(rounds)):
        for way, flags in ways.items():
            chrome = Chrome(fresh(f"auto-{name}-{number}"), [*(flags or []), "--window-position=300,100", "--window-size=1280,832", f"--app={SITES[name]}"],
                            exe=CHROME, pipe=flags is None)
            try:
                time.sleep(15)
                windows = [w for w in tool("windows", chrome.pid) if w["b"][3] > 300]
                path = raw.screen(f"{number}-{way.replace(' ', '-')}", windows[0]["id"])
                raw.note("round", number=number, way=way, png_kb=round(os.path.getsize(path) / 1024), title=windows[0]["name"])
            finally:
                chrome.stop()


# --- 5. devices, files, input, windows --------------------------------------------------------

def media():
    raw = Raw("media")
    bench = Bench(raw)
    attempt = "navigator.mediaDevices.%s.then(s=>s.getTracks().map(t=>[t.kind,t.label,t.readyState,t.getSettings().width||0]),e=>e.name+': '+e.message)"
    try:
        for label, flags in (("real devices", ["--use-fake-ui-for-media-stream"]),
                             ("fake devices", ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])):
            chrome, target, session = app_window("media", url("s1"), flags)
            try:
                time.sleep(3)
                raw.note("gum", with_=label, devices=chrome.eval(session, "navigator.mediaDevices.enumerateDevices().then(d=>d.map(x=>x.kind+':'+x.label))"),
                         audio_video=chrome.eval(session, attempt % "getUserMedia({audio:true,video:true})", gesture=True),
                         audio=chrome.eval(session, attempt % "getUserMedia({audio:true})", gesture=True))
                raw.note("display", with_=label, result=chrome.eval(session, attempt % "getDisplayMedia({video:true})", gesture=True, timeout=20))
            finally:
                chrome.stop()
        # What the person sees: Chrome's own prompt and picker inside an app window.
        chrome, target, session = app_window("prompts", url("s1"))
        try:
            time.sleep(3)
            for name, call in (("notification-prompt", None), ("mic-prompt", "getUserMedia({audio:true})"), ("share-picker", "getDisplayMedia({video:true})")):
                if call:
                    chrome.eval(session, f"navigator.mediaDevices.{call}.then(s=>window.r='ok',e=>window.r=String(e));1", gesture=True)
                time.sleep(2)
                raw.note(name, windows=[w["b"] for w in tool("windows", chrome.pid) if w["on"]])
                top = [w for w in tool("windows", chrome.pid) if w["on"]]
                raw.screen(name, None if len(top) > 1 else top[0]["id"])
                tool("key", 53, to=chrome.pid)
                time.sleep(1)
                raw.note(name + "-after-escape", result=chrome.eval(session, "String(window.r)"))
        finally:
            chrome.stop()
    finally:
        bench.stop()


def share():
    """A real capture of the screen, chosen by a switch instead of by hand. The frames stay inside the page."""
    raw = Raw("share")
    bench = Bench(raw)
    grab = """navigator.mediaDevices.getDisplayMedia({video:true}).then(async s=>{const t=s.getVideoTracks()[0],v=document.createElement('video');
    v.srcObject=s;v.muted=true;await v.play();let n=0;const tick=()=>{n++;v.requestVideoFrameCallback(tick)};v.requestVideoFrameCallback(tick);
    await new Promise(r=>setTimeout(r,2000));const out=[t.label,t.readyState,v.videoWidth,v.videoHeight,n];t.stop();return out},e=>e.name+': '+e.message)"""
    chrome, target, session = app_window("share", url("s1"), ["--auto-select-desktop-capture-source=Entire screen"])
    try:
        chrome.call("Browser.setPermission", permission={"name": "notifications"}, setting="granted", origin=url("s1")[:-1])
        time.sleep(3)
        raw.note("share", result=chrome.eval(session, grab, gesture=True, timeout=30))
        raw.screen("after")
    finally:
        chrome.stop()
        bench.stop()


SETUP = """document.body.innerHTML='<textarea id=t rows=3 cols=60 style="font-size:20px"></textarea><br><input type=file id=f>'
+'<a id=dl href="data:application/octet-stream,proto-d" download="proto-d.bin">d</a>';window.log=[];
for(const k of ['compositionstart','compositionupdate','compositionend','input'])t.addEventListener(k,e=>log.push([k,e.data]));1"""


def typing():
    raw = Raw("typing")
    bench = Bench(raw)
    chrome, target, session = app_window("typing", url("s1"))
    before = tool("input", "current")[0]
    try:
        time.sleep(3)
        chrome.eval(session, SETUP)
        chrome.call("Target.activateTarget", targetId=target)
        time.sleep(1)
        chrome.eval(session, "t.focus();1")
        raw.note("focus", front=tool("front")[0], active=chrome.eval(session, "document.activeElement.id"))
        raw.note("input-source", select=tool("input", "com.google.inputmethod.Japanese.base"), now=tool("input", "current"))
        time.sleep(1)
        tool("type", "nihongo", to=chrome.pid)
        time.sleep(0.5)
        raw.note("composing", value=chrome.eval(session, "t.value"))
        tool("key", 49, to=chrome.pid)
        time.sleep(0.7)
        raw.screen("candidates")
        tool("key", 36, to=chrome.pid)
        time.sleep(0.5)
        raw.note("committed", value=chrome.eval(session, "t.value"), events=chrome.eval(session, "log.map(x=>x.join(':'))"))
        tool("input", before)

        note = f"{LAB}/run/upload-test.txt"
        with open(note, "w") as file:
            file.write("proto-d upload")
        chrome.eval(session, "f.click();1", gesture=True)
        time.sleep(2)
        raw.note("panel", windows=[w["title"] for w in tool("axwindows", chrome.pid)])
        raw.screen("file-panel")
        # The panel runs in a system process, so these need real events.
        tool("key", 5, "cmd,shift", ours=[chrome.pid])
        time.sleep(1.5)
        tool("text", note, ours=[chrome.pid])
        time.sleep(1.5)
        raw.screen("file-panel-path")
        tool("key", 36, ours=[chrome.pid])
        time.sleep(2)
        raw.screen("file-panel-chosen")
        tool("key", 36, ours=[chrome.pid])
        time.sleep(2)
        raw.screen("file-panel-after")
        raw.note("upload", files=chrome.eval(session, "[...f.files].map(x=>[x.name,x.size])"))

        chrome.call("Browser.setDownloadBehavior", behavior="allow", downloadPath=raw.dir)
        chrome.eval(session, "dl.click();1", gesture=True)
        time.sleep(2)
        raw.note("download", saved=os.path.exists(raw.dir + "/proto-d.bin"))
    finally:
        tool("input", before)
        raw.note("input-source-restored", now=tool("input", "current"), was=before)
        chrome.stop()
        bench.stop()


def windows():
    """What Chrome opens for popups and links, and whether an outside link can be stopped in time."""
    raw = Raw("windows")
    bench = Bench(raw)
    cases = {
        "popup, same site": "window.open('/?popup','p','width=420,height=320');1",
        "target=_blank, same site": "Object.assign(document.createElement('a'),{href:'/?blank',target:'_blank'}).click();1",
        "target=_blank, other site": f"Object.assign(document.createElement('a'),{{href:'{url('s5')}',target:'_blank'}}).click();1",
        "plain link, other site": f"Object.assign(document.createElement('a'),{{href:'{url('s4')}'}}).click();1",
    }
    try:
        for paused in (False, True):
            chrome, target, session = app_window("windows", url("s1"))
            try:
                time.sleep(3)
                if paused:
                    chrome.call("Target.setAutoAttach", autoAttach=True, waitForDebuggerOnStart=True, flatten=True, filter=[{"type": "page"}])
                for label, code in cases.items():
                    if paused and label != "target=_blank, other site":
                        continue
                    known = {p["targetId"] for p in chrome.pages()}
                    start, mark = len(chrome.events), time.time() * 1000
                    chrome.eval(session, code, gesture=True)
                    if paused:
                        time.sleep(0.3)
                        found = [(round(t - mark), p) for t, p in chrome.seen("Target.attachedToTarget", start) if p["targetInfo"]["targetId"] not in known]
                        for ms, p in found:
                            raw.note("paused", ms=ms, url=p["targetInfo"]["url"], opener=p["targetInfo"].get("openerId") == target, waiting=p["waitingForDebugger"])
                            chrome.call("Target.closeTarget", targetId=p["targetInfo"]["targetId"])
                        time.sleep(2)
                        raw.note("after-close", page_loaded=[e["service"] for e in bench.events("loaded", since=mark)], pages_left=len(chrome.pages()),
                                 windows=[w["b"] for w in tool("windows", chrome.pid) if w["layer"] == 0])
                        continue
                    time.sleep(2.5)
                    fresh_pages = [p for p in chrome.pages() if p["targetId"] not in known]
                    seen = [{"url": p["url"], "same_window": chrome.call("Browser.getWindowForTarget", targetId=p["targetId"])["windowId"]
                             == chrome.call("Browser.getWindowForTarget", targetId=target)["windowId"],
                             "app_frame": chrome.eval(chrome.attach(p["targetId"]), "[window.locationbar.visible,window.toolbar.visible,outerHeight-innerHeight]")}
                            for p in fresh_pages]
                    raw.note(label, new_pages=seen, main_now=chrome.eval(session, "[location.href,outerHeight-innerHeight]"))
                    raw.screen(label.replace(" ", "-").replace("=", "").replace(",", ""))
                    for p in fresh_pages:
                        chrome.call("Target.closeTarget", targetId=p["targetId"])
            finally:
                chrome.stop()
    finally:
        bench.stop()


def routing():
    """Two Chromes share one bundle id. Which one gets a link opened by another app?"""
    raw = Raw("routing")
    bench = Bench(raw)
    chromes = {}
    try:
        for s in ("s1", "s2"):
            chromes[s] = app_window(f"route-{s}", url(s))[0]
            time.sleep(1)
        bench.wait_clients(2)
        for front in ("s1", "s2"):
            c = chromes[front]
            tool("axfront", c.pid)
            time.sleep(1)
            subprocess.run(["open", "-b", BUNDLE, url("s5", f"?front={front}")])
            time.sleep(3)
            raw.note("link", front=front, went_to=[s for s, x in chromes.items() if any(f"front={front}" in p["url"] for p in x.pages())],
                     browsers=[p for p, (_, a) in processes().items() if "Google Chrome for Testing --user" in a or a.endswith("MacOS/Google Chrome for Testing")])
        subprocess.run(["open", "-b", BUNDLE])
        time.sleep(3)
        raw.note("dock-click", new_browsers=[p for p, (_, a) in processes().items() if a.endswith("MacOS/Google Chrome for Testing")], front=tool("front")[0])
        raw.note("apps", list=tool("apps", BUNDLE))
    finally:
        for c in chromes.values():
            c.stop()
        bench.stop()


# --- 7. an update lands while Chrome runs -----------------------------------------------------

def upgrade():
    """Lay a newer build over a running one the way the updater does: new version folder, old one kept."""
    raw = Raw("upgrade")
    bench = Bench(raw)
    bundle = f"{LAB}/run/upgrade-{time.strftime('%H%M%S')}/Google Chrome for Testing.app"
    os.makedirs(os.path.dirname(bundle))
    old, new = (CFT.format(v).split("/Contents/")[0] for v in (107, 112))
    subprocess.run(["cp", "-Rc", old, bundle], check=True)
    exe = bundle + "/Contents/MacOS/Google Chrome for Testing"
    versions = bundle + "/Contents/Frameworks/Google Chrome for Testing Framework.framework/Versions"
    chromes = []
    version = lambda c: c.call("Browser.getVersion")["product"]
    try:
        first, target, session = app_window("upg-a", url("s1"), exe=exe)
        chromes.append(first)
        bench.wait_clients(1)
        raw.note("before", running=version(first), folders=sorted(os.listdir(versions)))
        subprocess.run(["rsync", "-a", new + "/", bundle + "/"], check=True)
        raw.note("swapped", folders=sorted(os.listdir(versions)), current=os.readlink(versions + "/Current"))
        first.call("Page.navigate", session=session, url=url("s2"))
        time.sleep(3)
        helpers = {a.split("/Versions/")[1].split("/")[0] for p, (pp, a) in processes().items() if pp == first.pid and "/Versions/" in a}
        raw.note("old-one-after-swap", running=version(first), loads_new_site=first.eval(session, "document.title"), helper_versions=sorted(helpers))
        second, _, _ = app_window("upg-b", url("s3"), exe=exe)
        chromes.append(second)
        raw.note("started-after-swap", second=version(second), first=version(first))
        # The new program asks the old running one for a window, as ProtoD does for one shared data folder.
        first.forward([f"--app={url('s4')}"])
        time.sleep(3)
        raw.note("new-binary-forwards-to-old", got_window=any("s4." in p["url"] for p in first.pages()), alive=first.alive(), running=version(first))
        first.stop()
        again, _, _ = app_window("upg-a2", url("s1"), exe=exe)
        chromes.append(again)
        raw.note("after-restart", running=version(again))
    finally:
        for c in chromes:
            c.stop()
        bench.stop()


def update_notice():
    """Where the installed Chrome shows its relaunch notice when there are only app windows."""
    raw = Raw("update-notice")
    bench = Bench(raw)
    chrome, target, session = app_window("notice", url("s1"), ["--simulate-upgrade", "--check-for-update-interval=1"], exe=CHROME)
    try:
        time.sleep(15)
        raw.note("app-window", windows=[w["title"] for w in tool("axwindows", chrome.pid)], relaunch=tool("axfind", chrome.pid, "更新")[:5])
        raw.screen("app-window", [w for w in tool("windows", chrome.pid) if w["on"]][0]["id"])
        chrome.forward(["--new-window", "about:blank"])
        time.sleep(3)
        raw.note("tab-window", relaunch=tool("axfind", chrome.pid, "更新")[:5])
        raw.screen("tab-window", [w for w in tool("windows", chrome.pid) if w["on"]][0]["id"])
    finally:
        chrome.stop()
        bench.stop()


def owners():
    """Whose permissions Chrome uses, for each way ProtoD can start it."""
    raw = Raw("owners")
    from lib import ProtoD
    bench = Bench(raw)
    try:
        for disclaim in (False, True):
            app = ProtoD(raw, f"disclaim-{disclaim}", isolation="window", disclaim=disclaim)
            try:
                app.wait("loaded", 1, 30)
                time.sleep(2)
                browser = app.chromes()[0]
                rows = tool("proc", app.pid, *family(browser))
                raw.note("responsible", disclaim=disclaim, protod=app.pid, chrome=browser, by_process={r["pid"]: r["responsible"] for r in rows})
            finally:
                app.stop()
    finally:
        bench.stop()


# --- installed web apps -----------------------------------------------------------------------

# Chrome for Testing uses the Chromium folder, the installed Chrome the other one.
SHIMS = os.path.expanduser("~/Applications")


def listing():
    """Everything in the two web app folders, by content."""
    out = {}
    for folder, _, files in [row for name in ("Chrome", "Chromium") for row in os.walk(f"{SHIMS}/{name} Apps.localized")]:
        for name in files:
            path = os.path.join(folder, name)
            with open(path, "rb") as file:
                out[os.path.relpath(path, SHIMS)] = hashlib.sha256(file.read()).hexdigest()[:12]
    return out


def pwa(attribution=""):
    """Install the mock pages as web apps. Each gets its own bundle: does that fix icons, notifications and badges?"""
    raw = Raw("pwa" + (attribution and "-attribution"))
    flags = ["--enable-features=AppShimNotificationAttribution"] if attribution else []  # off by default in 159
    bench = Bench(raw)
    before = listing()
    raw.note("folder-before", files=before)
    chrome = None
    apps = {}
    try:
        for s in ("s1", "s2"):
            if chrome is None:
                chrome, target, session = app_window("pwa", url(s), flags)
            else:
                chrome.forward([f"--app={url(s)}"])
                target = chrome.page(f"{s}.localhost")
                session = chrome.attach(target)
            chrome.call("Browser.setPermission", permission={"name": "notifications"}, setting="granted", origin=url(s)[:-1])
            manifest = {"name": f"ProtoD {s.upper()}", "short_name": s.upper(), "id": url(s), "start_url": url(s), "scope": url(s), "display": "standalone",
                        "icons": [{"src": "data:image/png;base64," + ICON, "sizes": "192x192", "type": "image/png"}]}
            time.sleep(2)
            chrome.eval(session, "document.head.append(Object.assign(document.createElement('link'),{rel:'manifest',href:'data:application/manifest+json,'+encodeURIComponent(%s)}));1" % json.dumps(json.dumps(manifest)))
            time.sleep(1)
            try:
                chrome.call("PWA.install", session=session, timeout=40, manifestId=url(s))
                chrome.call("PWA.changeAppUserSettings", manifestId=url(s), displayMode="standalone")
                chrome.call("Target.closeTarget", targetId=target)
                apps[s] = chrome.call("PWA.launch", manifestId=url(s), timeout=30)["targetId"]
                raw.note("installed", service=s)
            except (RuntimeError, TimeoutError) as error:
                raw.note("install-failed", service=s, error=str(error))
        time.sleep(4)
        raw.note("folder-now", new=sorted({"/".join(f.split("/")[:2]) for f in listing().keys() - before.keys()}))
        from run import answer_prompt, banners, center
        for s in apps:
            answer_prompt(raw, f"ProtoD {s.upper()}")
        raw.note("cmd-tab", apps=tool("apps", BUNDLE))
        raw.note("dock", items=tool("dock", "ProtoD"))
        for s in apps:
            sent = bench.post("/api/send", service=s, count=2)["sent"]
            time.sleep(3)
            raw.note("badge", service=s, os_app_state=chrome.call("PWA.getOsAppState", manifestId=url(s))["badgeCount"], dock=tool("dock", f"ProtoD {s.upper()}"),
                     shown=len([e for e in bench.events("notification_shown") if e["service"] == s]))
            raw.note("banner", service=s, found=banners(f"{s.upper()} #{sent[-1]['id']}"))
            raw.screen(f"banner-{s}")
        for s in apps:
            raw.note("pressed", service=s, **tool("axpress", center(), f"{s.upper()} #2")[0])
            time.sleep(2)
            raw.note("after-press", front=tool("front")[0], clicked=[(e["service"], e["id"]) for e in bench.events("notification_clicked")])
    finally:
        for s in apps:
            try:
                chrome.call("PWA.uninstall", manifestId=url(s), timeout=30)
            except (RuntimeError, TimeoutError) as error:
                raw.note("uninstall-failed", service=s, error=str(error))
        time.sleep(2)
        if chrome:
            chrome.stop()
        bench.stop()
        after = listing()
        raw.note("folder-after", added=sorted(after.keys() - before.keys()), removed=sorted(before.keys() - after.keys()),
                 changed=sorted(k for k in before.keys() & after.keys() if before[k] != after[k]))


PROBES = {f.__name__.replace("_", "-"): f for f in (pwa, occlusion, sites, automation, media, share, typing, windows, routing, upgrade, update_notice, owners)}

if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in PROBES:
        sys.exit(__doc__ + "\nprobes: " + ", ".join(PROBES))
    PROBES[sys.argv[1]](*sys.argv[2:])
