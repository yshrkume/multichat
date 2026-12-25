"""One run of one app: launch, switch, idle, memory, notifications, quit. Every step yields a number or a reason."""
import contextlib
import json
import os
import random
import re
import subprocess
import time
from datetime import datetime

from . import pins, screen, windows
from .errors import Failed
from .load import LIMIT, Load, peaks
from .membership import descendants, identity
from .probe import Probe, uptime_ns
from .services import COLORS
from .session import Unusable, UserActive
from .stats import percentile
from .target import App

PALETTE = [list(color) for color in COLORS.values()]
SWITCH_TIMEOUT = 3.0
SETTLE_AFTER_SWITCH = 0.6
MIB = 1 << 20
NOTIFICATION_TIMEOUT = 10
# The first two come within a millisecond of each other. Chrome causes only "Added", which macOS drops from the log after some minutes.
LOG_VERBS = {"Adding new request, remove notifications similar to:": "accepted", "Added request": "accepted", "Delivering": "delivered"}
TICK_MS = 125 / 3 / 1e6  # mach time on Apple Silicon


class Recorder:
    def __init__(self, path, **common):
        self.file = open(path, "a", buffering=1)
        self.common = common

    def quietly(self, metric, **fields):
        row = {"t": round(time.time() * 1000), **self.common, "metric": metric, **fields}
        self.file.write(json.dumps(row, ensure_ascii=False) + "\n")

    def write(self, metric, **fields):
        self.quietly(metric, **fields)
        shown = {k: v for k, v in fields.items() if k in ("value", "error", "p50", "p95", "failures")}
        print(f"{self.common.get('target', '')} {metric} {json.dumps(shown, ensure_ascii=False)}", flush=True)


