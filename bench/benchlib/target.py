"""One app under test: its JSON description, and one running copy of it."""
import json
import os
import plistlib
import re
import signal
import subprocess
import time

from .errors import Failed
from .membership import identity, members
from .probe import uptime_ns
from .services import COLORS, PORT

LAB = os.path.expanduser("~/multichat-lab")
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULTS = {
    "args": [], "env": {}, "config": None, "services": list(COLORS), "keys": None, "window": None, "roots": [],
    "detect": "band", "body": [0, 0, 0, 0], "messageDelayMs": 0, "keyDelivery": "pid", "bodySeconds": 1.5,
    "startupSeconds": 60, "waitLoaded": True, "prepare": [],
}
REQUIRED = {"name", "app", "dataDir"}


class Target:
    def __init__(self, path, port=PORT, query="weight=heavy", overrides=None):
        with open(path) as file:
            raw = json.load(file)
        raw.update(overrides or {})
        unknown = set(raw) - REQUIRED - set(DEFAULTS)
        if unknown or not REQUIRED <= set(raw):
            raise SystemExit(f"{path}: unknown {sorted(unknown)}, missing {sorted(REQUIRED - set(raw))}")
        fields = {**DEFAULTS, **raw}
        self.name = fields["name"]
        self.app = os.path.realpath(os.path.expanduser(fields["app"]))
        self.data = os.path.realpath(os.path.expanduser(fields["dataDir"]))
        if not self.data.startswith(LAB + os.sep):
            raise SystemExit(f"{path}: dataDir must be under {LAB}, so a run never opens a real profile")
        self.services = fields["services"]
        self.keys = fields["keys"] or [f"cmd+{n + 1}" for n in range(len(self.services))]
        self.window = fields["window"]
        self.detect = fields["detect"]
        self.body = fields["body"]
        self.body_seconds = fields["bodySeconds"]
        self.startup_seconds = fields["startupSeconds"]
        self.message_delay_ms = fields["messageDelayMs"]
        self.wait_loaded = fields["waitLoaded"]
        self.key_delivery = fields["keyDelivery"]
        self.log = os.path.join(self.data, "events.jsonl")
        self.mock = set(self.services) <= set(COLORS)
        self.urls = [f"http://{name}.localhost:{port}/?{query}" for name in self.services] if self.mock else []
        self.config = fields["config"]
        self.config_path = os.path.join(self.data, "bench-config.json")
        self.args = self.fill_all(fields["args"])
        if any("{config}" in text for text in fields["prepare"]):
            raise SystemExit(f"{path}: prepare runs before {{config}} is written")
        self.prepare = self.fill_all(fields["prepare"])
        self.env = {key: self.fill(value) for key, value in fields["env"].items()}
        if not any(self.data in text for text in [*self.args, *self.env.values()]):
            raise SystemExit(f"{path}: args or env must pass {{dataDir}} or {{config}}, or the app opens its real profile")
        self.root_rules = [{"argument": self.fill(rule.get("argument", "")), "path": rule.get("path", "")}
                           for rule in fields["roots"]]
        with open(os.path.join(self.app, "Contents", "Info.plist"), "rb") as file:
            info = plistlib.load(file)
        self.bundle_id = info["CFBundleIdentifier"]
        self.version = info.get("CFBundleShortVersionString", "?")
        self.executable = os.path.join(self.app, "Contents", "MacOS", info["CFBundleExecutable"])

    def fill(self, text):
        return text.replace("{dataDir}", self.data).replace("{config}", self.config_path)

    def fill_all(self, arguments):
        return [filled for text in arguments for filled in (self.urls if text == "{urls}" else [self.fill(text)])]

    def write_config(self):
        os.makedirs(self.data, exist_ok=True)
        if self.prepare:
            done = subprocess.run(self.prepare, cwd=REPO, capture_output=True, text=True)
            if done.returncode:
                raise Failed(f"prepare: {done.stderr.strip()[-300:]}")
        if self.config is None:
            return
        services = [{"id": name, "name": name.upper(), "url": url} for name, url in zip(self.services, self.urls)]
        with open(self.config_path, "w") as file:
            json.dump({"dataDir": self.data, "log": self.log, "policy": "active", "services": services, **self.config}, file, indent=2)

    def events(self):
        """Complete lines of the app's own log."""
        if not os.path.exists(self.log):
            return []
        with open(self.log) as file:
            return [json.loads(line) for line in file if line.endswith("\n") and line.strip()]


class App:
    """A copy started here. It is only ever stopped by the pid and start time seen at launch."""

    def __init__(self, probe, target):
        self.probe = probe
        self.target = target
        self.main = None
        self.launched = None
        self.launched_wall = None
        self.before = set()
        self.seen = {}

    def processes(self):
        """`arguments` of each names the root rules it matches, and one more number if its command line holds the data folder."""
        return self.probe.call("processes", arguments=[*(rule["argument"] for rule in self.target.root_rules), self.target.data])

    def started(self, processes):
        return [p for p in processes if p["path"] == self.target.executable and identity(p) not in self.before and p["ppid"] == 1]

    def launch(self):
        self.target.write_config()
        self.before = {identity(p) for p in self.processes()}
        env = [part for key, value in self.target.env.items() for part in ("--env", f"{key}={value}")]
        self.launched_wall = time.time()
        self.launched = uptime_ns()
        opened = subprocess.run(["open", "-n", *env, self.target.app, "--args", *self.target.args], capture_output=True, text=True)
        if opened.returncode:
            raise Failed(f"open: {opened.stderr.strip()}")
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            started = self.started(self.processes())
            if len(started) == 1:
                self.main = started[0]
                return
            if len(started) > 1:
                raise Failed("more than one copy started")
            time.sleep(0.02)
        raise Failed("the app did not start")

    def roots(self, processes):
        found = [self.main["pid"]] if any(identity(p) == identity(self.main) for p in processes) else []
        for index, rule in enumerate(self.target.root_rules):
            found += [p["pid"] for p in processes
                      if p["mine"] and p["start"] >= self.launched_wall - 1 and re.search(rule["path"], p["path"])
                      and (not rule["argument"] or index in p["arguments"])]
        return found

    def members(self, processes=None):
        processes = processes if processes is not None else self.processes()
        roots = self.roots(processes)
        if self.main["pid"] not in roots:
            raise Failed("the app exited")
        found = members(processes, roots)
        self.seen.update((identity(p), p) for p in found)
        return found

    def quit(self):
        """Ask politely, then kill what is left. Returns the paths that had to be killed."""
        if not self.launched:
            return []
        processes = self.processes()
        if self.main:
            roots = self.roots(processes)
        else:
            # The launch failed. Only the data folder on its command line proves that a copy is ours and not the owner's.
            roots = [p["pid"] for p in self.started(processes) if len(self.target.root_rules) in p["arguments"]]
        self.seen.update((identity(p), p) for p in members(processes, roots))
        for pid in roots:
            os.kill(pid, signal.SIGTERM)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            left = [p for p in self.processes() if identity(p) in self.seen]
            if not left:
                return []
            time.sleep(0.1)
        for process in left:
            try:
                os.kill(process["pid"], signal.SIGKILL)
            except ProcessLookupError:
                pass
        return [process["path"] for process in left]
