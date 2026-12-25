"""What the other processes did to the CPU during a run. A busy machine must not pass for a slow app."""
import os
import subprocess
import time

WINDOW = 10
LIMIT = 50


def cpu_seconds(parents=None):
    """CPU time of every process so far, by pid and name. ps is setuid root, so root's processes count too."""
    times = {}
    for line in subprocess.check_output(["ps", "-Axo", "pid=,ppid=,time=,comm="], text=True, errors="replace").splitlines():
        pid, parent, clock, path = line.split(None, 3)
        minutes, seconds = clock.rsplit(":", 1)
        hours, _, minutes = minutes.rpartition(":")
        times[int(pid), os.path.basename(path)] = int(hours or 0) * 3600 + int(minutes) * 60 + float(seconds)
        if parents is not None:
            parents[int(pid)] = (int(parent), os.path.basename(path))
    return times


def busy_now():
    """The processes that keep a core busy at the moment. Takes 10 seconds."""
    samples = [(time.monotonic(), cpu_seconds())]
    time.sleep(WINDOW)
    samples.append((time.monotonic(), cpu_seconds()))
    return [p for p in peaks(samples) if p["percent"] >= LIMIT]


def peaks(samples, excluded=(), window=WINDOW):
    """Highest use of each process over any `window` seconds, in percent of one core, busiest first.

    `samples` is a list of (time, cpu_seconds()). One that starts later than the first sample is counted from zero.
    """
    highest = {}
    for end, (now, after) in enumerate(samples):
        start = max((i for i in range(end) if samples[i][0] <= now - window), default=None)
        if start is None:
            continue
        before, elapsed = samples[start][1], now - samples[start][0]
        for key, seconds in after.items():
            highest[key] = max(highest.get(key, 0), 100 * (seconds - before.get(key, 0)) / elapsed)
    found = [{"pid": pid, "name": name, "percent": round(percent, 1)} for (pid, name), percent in highest.items() if pid not in excluded]
    return sorted(found, key=lambda p: -p["percent"])


class Load:
    def __init__(self):
        self.samples = []
        self.parents = {}

    def sample(self, now=False):
        """Called often; reads the processes only once per WINDOW."""
        if now or not self.samples or time.monotonic() - self.samples[-1][0] >= WINDOW:
            self.samples.append((time.monotonic(), cpu_seconds(self.parents)))

    def ancestors(self, pid):
        """Names from the parent up to what launchd started. They tell our own work from the rest of the Mac's."""
        found = []
        pid = self.parents.get(pid, (0, ""))[0]
        while pid > 1 and pid in self.parents:
            parent, name = self.parents[pid]
            found.append(name)
            pid = parent
        return found
