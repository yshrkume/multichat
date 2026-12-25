"""Shared helpers for the probes: start Chrome or ProtoD, watch them, stop only what we started."""
import base64
import json
import os
import re
import signal
import subprocess
import threading
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
REPO = os.path.dirname(os.path.dirname(ROOT))
LAB = os.path.expanduser("~/multichat-lab/d")
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
CFT = LAB + "/cft/v{}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
# The default: Chrome for Testing 159.0.8154.112 copied under our own bundle id (see README). macOS keys
# links, notifications and permissions by bundle id, so the owner's Chrome and its settings stay out of it.
BUNDLE = "dev.yshrkume.multichat.proto-d.browser"
TESTING = LAB + "/cft/own/ProtoD Chrome.app/Contents/MacOS/Google Chrome for Testing"
PORT = 47140
SERVICES = ["s1", "s2", "s3", "s4", "s5"]
COMMON = ["--use-mock-keychain", "--no-first-run", "--no-default-browser-check", "--hide-crash-restore-bubble"]
KEEP_AWAKE = ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
              "--disable-background-timer-throttling"]


def url(service, query=""):
    return f"http://{service}.localhost:{PORT}/{query}"


def tool(*args, to=None, ours=()):
    """Run dtool. Input needs `to` (one process) or `ours` (processes that may be in front)."""
    env = {**os.environ, "DTOOL_OURS": ",".join(map(str, ours)), **({"DTOOL_TO": str(to)} if to else {})}
    out = subprocess.run([ROOT + "/build/dtool", *map(str, args)], capture_output=True, text=True, timeout=60, env=env)
    if out.returncode:
        raise RuntimeError(f"dtool {args}: {out.stderr.strip()[-300:]}")
    return [json.loads(line) for line in out.stdout.splitlines() if line.strip()]


def processes():
    """pid -> (ppid, command line)"""
    rows = {}
    for line in subprocess.run(["ps", "-axwwo", "pid=,ppid=,args="], capture_output=True, text=True).stdout.splitlines():
        pid, ppid, args = line.split(None, 2)
        rows[int(pid)] = (int(ppid), args)
    return rows


def kind(args):
    found = re.search(r"--type=(\S+)", args)
    if not found:
        return "crashpad" if "crashpad" in args.split(" --")[0] else "browser"
    sub = re.search(r"--utility-sub-type=(\S+)", args)
    return sub.group(1).split(".")[-1] if sub else found.group(1)


def family(browser):
    """Processes that belong to one browser process, by parent and by its data folder."""
    rows = processes()
    if browser not in rows:
        return {}
    folder = re.search(r"--user-data-dir=(\S+)", rows[browser][1])
    out = {browser: "browser"}
    for pid, (ppid, args) in rows.items():
        if ppid == browser or (folder and "crashpad" in args and f"{folder.group(1)}/" in args):
            out[pid] = kind(args)
    return out


class Raw:
    """One probe run's folder under evidence/raw."""

    def __init__(self, name):
        self.dir = f"{REPO}/evidence/raw/d/{time.strftime('%H%M%S')}-{name}"
        os.makedirs(self.dir)
        self.file = open(self.dir + "/result.jsonl", "a", buffering=1)

    def note(self, what, **fields):
        self.file.write(json.dumps({"t": round(time.time() * 1000), "what": what, **fields}, ensure_ascii=False) + "\n")
        print(what, json.dumps(fields, ensure_ascii=False), flush=True)

    def screen(self, name, window=None):
        path = f"{self.dir}/{name}.png"
        subprocess.run(["screencapture", "-x", "-o"] + (["-l", str(window)] if window else []) + [path])
        return path


class Bench:
    def __init__(self, raw):
        self.log = raw.dir + "/serve.jsonl"
        self.proc = subprocess.Popen([LAB + "/benchsrc/bench/serve", "--port", str(PORT), "--log", self.log])
        for _ in range(50):
            try:
                self.get("/api/state")
                return
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("bench/serve did not start")

    def get(self, path):
        return json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}", timeout=30))

    def post(self, path, **query):
        request = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}?{urllib.parse.urlencode(query)}", method="POST")
        return json.load(urllib.request.urlopen(request, timeout=30))

    def events(self, *names, since=0.0):
        with open(self.log) as file:
            rows = [json.loads(line) for line in file]
        return [r for r in rows if r["event"] in names and r["t"] >= since]

    def wait_clients(self, count=5, seconds=40):
        end = time.time() + seconds
        while time.time() < end:
            if sum(bool(s["clients"]) for s in self.get("/api/state").values()) >= count:
                return True
            time.sleep(0.2)
        return False

    def stop(self):
        self.proc.terminate()
        self.proc.wait()


