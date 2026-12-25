#!/usr/bin/env python3
"""Probes for prototype D. Each one starts its own Chrome with its own data folder and stops it.

  usage: scripts/machine-lock measure -- experiments/d-chrome/probe/run.py <probe> [arguments]

Results go to evidence/raw/d/<time>-<probe>/result.jsonl.
"""
import collections
import json
import os
import re
import signal
import subprocess
import sys
import time

from lib import (BUNDLE, CFT, CHROME, KEEP_AWAKE, LAB, PORT, ROOT, SERVICES, Bench, Chrome, ProtoD, Raw, family, fresh, kind,
                 processes, tool, url)

KEYS = {"s1": 18, "s2": 19, "s3": 20, "s4": 21, "s5": 23}


def summary(browsers):
    """Process kinds and total footprint for a set of browser processes."""
    kinds, pids = collections.Counter(), []
    for browser in browsers:
        members = family(browser)
        kinds.update(members.values())
        pids += members
    rows = tool("proc", *pids)
    return {"processes": len(pids), "kinds": dict(kinds), "footprint_mb": round(sum(r["mb"] for r in rows))}


# --- 1. isolation -----------------------------------------------------------------------------

def isolation(mode):
    raw = Raw(f"isolation-{mode}")
    bench = Bench(raw)
    chromes, pages = [], {}
    try:
        for i, s in enumerate(SERVICES):
            app = [f"--app={url(s)}"]
            if mode == "dataDir":
                chromes.append(Chrome(fresh(f"iso-{s}"), KEEP_AWAKE + app))
                pages[s] = (chromes[-1], chromes[-1].page(f"{s}.localhost"))
                continue
            if mode == "profile":
                app.insert(0, f"--profile-directory=svc-{s}")
            if i == 0:
                chromes.append(Chrome(fresh(f"iso-{mode}"), KEEP_AWAKE + app))
            else:
                chromes[0].forward(app)
            pages[s] = (chromes[0], chromes[0].page(f"{s}.localhost"))
        raw.note("connected", all=bench.wait_clients())
        for seconds in (15, 75):  # Chrome keeps extra renderers for a while after start
            time.sleep(seconds)
            raw.note("shape", mode=mode, waited=seconds, **summary([c.pid for c in chromes]))
        sessions = {s: c.attach(t) for s, (c, t) in pages.items()}
        raw.note("contexts", ids={s: next(p["browserContextId"] for p in c.pages() if p["targetId"] == t)[:8]
                                  for s, (c, t) in pages.items()})

        # Every service visits one shared origin. Isolated storage must not show s1's value.
        c, _ = pages["s1"]
        c.eval(sessions["s1"], "localStorage.who='s1'; document.cookie='who=s1; max-age=86400'; 1")
        for s in SERVICES[1:]:
            c, _ = pages[s]
            c.call("Page.navigate", session=sessions[s], url=url("s1"))
            time.sleep(1)
            raw.note("shared-origin", service=s, sees=c.eval(sessions[s], "[location.host, document.cookie, localStorage.who||'']"))
            c.call("Page.navigate", session=sessions[s], url=url(s))
        time.sleep(3)

        def survivors(label, action):
            before = {c.pid: family(c.pid) for c in chromes}
            action()
            time.sleep(4)
            after = {c.pid: family(c.pid) for c in chromes}
            lost = {f"{owner[b]}'s browser": dict(collections.Counter(
                k for p, k in before[b].items() if p not in after[b])) for b in before if before[b].keys() - after[b].keys()}
            answers = {}
            for s, (c, _) in pages.items():
                try:
                    answers[s] = c.eval(sessions[s], "document.title", timeout=3)
                except (TimeoutError, OSError, RuntimeError) as error:
                    answers[s] = f"no answer ({type(error).__name__})"
            raw.note("kill", what_died=label, lost=lost, answers=answers)

        first = pages["s1"][0]
        owner = {c.pid: s for s, (c, _) in reversed(pages.items())}  # one shared browser counts as s1's
        pid_of = lambda want: next(p for p, k in family(first.pid).items() if k == want)
        survivors("gpu", lambda: os.kill(pid_of("gpu-process"), signal.SIGKILL))
        survivors("network", lambda: os.kill(pid_of("NetworkService"), signal.SIGKILL))
        raw.note("reconnected", all=bench.wait_clients(seconds=10))
        renderer = first.call("SystemInfo.getProcessInfo")["processInfo"]
        raw.note("renderers", count=sum(p["type"] == "renderer" for p in renderer))
        survivors("s1 renderer", lambda: crash(first, sessions["s1"]))
        survivors("browser", lambda: os.kill(first.pid, signal.SIGKILL))
        raw.note("clients-left", state={s: bool(v["clients"]) for s, v in bench.get("/api/state").items()})
    finally:
        for c in chromes:
            c.stop()
        bench.stop()


