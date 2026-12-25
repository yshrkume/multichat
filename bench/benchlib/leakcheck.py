"""Look for processes that belong to an app but that membership.py does not count.

The independent evidence is time: a process that appears after the launch and goes away after the quit was there
for the app. Windows without a launch show what appears and goes away anyway.
"""
import os
import time
from collections import Counter

from .errors import Failed
from .membership import descendants, identity
from .target import App


def collect(probe, session, seconds, seen, members_of=None):
    """Every process seen during the wait, and those that the app counted."""
    counted, by_parent = {}, {}
    deadline = time.monotonic() + seconds
    while True:
        session.check(probe)
        processes = probe.call("processes")
        for process in processes:
            if identity(process) not in seen:
                seen[identity(process)] = {**process, "owner": owner(process, processes)}
        if members_of:
            counted.update((identity(p), p) for p in members_of.members(processes))
            by_parent.update((identity(p), p) for p in descendants(processes, members_of.roots(processes)))
        if time.monotonic() >= deadline:
            return counted, by_parent
        time.sleep(0.5)


def names(processes):
    return dict(Counter(os.path.basename(p["path"]) for p in processes).most_common())


def owner(process, processes):
    """Name of the app that macOS holds responsible."""
    return next((os.path.basename(p["path"]) for p in processes if p["pid"] == process["responsible"]), "exited")


def one_round(probe, target, mock, seconds, session, quit_seconds=10):
    before = {identity(p) for p in probe.call("processes")}
    seen = {}
    collect(probe, session, seconds, seen)
    busy = [p for key, p in seen.items() if key not in before]
    busy_names, busy_owners = {p["path"] for p in busy}, {p["owner"] for p in busy}

    before = {identity(p) for p in probe.call("processes")}
    seen = {}
    app = App(probe, target)
    try:
        app.launch()
        counted, by_parent = collect(probe, session, seconds / 2, seen, app)
        if mock:
            pages = {name: len(state["clients"]) for name, state in mock.state().items()}
            if set(pages.values()) != {1}:
                raise Failed(f"not every page is open once: {pages}")
            mock.request("/api/send?service=all")
        for key in target.keys:
            probe.call("key", key=key, pid=app.main["pid"])
        more, more_by_parent = collect(probe, session, seconds / 2, seen, app)
        counted.update(more)
        by_parent.update(more_by_parent)
        running = probe.call("processes")
        if mock:
            mock.request("/api/reset?service=all")
    finally:
        killed = app.quit()
    time.sleep(quit_seconds)
    left = probe.call("processes")
    alive = {identity(p) for p in left}

    uncounted = [{"name": os.path.basename(p["path"]), "owner": p["owner"], "gone_after_quit": key not in alive,
                  "also_without_launch": p["path"] in busy_names or p["owner"] in busy_owners}
                 for key, p in seen.items() if key not in before and key not in counted]
    helpers = [p for p in running if identity(p) not in counted and ("com.apple.WebKit." in p["path"] or " Helper" in p["path"])]
    return {
        "counted": names(counted.values()),
        "found_only_by_responsible": names(p for key, p in counted.items() if key not in by_parent),
        "started_before_launch": [p["path"] for key, p in counted.items() if key in before],
        "uncounted": uncounted,
        "suspects": [u for u in uncounted if u["gone_after_quit"] and not u["also_without_launch"]],
        "helpers_of_other_apps": dict(Counter(f"{owner(p, running)}: {os.path.basename(p['path'])}" for p in helpers)),
        "alive_after_quit": [p["path"] for key, p in counted.items() if key in alive],
        "killed": killed,
    }


def summary(found):
    def line(title, counts):
        return f"{title}: " + (", ".join(f"{name} x{count}" for name, count in counts.items()) or "none")

    background = Counter(f"{u['name']} ({u['owner']})" for u in found["uncounted"] if u not in found["suspects"])
    lines = [line("counted", found["counted"]), line("  only by responsible pid", found["found_only_by_responsible"]),
             line("suspects", Counter(f"{u['name']} ({u['owner']})" for u in found["suspects"])),
             line("new but not the app's", background), line("helpers of other apps, not counted", found["helpers_of_other_apps"])]
    if "neighbour" in found:
        lines.append(line("second copy, counted apart", found["neighbour"]))
    return "\n".join(lines)