class Chrome:
    """A Chrome started by the probe, with DevTools over a pipe unless pipe=False."""

    def __init__(self, folder, args, exe=TESTING, pipe=True, log=None):
        os.makedirs(folder, exist_ok=True)
        assert folder.startswith(LAB + "/"), folder
        self.folder, self.exe = folder, exe
        argv = [exe, f"--user-data-dir={folder}", *COMMON, *args]
        actions = [(os.POSIX_SPAWN_OPEN, 1, log or os.devnull, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600),
                   (os.POSIX_SPAWN_DUP2, 1, 2)]
        self.replies, self.events, self.next, self.cond = {}, [], 0, threading.Condition()
        if pipe:
            argv.append("--remote-debugging-pipe")
            child_in, self.out = os.pipe()
            self.inp, child_out = os.pipe()
            high = [os.dup2(fd, fd + 100, inheritable=False) for fd in (child_in, child_out)]
            actions += [(os.POSIX_SPAWN_DUP2, high[0], 3), (os.POSIX_SPAWN_DUP2, high[1], 4)]
        self.pid = os.posix_spawn(exe, argv, os.environ, file_actions=actions)
        if pipe:
            for fd in (child_in, child_out, *high):
                os.close(fd)
            threading.Thread(target=self._read, daemon=True).start()
            self.call("Target.setDiscoverTargets", discover=True)

    def forward(self, args):
        """Second launch with the same data folder: Chrome hands the window to the running one."""
        subprocess.run([self.exe, f"--user-data-dir={self.folder}", *COMMON, *args],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)

    def _read(self):
        data = b""
        while chunk := os.read(self.inp, 1 << 16):
            data += chunk
            *whole, data = data.split(b"\0")
            with self.cond:
                for line in whole:
                    message = json.loads(line)
                    if "id" in message:
                        self.replies[message["id"]] = message
                    else:
                        self.events.append((time.time() * 1000, message))
                self.cond.notify_all()

    def call(self, method, session=None, timeout=15, **params):
        with self.cond:
            self.next += 1
            number = self.next
        message = {"id": number, "method": method, "params": params}
        if session:
            message["sessionId"] = session
        os.write(self.out, json.dumps(message).encode() + b"\0")
        with self.cond:
            if not self.cond.wait_for(lambda: number in self.replies, timeout):
                raise TimeoutError(method)
            reply = self.replies.pop(number)
        if "error" in reply:
            raise RuntimeError(f"{method}: {reply['error']}")
        return reply["result"]

    def seen(self, method, start=0):
        with self.cond:
            return [(t, m.get("params", {})) for t, m in self.events[start:] if m["method"] == method]

    def pages(self):
        return [t for t in self.call("Target.getTargets")["targetInfos"] if t["type"] == "page"]

    def page(self, needle, seconds=20):
        end = time.time() + seconds
        while time.time() < end:
            for t in self.pages():
                if needle in t["url"]:
                    return t["targetId"]
            time.sleep(0.1)
        raise TimeoutError(f"no page with {needle}")

    def attach(self, target):
        return self.call("Target.attachToTarget", targetId=target, flatten=True)["sessionId"]

    def eval(self, session, code, gesture=False, timeout=15):
        reply = self.call("Runtime.evaluate", session=session, timeout=timeout, expression=code, awaitPromise=True,
                          returnByValue=True, userGesture=gesture)
        if "exceptionDetails" in reply:
            return {"exception": reply["exceptionDetails"].get("exception", {}).get("description", "?")}
        return reply["result"].get("value")

    def bounds(self, target, **new):
        window = self.call("Browser.getWindowForTarget", targetId=target)
        if new:
            self.call("Browser.setWindowBounds", windowId=window["windowId"], bounds=new)
        return window["bounds"]

    def shot(self, session, path):
        with open(path, "wb") as file:
            file.write(base64.b64decode(self.call("Page.captureScreenshot", session=session, timeout=30)["data"]))

    def alive(self):
        try:
            return os.waitpid(self.pid, os.WNOHANG) == (0, 0)
        except ChildProcessError:
            return False

    def stop(self):
        """Quit this Chrome and nothing else. The installed one is killed so its clean-up never runs."""
        if not self.alive():
            return
        if self.exe == CHROME:
            os.kill(self.pid, signal.SIGKILL)
            os.waitpid(self.pid, 0)
            return
        os.kill(self.pid, signal.SIGTERM)
        for _ in range(100):
            if not self.alive():
                return
            time.sleep(0.1)
        os.kill(self.pid, signal.SIGKILL)
        os.waitpid(self.pid, 0)


def fresh(name):
    """An unused data folder for one run."""
    return f"{LAB}/run/{time.strftime('%m%d-%H%M%S')}-{name}"


class ProtoD:
    """ProtoD.app started the documented way, through `open -n`."""

    def __init__(self, raw, name, **config):
        self.raw = raw
        self.events_path = f"{raw.dir}/{name}-events.jsonl"
        self.data = fresh(name)
        config = {"dataDir": self.data, "log": self.events_path, "policy": "active", "external": "log", "chrome": TESTING,
                  "services": [{"id": s, "name": s.upper(), "url": url(s)} for s in SERVICES], **config}
        path = f"{raw.dir}/{name}-config.json"
        with open(path, "w") as file:
            json.dump(config, file, indent=1)
        self.started = time.time() * 1000
        subprocess.run(["open", "-n", ROOT + "/build/ProtoD.app", "--args", "--config", path], check=True)
        self.pid = self.wait("launched", 1, 20)[0]["pid"]

    def events(self, *names):
        if not os.path.exists(self.events_path):
            return []
        with open(self.events_path) as file:
            rows = [json.loads(line) for line in file if line.endswith("\n")]
        return [r for r in rows if not names or r["event"] in names]

    def wait(self, name, count, seconds):
        end = time.time() + seconds
        while time.time() < end:
            found = self.events(name)
            if len(found) >= count:
                return found
            time.sleep(0.1)
        self.raw.note("timeout", event=name, want=count, got=len(self.events(name)))
        return self.events(name)

    def chromes(self):
        """Browser pids of ProtoD's living children."""
        return [pid for pid, (ppid, args) in processes().items() if ppid == self.pid and "--type=" not in args]

    def alive(self):
        return self.pid in processes()

    def stop(self):
        children = self.chromes()
        if self.alive():
            os.kill(self.pid, signal.SIGTERM)
        end = time.time() + 8
        while time.time() < end and (self.alive() or any(c in processes() for c in children)):
            time.sleep(0.2)
        left = [p for p in [self.pid, *children] if p in processes()]
        self.raw.note("stopped", left=left)
        for pid in left:
            os.kill(pid, signal.SIGKILL)
