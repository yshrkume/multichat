"""One fresh profile and launch under machine-lock measure. No images or account data are saved."""
import itertools
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time

from benchlib import screen, windows
from benchlib.membership import identity, members
from benchlib.probe import Probe, uptime_ns
from benchlib.session import Session
from benchlib.stats import percentile

COLORS = [rgb for rgb in itertools.product((45, 130, 215), repeat=3) if len(set(rgb)) > 1]


def reply(app):
    for line in app.stdout:
        if line.startswith("DAILY "):
            return json.loads(line[6:])
    raise RuntimeError("verification app exited early")


def visible(probe, since, color):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        time.sleep(0.02)
        report = probe.call("frames", since=since)
        if screen.shown_at(report, color):
            return round(screen.switch_by_band(report, since, color), 2)
    seen = {screen.band_color(f) for f in report["frames"]}
    raise RuntimeError(f"missing frame for color {color}, saw {seen}")


def snapshot(probe, app, pids):
    processes = probe.call("processes")
    group = members(processes, {app.pid})
    ids = {p["pid"] for p in group}
    bundle = app.args[0].split("/Contents/MacOS/")[0] + "/"
    assert {app.pid, *pids} <= ids
    assert all(p["pid"] in ids for p in processes if p["path"].startswith(bundle))
    return {
        "time": uptime_ns(),
        "cpu": {identity(p): p["cpu_ns"] for p in group},
        "memory": {p["pid"]: p["footprint"] for p in group},
    }


def cpu(start, end):
    assert start["cpu"].keys() == end["cpu"].keys(), "process set changed"
    return round(100 * (sum(end["cpu"].values()) - sum(start["cpu"].values())) /
                 (end["time"] - start["time"]), 3)


def measure(probe, session, app, launched, count, log):
    startup = visible(probe, launched, 0)
    ready = reply(app)
    pids = ready["pids"]
    colors = list(range(count))
    latencies = []
    rounds = []
    current = 0

    def switch():
        nonlocal current
        session.check(probe)
        windows.check_view(probe.call("windows"), {app.pid})
        current = (current + 1) % count
        colors[current] = (colors[current] + count) % (2 * count)
        color = colors[current]
        print(json.dumps(dict(index=current, color=color)), file=app.stdin, flush=True)
        result = reply(app)
        request = json.dumps(dict(index=(current - 1) % count))
        since = uptime_ns()
        print(request, file=app.stdin, flush=True)
        result["ms"] = visible(probe, since, color)
        time.sleep(0.08)
        windows.check_view(probe.call("windows"), {app.pid})
        return result

    for _ in range(count):
        switch()
    while len(latencies) < 30:
        # One sweep visits each hidden page at most once, after its real 10 s trim deadline.
        time.sleep(0.5)
        idle = snapshot(probe, app, pids)
        for _ in range(8):
            time.sleep(1)
            session.check(probe)
        before = snapshot(probe, app, pids)
        time.sleep(3)
        start = snapshot(probe, app, pids)
        burst = [switch() for _ in range(min(count - 1, 30 - len(latencies)))]
        end = snapshot(probe, app, pids)
        row = dict(idle=cpu(idle, before), active=cpu(start, end),
                   beforeMiB=sum(before["memory"].values()) >> 20,
                   afterMiB=sum(start["memory"].values()) >> 20,
                   pagesMiB=[start["memory"][pid] >> 20 for pid in pids], switches=burst)
        rounds.append(row)
        latencies.extend(item["ms"] for item in burst)
        print(json.dumps(row), file=log, flush=True)
    return dict(startup=startup, timerOverride=ready["timerOverride"],
                trimmed=sum(item["trimmed"] for row in rounds for item in row["switches"]),
                **{f"p{n}": percentile(latencies, n) for n in (50, 95, 99)},
                **{k: statistics.median(r[k] for r in rounds) for k in ("idle", "active", "beforeMiB", "afterMiB")})


def main(tmp, out, size, policy):
    assert os.environ["MULTICHAT_LOCK"] == "measure"
    assert policy in ("current", "previous", "resident", "timers", "cache")
    binary = tmp + "/release/dist/Multichat Verify.app/Contents/MacOS/Multichat Verify"
    profile = Path(tempfile.mkdtemp(dir=tmp))
    (profile / "fixture.json").write_text(json.dumps(dict(colors=COLORS)))
    with Probe() as probe, open(Path(out) / f"{size}-{policy}.log", "a") as log:
        session = Session(probe)
        session.check(probe)
        print(json.dumps(probe.call("display")), file=log, flush=True)
        probe.call("watch", region=[380, 60, 620, 100], colors=COLORS, minimum_band=480, keep=150)
        time.sleep(0.3)
        launched = uptime_ns()
        with subprocess.Popen([binary, str(profile), policy, size], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True, stderr=log) as app:
            try:
                result = measure(probe, session, app, launched, int(size), log)
                app.stdin.close()
                if app.wait(timeout=8):
                    raise RuntimeError("failed to quit")
            finally:
                if app.poll() is None:
                    app.kill()
        probe.call("unwatch")
        print(size, policy, json.dumps(result), file=log)
        print(size, policy, json.dumps(result), flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
