"""What the other processes did to the CPU during a run. A busy machine must not pass for a slow app."""
import os
import subprocess
import time

WINDOW = 10
LIMIT = 50


def cpu_seconds():
    """CPU time of every process so far, by pid and name. ps is setuid root, so root's processes count too."""
    times = {}
    for line in subprocess.check_output(["ps", "-Axo", "pid=,time=,comm="], text=True, errors="replace").splitlines():
        pid, clock, path = line.split(None, 2)
        minutes, seconds = clock.rsplit(":", 1)
        hours, _, minutes = minutes.rpartition(":")
        times[int(pid), os.path.basename(path)] = int(hours or 0) * 3600 + int(minutes) * 60 + float(seconds)
    return times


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

    def sample(self, now=False):
        """Called often; reads the processes only once per WINDOW."""
        if now or not self.samples or time.monotonic() - self.samples[-1][0] >= WINDOW:
            self.samples.append((time.monotonic(), cpu_seconds()))