def crash(chrome, session):
    """Kill the renderer that shows this session's page, found by its own CPU burst."""
    before = {p: k for p, k in family(chrome.pid).items() if k == "renderer"}
    cpu = lambda: {int(a): b for a, b in (l.split(None, 1) for l in subprocess.run(
        ["ps", "-o", "pid=,time=", "-p", ",".join(map(str, before))], capture_output=True, text=True).stdout.splitlines())}
    seconds = lambda t: sum(float(x) * 60 ** i for i, x in enumerate(reversed(t.split(":"))))
    start = cpu()
    chrome.eval(session, "(()=>{const e=performance.now()+1500;while(performance.now()<e);})()")
    end = cpu()
    pid = max(before, key=lambda p: seconds(end[p]) - seconds(start[p]))
    os.kill(pid, signal.SIGKILL)
    return pid


# --- 2. looking like one app ------------------------------------------------------------------

def hotkey(app, service):
    """A real Cmd+digit. Hot keys are matched by the window server, so this cannot go to one process."""
    tool("key", KEYS[service], "cmd", ours=[app.pid, *app.chromes()])


def order(pids):
    """Service windows front to back, as (pid, window id, bounds)."""
    return [w for w in tool("windows", *pids) if w["on"] and w["layer"] == 0 and w["b"][3] > 400]


def shell(isolation, **config):
    raw = Raw(f"shell-{isolation}")
    bench = Bench(raw)
    app = ProtoD(raw, isolation, isolation=isolation, grantNotifications=True, **config)
    try:
        app.wait("loaded", 5, 40)
        time.sleep(2)
        chromes = app.chromes()
        raw.note("started", ms_to_all_loaded=round(app.events("loaded")[-1]["t"] - app.started), chromes=len(chromes))
        raw.note("cmd-tab", apps=tool("apps", "dev.yshrkume.multichat.proto-d"))
        raw.note("dock", items=tool("dock", "ProtoD"))
        raw.note("front", app=tool("front")[0], windows=order(chromes))
        raw.screen("started")

        for s in SERVICES[1:] + SERVICES[:1]:
            sent = time.time() * 1000
            hotkey(app, s)
            time.sleep(1)
            switched = [e for e in app.events("switch") if e["t"] >= sent - 50]
            top = order(chromes)[:1]
            color = band(raw, top[0]["id"]) if top else None
            raw.note("switch", want=s, logged=[e["service"] for e in switched], front=tool("front")[0], top_window=top, band=color)
        raw.screen("after-switches")

        # The sidebar must follow a dragged Chrome window, and the next service must open there too.
        top = order(chromes)[0]
        w = top["b"]
        tool("axmove", top["pid"], w[0] + 60, w[1] + 60)
        time.sleep(0.6)
        side = [x for x in tool("windows", app.pid) if x["on"] and x["b"][2] == 72]
        raw.note("moved", window_was=w, window_now=order(chromes)[0]["b"], sidebar=[x["b"] for x in side])
        tool("axpress", app.pid, "S3")
        time.sleep(1)
        raw.note("sidebar-click", events=app.events("switch")[-1:], front=tool("front")[0], windows=order(chromes)[:2])
        raw.screen("after-sidebar-click")
        return raw, bench, app, chromes
    except BaseException:
        app.stop()
        bench.stop()
        raise


COLORS = {"s1": (230, 25, 75), "s2": (60, 180, 75), "s3": (67, 99, 216), "s4": (245, 130, 49), "s5": (145, 30, 180)}


