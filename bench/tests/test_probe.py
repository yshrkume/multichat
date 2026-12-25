"""The parts of the probe that need no GUI session: process table, attribution, footprint."""
import os
import subprocess
import sys
import time
import unittest

from benchlib.errors import Failed
from benchlib.load import LIMIT, cpu_seconds, peaks
from benchlib.measure import MIB, footprint_tool
from benchlib.membership import members
from benchlib.probe import Probe

HOLD = "import os, sys; data = os.urandom(int(sys.argv[1]) << 20); print(len(data), flush=True); sys.stdin.read()"
PARENT = "import subprocess, sys; subprocess.run([sys.executable, '-c', sys.argv[1], sys.argv[2]])"


class ProbeTest(unittest.TestCase):
    def setUp(self):
        self.probe = Probe()
        self.addCleanup(self.probe.__exit__)

    def hold(self, *command):
        child = subprocess.Popen([sys.executable, "-c", *command], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.addCleanup(child.stdout.close)
        self.addCleanup(child.wait)
        self.addCleanup(child.stdin.close)
        child.stdout.readline()
        return child.pid

    def total(self, pid):
        found = members(self.probe.call("processes"), [pid])
        return sum(p["footprint"] for p in found) / MIB, [p["pid"] for p in found]

    def test_footprint_grows_by_what_was_allocated(self):
        small, _ = self.total(self.hold(HOLD, "1"))
        large, _ = self.total(self.hold(HOLD, "101"))
        self.assertAlmostEqual(large - small, 100, delta=3)

    def test_children_are_added_and_match_the_system_tool(self):
        total, pids = self.total(self.hold(PARENT, HOLD, "50"))
        self.assertEqual(len(pids), 2)
        self.assertGreater(total, 50)
        self.assertAlmostEqual(footprint_tool(pids)["sum_mib"], total, delta=1)

    def test_command_lines_are_matched_but_never_returned(self):
        pid = self.hold(HOLD, "1", "secret-marker")
        rows = self.probe.call("processes", arguments=["no-such-text", "secret-marker"])
        self.assertEqual(next(p for p in rows if p["pid"] == pid)["arguments"], [1])
        self.assertNotIn("secret-marker", str(rows))

    def test_sensor_errors_are_failures(self):
        for command, fields in (("frames", {"since": 0}), ("key", {"key": "cmd+?", "pid": os.getpid()}), ("nope", {})):
            with self.subTest(command), self.assertRaises(Failed):
                self.probe.call(command, **fields)
        self.assertTrue(self.probe.call("processes"))

    def test_dead_probe_is_a_failure(self):
        self.probe.process.kill()
        self.probe.process.wait()
        for _ in range(2):
            with self.assertRaises(Failed):
                self.probe.call("processes")


    def test_cpu_time_is_in_nanoseconds(self):
        child = subprocess.Popen([sys.executable, "-c", "while True: pass"])
        self.addCleanup(child.wait)
        self.addCleanup(child.kill)
        time.sleep(1)
        ours = next(p["cpu_ns"] for p in self.probe.call("processes") if p["pid"] == child.pid) / 1e9
        by_ps = next(seconds for (pid, _), seconds in cpu_seconds().items() if pid == child.pid)
        self.assertGreater(by_ps, 0.3)
        self.assertAlmostEqual(ours, by_ps, delta=0.1)


class LoadTest(unittest.TestCase):
    def test_a_busy_process_is_found_and_an_idle_one_is_not(self):
        started = [subprocess.Popen([sys.executable, "-c", code]) for code in ("while True: pass", "import time; time.sleep(60)")]
        for child in started:
            self.addCleanup(child.wait)
            self.addCleanup(child.kill)
        samples = []
        for _ in range(2):
            samples.append((time.monotonic(), cpu_seconds()))
            time.sleep(2)
        percents = {p["pid"]: p["percent"] for p in peaks(samples, window=1)}
        busy, idle = (percents[child.pid] for child in started)
        self.assertGreater(busy, LIMIT)
        self.assertLess(idle, 10)


if __name__ == "__main__":
    unittest.main()