class Run:
    def __init__(self, probe, target, recorder, mock, session):
        self.probe = probe
        self.target = target
        self.recorder = recorder
        self.mock = mock
        self.session = session
        self.app = App(probe, target)
        self.load = Load()
        self.display = probe.call("display")
        self.region = None
        self.placed = None
        self.blocked = set()

    @contextlib.contextmanager
    def noticing_strangers(self):
        """Notes what kept the app from being seen, unless it was the app itself."""
        try:
            yield
        except Unusable as error:
            self.blocked.add(str(error))
            raise
        except windows.Hidden as error:
            if error.window["pid"] not in {pid for pid, _ in self.app.seen}:
                self.blocked.add(error.window["owner"])
            raise

    def check_session(self):
        with self.noticing_strangers():
            self.session.check(self.probe)
        self.load.sample()

    def watch(self, region, keep):
        self.region = region
        self.probe.call("watch", region=region, colors=PALETTE, minimum_band=400, keep=keep)

    def events(self, name):
        """What the app logged since this launch. The log may hold earlier runs."""
        return [e for e in self.target.events() if e["event"] == name and e["t"] >= self.app.launched_wall * 1000]

    # Launch

    def color(self, index):
        return list(COLORS).index(self.target.services[index])

    def launch(self):
        """From `open` to the first frame that shows the first service."""
        with self.noticing_strangers():
            windows.check_clear([w for w in self.probe.call("windows") if w["layer"] > 0], self.target.window or windows.always_covered(self.display))
        self.watch(self.whole_display(), 60 * self.target.startup_seconds)
        time.sleep(0.3)
        frames = self.probe.call("frames", since=0)["frames"]
        if frames and frames[-1]["band"]:
            raise Failed("a service was on screen before the launch")
        self.app.launch()
        if self.target.detect == "body":
            time.sleep(self.target.startup_seconds)
            self.check_session()
            report = self.probe.call("frames", since=self.app.launched, body=self.body_rect(self.window_rect()))
            return screen.switch_by_body(report, self.app.launched)
        deadline = time.monotonic() + self.target.startup_seconds
        while time.monotonic() < deadline:
            frame = screen.shown_at(self.probe.call("frames", since=self.app.launched), self.color(0))
            if frame:
                return screen.milliseconds(self.app.launched, frame["displayed"])
            self.check_session()
            time.sleep(0.05)
        raise Failed("the first service never appeared")

    def wait_loaded(self):
        """Until every mock service is open exactly once."""
        if not self.mock or not self.target.wait_loaded:
            return
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            self.check_session()
            state = self.mock.state()
            counts = {name: len(state[name]["clients"]) for name in self.target.services}
            if any(count > 1 for count in counts.values()):
                raise Failed(f"a service was opened twice: {counts}")
            if all(counts.values()):
                return
            time.sleep(0.2)
        raise Failed(f"not every service loaded: {counts}")

    # Windows and keys

    def whole_display(self):
        return [0, 0, self.display["width"], self.display["height"]]

    def pids(self):
        return {p["pid"] for p in self.app.members()}

    def window_rect(self):
        return windows.main_window(self.probe.call("windows"), self.pids(), self.placed)["rect"]

    def look(self):
        windows.check_view(self.probe.call("windows"), self.pids(), self.placed)

    def check_view(self):
        with self.noticing_strangers():
            self.look()

    def body_rect(self, window):
        top, left, right, bottom = self.target.body
        x, y, width, height = window
        return [x + left, y + top, width - left - right, height - top - bottom]

    def bring_to_front(self):
        for _ in range(20):
            with contextlib.suppress(Failed):
                return self.look()
            self.probe.call("activate", pid=self.app.main["pid"])
            time.sleep(0.1)
        self.check_view()

    def watch_window(self):
        self.probe.call("unwatch")
        self.placed = None
        if self.target.window:
            self.probe.call("place", pid=self.app.main["pid"], rect=self.target.window)
            time.sleep(0.5)
        x, y, width, height = found = self.window_rect()
        if self.target.window and any(abs(a - b) > 2 for a, b in zip(found, self.target.window)):
            raise Failed(f"the window is {found}, not {self.target.window}")
        self.placed = found
        width, height = min(width, self.display["width"] - x), min(height, self.display["height"] - y)
        self.watch([x, y, width, height], 600)
        time.sleep(0.3)

    def press(self, index):
        receiver = {"pid": self.app.main["pid"]} if self.target.key_delivery == "pid" else {}
        posted = self.probe.call("key", key=self.target.keys[index], **receiver)
        if not receiver:
            self.session.sent_key()
        return posted

    # Switching

    def switch(self, index, timeout=SWITCH_TIMEOUT):
        """Press one shortcut and time the service it shows, with nothing over the window before or after."""
        self.check_session()
        self.bring_to_front()
        try:
            result = self.timed_switch(index, timeout)
        except Failed:
            self.check_view()  # A covered window is the better reason.
            raise
        self.check_view()
        return result

    def timed_switch(self, index, timeout):
        """Returns every way of reading the same frames."""
        time.sleep(random.uniform(0, 1 / 60))
        since = self.press(index)
        if self.target.detect == "body":
            time.sleep(self.target.body_seconds)
            report = self.probe.call("frames", since=since, body=self.body_rect(self.region))
            return {"value": screen.switch_by_body(report, since), "changed": report["changed"]}
        color = self.color(index)
        deadline = time.monotonic() + timeout
        report = {"frames": []}
        while time.monotonic() < deadline and not screen.shown_at(report, color):
            time.sleep(0.01)
            report = self.probe.call("frames", since=since)
        if not screen.shown_at(report, color):
            screen.switch_by_band(report, since, color)
        time.sleep(SETTLE_AFTER_SWITCH)
        x, y, width, height = screen.shown_at(report, color)["band"]["rect"]
        below = [x, y + height, width, self.region[1] + self.region[3] - y - height]
        report = self.probe.call("frames", since=since, body=below)
        result = {"value": screen.switch_by_band(report, since, color), "blank_ms": screen.blank_ms(report, color),
                  "band": [x, y, width, height], "posted_wall": time.time() * 1000 - (uptime_ns() - since) / 1e6}
        frame = screen.shown_at(report, color)
        result["arrived_ms"] = screen.milliseconds(since, frame["arrived"])
        result["off_refresh_ms"] = screen.off_refresh_ms(frame, report["refresh"])
        # When the app logs the shortcut, this splits the latency into input and everything after it.
        pressed = [e["t"] for e in self.events("switch") if e["t"] >= result["posted_wall"] - 1]
        result["input_ms"] = pressed[0] - result["posted_wall"] if pressed else None
        try:
            result["body_ms"] = screen.switch_by_body(report, since)
        except Failed as error:
            result["body_error"] = str(error)
        return result

    def switches(self, count):
        self.watch_window()
        order = [*range(1, len(self.target.services)), 0]
        for index in order * 2:
            self.switch(index, timeout=30)
        sequence = random.Random(1)
        current, good, failures = 0, [], 0
        for number in range(count):
            following = sequence.choice([i for i in range(len(self.target.services)) if i != current])
            fields = {"number": number, "from": self.target.services[current], "to": self.target.services[following]}
            current = following
            try:
                sample = self.switch(following)
                good.append(sample["value"])
                self.recorder.quietly("switch_sample", **fields, **sample)
            except UserActive:
                raise
            except Failed as error:
                failures += 1
                self.recorder.write("switch_sample", **fields, error=str(error))
        self.recorder.write("switch_ms", p50=percentile(good, 50, failures), p95=percentile(good, 95, failures),
                            n=count, failures=failures)
        self.press(0)
        self.probe.call("unwatch")

    # CPU and memory

    def pause(self, seconds):
        for _ in range(int(seconds)):
            self.check_session()
            self.check_view()
            time.sleep(1)

    def idle_cpu(self, seconds):
        """CPU time of every member over the wait, as a percentage of one core."""
        first, last = {}, {}
        start = uptime_ns()
        gone = set()
        while True:
            self.check_session()
            self.check_view()
            members = self.app.members()
            unreadable = [p["path"] for p in members if p["cpu_ns"] is None]
            if unreadable:
                raise Failed(f"no CPU time for {unreadable}")
            opening = not first
            for process in members:
                key = identity(process)
                first.setdefault(key, process["cpu_ns"] if opening else 0)
                last[key] = process["cpu_ns"]
            gone = set(last) - {identity(p) for p in members}
            elapsed = (uptime_ns() - start) / 1e9
            if elapsed >= seconds:
                break
            time.sleep(min(1, seconds - elapsed + 0.01))
        busy = sum(last[key] - first[key] for key in last) / 1e9
        self.recorder.write("idle_cpu_percent", value=round(100 * busy / elapsed, 2), seconds=round(elapsed, 1), exited=len(gone))

    def memory(self):
        """Sum of physical footprints, checked against /usr/bin/footprint."""
        for attempt in range(3):
            try:
                row = self.read_memory()
                break
            except Failed:
                # A short-lived helper can exit between the two readings.
                if attempt == 2:
                    raise
                time.sleep(1)
        self.check_view()
        if self.mock:
            row["pages"] = sum(len(s["clients"]) for s in self.mock.state().values())
        self.recorder.write("memory_mib", **row)

    def read_memory(self):
        processes = self.app.processes()
        members = self.app.members(processes)
        unreadable = [p["path"] for p in members if p["footprint"] is None]
        if unreadable:
            raise Failed(f"no footprint for {unreadable}")
        by_parent = {p["pid"] for p in descendants(processes, self.app.roots(processes))}
        return {
            "value": round(sum(p["footprint"] for p in members) / MIB, 1),
            "processes": [{"pid": p["pid"], "name": os.path.basename(p["path"]), "mib": round(p["footprint"] / MIB, 1),
                           "found_by": "parent" if p["pid"] in by_parent else "responsible"} for p in members],
            "footprint_tool": footprint_tool([p["pid"] for p in members]),
        }

    # Notifications

    def notifications(self, count):
        """One message at a time. The next waits until macOS delivered the last, so each notification has one possible cause."""
        if not self.mock:
            raise Failed("notifications need the mock services")
        latencies, missing, repeated = [], 0, 0
        for number in range(count):
            self.check_view()
            name = self.target.services[number % len(self.target.services)]
            message = self.mock.request(f"/api/send?service={name}")["sent"][0]
            if not message["clients"]:
                missing += 1
                self.recorder.write("notification_sample", service=name, id=message["id"], pages=0, error="no page was open to receive it")
                continue
            times = self.wait_for_notification(message)
            by_app = [e["t"] for e in self.events("notification") if e["service"] == name and e["tag"] == str(message["id"])]
            sample = {"service": name, "id": message["id"], "value": elapsed_ms(message, times["accepted"]),
                      "delivered_ms": elapsed_ms(message, times["delivered"]), "app_ms": elapsed_ms(message, by_app), "pages": len(message["clients"])}
            repeated += len(times["delivered"]) > 1
            if times["accepted"] and times["delivered"]:
                latencies.append(sample["value"])
                self.recorder.quietly("notification_sample", **sample)
            else:
                missing += 1
                self.recorder.write("notification_sample", **sample, error=f"macOS logged no delivery within {NOTIFICATION_TIMEOUT} s")
        self.check_view()
        self.recorder.write("notification_ms", p50=percentile(latencies, 50, missing), p95=percentile(latencies, 95, missing),
                            n=count, failures=missing, repeated=repeated)
        self.mock.request("/api/reset?service=all")

    def wait_for_notification(self, message):
        """The times at which macOS accepted and delivered it. One that belongs to an earlier message came before the page got this one."""
        deadline = time.monotonic() + NOTIFICATION_TIMEOUT
        while True:
            self.check_session()
            time.sleep(0.5)
            received = [r["page_t"] for r in self.mock.rows("received") if (r["service"], r["id"]) == (message["service"], message["id"])]
            log = system_notifications(self.target.bundle_id, self.mock.port, message["t"]) if received else {"accepted": [], "delivered": []}
            times = {kind: [t for t in found if t >= received[0]] for kind, found in log.items()}
            if times["delivered"] or time.monotonic() > deadline:
                return times