def band(raw, window):
    """Service whose colour band is on screen in this window."""
    path = raw.screen("band", window)
    pixels = subprocess.run(["sips", "-s", "format", "bmp", "--resampleHeightWidth", "832", "1280", path, "--out", path + ".bmp"],
                            capture_output=True)
    if pixels.returncode:
        return None
    data = open(path + ".bmp", "rb").read()
    start, width, height = (int.from_bytes(data[o:o + 4], "little", signed=True) for o in (10, 18, 22))
    depth = int.from_bytes(data[28:30], "little") // 8
    row = (width * depth + 3) // 4 * 4
    for y in range(25, 130):  # an info bar may push the page down
        line = height - 1 - y if height > 0 else y
        b, g, r = data[start + line * row + 640 * depth:][:3]
        for name, (cr, cg, cb) in COLORS.items():
            if abs(r - cr) + abs(g - cg) + abs(b - cb) < 90:
                return name
    return None


def probe_shell(isolation, hide=""):
    raw, bench, app, chromes = shell(isolation, hideOthers=hide == "hide")
    try:
        # Full screen puts the Chrome window in its own Space. Is the sidebar there as well?
        tool("key", 3, "cmd,ctrl", ours=[app.pid, *chromes])
        time.sleep(3)
        raw.note("fullscreen", windows=order(chromes)[:2], sidebar=[x for x in tool("windows", app.pid) if x["b"][2] == 72])
        raw.screen("fullscreen")
        hotkey(app, "s4")
        time.sleep(3)
        raw.note("switch-from-fullscreen", front=tool("front")[0], windows=order(chromes)[:3])
        raw.screen("switch-from-fullscreen")
        hotkey(app, "s3")
        time.sleep(2)
        tool("key", 3, "cmd,ctrl", ours=[app.pid, *chromes])
        time.sleep(3)
        subprocess.run(["open", "-a", "Mission Control"])
        time.sleep(2)
        raw.screen("mission-control")
        subprocess.run(["open", "-a", "Mission Control"])
        time.sleep(1)
    finally:
        app.stop()
        bench.stop()


# --- 4. recovery ------------------------------------------------------------------------------

def recovery(isolation):
    raw = Raw(f"recovery-{isolation}")
    bench = Bench(raw)
    app = ProtoD(raw, isolation, isolation=isolation)
    try:
        app.wait("loaded", 5, 40)
        time.sleep(2)

        def episode(label, *pids):
            mark = time.time() * 1000
            for pid in pids:
                os.kill(pid, signal.SIGKILL)
            time.sleep(12)
            rows = [e for e in app.events() if e["t"] >= mark]
            raw.note(label, gone=[(e["service"], e["reason"], round(e["t"] - mark)) for e in rows if e["event"] == "gone"],
                     recovered=[(e["service"], round(e["t"] - mark)) for e in rows if e["event"] == "recovered"],
                     connected=sum(bool(s["clients"]) for s in bench.get("/api/state").values()))

        browser = app.chromes()[0]
        episode("renderers-killed", *[p for p, k in family(browser).items() if k == "renderer"])
        episode("gpu-killed", next(p for p, k in family(browser).items() if k == "gpu-process"))
        episode("browser-killed", browser)
        # If ProtoD itself dies, its Chromes see the pipe close.
        children = app.chromes()
        os.kill(app.pid, signal.SIGKILL)
        for seconds in (1, 5, 10):
            time.sleep(seconds)
            left = [c for c in children if c in processes()]
            raw.note("launcher-killed", waited=seconds, chromes_left=len(left), of=len(children))
        for pid in left:
            os.kill(pid, signal.SIGTERM)
    finally:
        app.stop()
        bench.stop()


# --- 3. notifications and unread ---------------------------------------------------------------

def center():
    return next(pid for pid, (_, args) in processes().items() if args.split(" -")[0].endswith("/NotificationCenter"))


def banners(text):
    """Our own notification elements on screen. Nothing else in Notification Center is recorded."""
    return tool("axfind", center(), text)


def answer_prompt(raw, name):
    """Allow notifications for one of our own bundle ids when macOS asks. The exact action name matters:
    the first action that merely contains "Allow" is "Don't Allow"."""
    for _ in range(5):
        found = tool("axdo", center(), f"“{name}” Notifications", "Name:Allow")[0]
        if found["actions"]:
            break
        time.sleep(1)
    raw.note("prompt", name=name, asked=bool(found["actions"]), allowed=found["done"])


def allow():
    raw = Raw("allow")
    chrome = Chrome(fresh("allow"), ["--app=" + url("s1")])
    try:
        time.sleep(3)
        answer_prompt(raw, "ProtoD Chrome")
        time.sleep(1)
        raw.screen("answered")
    finally:
        chrome.stop()