def elapsed_ms(message, times):
    return round(times[0] - message["t"], 1) if times else None


def footprint_tool(pids):
    """What /usr/bin/footprint says: each process alone, and all together with shared memory counted once."""
    command = ["/usr/bin/footprint", "--noCategories", "-f", "bytes", *(part for pid in pids for part in ("-p", str(pid)))]
    text = subprocess.run(command, capture_output=True, text=True).stdout
    single = [int(n) for n in re.findall(r"^\s+phys_footprint: (\d+) B", text, re.MULTILINE)]
    if len(single) != len(pids):
        raise Failed(f"footprint answered for {len(single)} of {len(pids)} processes")
    together = sum(single) if len(pids) == 1 else int(re.search(r"^Summary Footprint: (\d+) B", text, re.MULTILINE)[1])
    return {"sum_mib": round(sum(single) / MIB, 1), "together_mib": round(together / MIB, 1)}


def system_notifications(bundle_id, port, since):
    """Unix milliseconds at which macOS accepted and delivered this app's notifications, from usernoted's log.

    Chromium puts the page's origin in the request, which tells a test copy of Chrome from the owner's.
    """
    records = " OR ".join(f'eventMessage BEGINSWITH "{verb} <NotificationRecord app:\\"{bundle_id}\\""' for verb in LOG_VERBS)
    predicate = (f'process == "usernoted" AND ({records}) AND '
                 f'(NOT eventMessage CONTAINS "#http" OR eventMessage CONTAINS ".localhost:{port}")')
    begin = datetime.fromtimestamp(since / 1000 - 1).strftime("%Y-%m-%d %H:%M:%S")
    text = subprocess.run(["/usr/bin/log", "show", "--info", "--start", begin, "--style", "ndjson", "--predicate", predicate],
                          capture_output=True, text=True, check=True).stdout
    return notification_times(text, time.time() * 1000 - time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW) / 1e6)


def notification_times(text, boot):
    """`boot` is the Unix time in ms at tick zero. The log prints a clock that drifts from the system's by 10 ms and more; its ticks do not."""
    found = {kind: [] for kind in LOG_VERBS.values()}
    for row in (json.loads(line) for line in text.splitlines() if '"eventMessage"' in line):
        kind = next(kind for verb, kind in LOG_VERBS.items() if row["eventMessage"].startswith(verb))
        found[kind].append(boot + row["machTimestamp"] * TICK_MS)
    return {kind: sorted(times) for kind, times in found.items()}


def measure(probe, target, recorder, mock, options, session):
    """The whole sequence. A step that fails leaves a reason, and the app is stopped whatever happens."""
    run = Run(probe, target, recorder, mock, session)
    steps = {
        "switch_ms": lambda: run.switches(options.switches),
        "idle_cpu_percent": lambda: (run.pause(options.settle), run.idle_cpu(options.idle)),
        "memory_mib": run.memory,
        "notification_ms": lambda: run.notifications(options.notifications),
    }
    pending = wanted(options)
    touched = finished = False
    try:
        run.check_session()
        if mock and target.message_delay_ms:
            mock.request(f"/api/delay?service=all&ws_ms={target.message_delay_ms}")
        value = round(run.launch(), 1)
        started = [e["t"] - run.app.launched_wall * 1000 for e in run.events("launched")]
        # The window can be drawn a moment before macOS moves it to the front.
        time.sleep(0.5)
        try:
            run.check_view()
            recorder.write("startup_ms", value=value, until_app_code_ms=round(started[0], 1) if started else None)
        except Failed as error:
            recorder.write("startup_ms", error=str(error))
        pending.pop(0)
        run.wait_loaded()
        if mock:
            recorder.write("pages", loaded=[{k: row.get(k) for k in ("service", "agent", "width", "height", "nodes", "heap_mb")}
                                            for row in mock.rows("loaded")])
        while pending:
            try:
                run.bring_to_front()
                steps[pending[0]]()
            except UserActive:
                raise
            except Failed as error:
                recorder.write(pending[0], error=str(error))
            pending.pop(0)
        finished = True
    except Failed as error:
        touched = isinstance(error, UserActive)
        for name in pending:
            recorder.write(name, error=str(error))
        finished = True
    finally:
        # Without the probe, every step failed for a reason that has nothing to do with the app.
        finished = finished and probe.process.poll() is None
        with contextlib.suppress(Failed):
            probe.call("unwatch")
        run.load.sample(now=True)
        # A new probe, because a dead one is among the reasons to be here.
        with Probe() as run.app.probe:
            recorder.write("quit", killed=run.app.quit())
        # After quit, which finds the processes of an app that failed before its first step.
        busiest = peaks(run.load.samples, excluded={pid for pid, _ in run.app.seen})
        noisy = [{**p, "parents": run.load.ancestors(p["pid"])} for p in busiest if p["percent"] >= LIMIT]
        recorder.write("load", busiest=busiest[:10], noisy=noisy, touched=touched, finished=finished,
                       blocked=sorted(run.blocked), load=os.getloadavg())


def wanted(options):
    """The metrics of one run, in order. Each gets exactly one value or one error."""
    asked = {"switch_ms": options.switches, "idle_cpu_percent": options.idle, "memory_mib": 1, "notification_ms": options.notifications}
    return ["startup_ms", *(name for name, amount in asked.items() if amount)]


def describe(target, recorder, settings):
    recorder.write("run", settings=settings, app=target.app, app_sha256=pins.check(target.app), app_version=target.version, bundle_id=target.bundle_id, load=os.getloadavg(), macos=macos_version(),
                   services=target.services, urls=target.urls, config=target.config)


def macos_version():
    return subprocess.check_output(["sw_vers", "-productVersion"], text=True).strip()