def notify(isolation, notify_mode="page", policy="active"):
    raw = Raw(f"notify-{isolation}-{notify_mode}-{policy}")
    bench = Bench(raw)
    services = [{"id": s, "name": s.upper(), "url": url(s, f"?notify={notify_mode}")} for s in SERVICES]
    app = ProtoD(raw, isolation, isolation=isolation, policy=policy, services=services, grantNotifications=True)
    try:
        app.wait("loaded", 5, 40)
        time.sleep(6)
        raw.note("permission", states=[(e["service"], e["state"]) for e in bench.events("permission")])
        hotkey(app, "s1")
        time.sleep(1)
        for s in ("s3", "s5", "s2"):
            mark = time.time() * 1000
            sent = bench.post("/api/send", service=s)["sent"][0]
            time.sleep(2.5)
            rows = [e for e in bench.events("received", "notification_shown", "notification_failed", since=mark) if e["service"] == s]
            raw.note("sent", service=s, ms={e["event"]: round(e["page_t"] - sent["t"]) for e in rows},
                     log=[(e["event"], round(e["t"] - sent["t"])) for e in app.events("notification", "unread") if e["t"] >= mark])
            found = banners(f"{s.upper()} #{sent['id']}")
            raw.note("banner", service=s, found=found)
            raw.screen(f"banner-{s}")
            if not found:
                continue
            front_before = tool("front")[0]
            raw.note("pressed", **tool("axpress", center(), f"{s.upper()} #{sent['id']}")[0])
            time.sleep(2)
            top = order(app.chromes())[:1]
            raw.note("clicked", service=s, before=front_before, after=tool("front")[0],
                     relayed=[e["service"] for e in app.events("click") if e["t"] >= mark], page_got_click=[(e["service"], e["id"]) for e in bench.events("notification_clicked", since=mark)],
                     top_band=band(raw, top[0]["id"]) if top else None)
            hotkey(app, "s1")
            time.sleep(1)
        raw.note("dock", items=tool("dock", "ProtoD"))
    finally:
        app.stop()
        bench.stop()


def wipe():
    """Does quitting one Chrome clear another Chrome's delivered notifications?"""
    raw = Raw("wipe")
    bench = Bench(raw)
    chromes, sessions = {}, {}
    # Chrome answers this from macOS's own list of delivered notifications.
    count = "navigator.serviceWorker.ready.then(r=>r.getNotifications()).then(n=>n.length)"
    try:
        for s in ("s1", "s2"):
            c = chromes[s] = Chrome(fresh(f"wipe-{s}"), KEEP_AWAKE + [f"--app={url(s, '?notify=sw')}"])
            sessions[s] = c.attach(c.page(f"{s}.localhost"))
            c.call("Browser.setPermission", permission={"name": "notifications"}, setting="granted", origin=url(s)[:-1])
            c.call("Page.reload", session=sessions[s])
        raw.note("connected", both=bench.wait_clients(2))
        time.sleep(3)
        for s in ("s1", "s2"):
            bench.post("/api/send", service=s)
        time.sleep(3)
        raw.note("before", **{s: chromes[s].eval(sessions[s], count) for s in chromes})
        chromes["s2"].stop()
        time.sleep(3)
        raw.note("after-quit-of-s2", s1=chromes["s1"].eval(sessions["s1"], count))
        # The same again, but this time the other Chrome is killed.
        c = chromes["s2"] = Chrome(fresh("wipe-s2b"), KEEP_AWAKE + [f"--app={url('s2', '?notify=sw')}"])
        time.sleep(3)
        bench.post("/api/send", service="s1")
        time.sleep(3)
        raw.note("before-kill", s1=chromes["s1"].eval(sessions["s1"], count))
        os.kill(c.pid, signal.SIGKILL)
        time.sleep(3)
        raw.note("after-kill-of-s2", s1=chromes["s1"].eval(sessions["s1"], count))
    finally:
        for c in chromes.values():
            c.stop()
        bench.stop()


PROBES = {"allow": allow, "notify": notify, "wipe": wipe, "isolation": isolation, "shell": probe_shell, "recovery": recovery}

if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in PROBES:
        sys.exit(__doc__ + "\nprobes: " + ", ".join(PROBES))
    PROBES[sys.argv[1]](*sys.argv[2:])
