import unittest

from benchlib import report, screen
from benchlib.errors import Failed
from benchlib.membership import members
from benchlib.stats import percentile


def process(pid, ppid, responsible=None, path="x"):
    return {"pid": pid, "ppid": ppid, "responsible": responsible or pid, "path": path, "start": pid}


class MembershipTest(unittest.TestCase):
    def pids(self, processes, *roots):
        return sorted(p["pid"] for p in members(processes, roots))

    def test_webkit_helpers_are_children_of_launchd(self):
        table = [process(1, 0), process(100, 1), process(101, 1, 100), process(102, 1, 100),
                 process(200, 1), process(201, 1, 200)]
        self.assertEqual(self.pids(table, 100), [100, 101, 102])
        self.assertEqual(self.pids(table, 200), [200, 201])

    def test_chromium_helpers_and_detached_crash_handler(self):
        table = [process(1, 0), process(100, 1), process(110, 100, 100), process(111, 110, 100), process(120, 1, 100)]
        self.assertEqual(self.pids(table, 100), [100, 110, 111, 120])

    def test_child_that_answers_for_itself_and_its_helpers(self):
        table = [process(100, 1), process(110, 100, 110), process(130, 1, 110)]
        self.assertEqual(self.pids(table, 100), [100, 110, 130])

    def test_several_roots_and_a_dead_one(self):
        table = [process(100, 1), process(101, 1, 100), process(300, 1), process(301, 300, 300), process(400, 1)]
        self.assertEqual(self.pids(table, 100, 300), [100, 101, 300, 301])
        self.assertEqual(self.pids(table, 999), [])


class PercentileTest(unittest.TestCase):
    def test_nearest_rank(self):
        self.assertEqual(percentile(range(1, 101), 50), 50)
        self.assertEqual(percentile(range(1, 101), 95), 95)
        self.assertEqual(percentile([7], 95), 7)

    def test_failures_rank_slowest_and_can_leave_no_number(self):
        self.assertEqual(percentile([10] * 95, 95, failures=5), 10)
        self.assertIsNone(percentile([10] * 94, 95, failures=6))
        self.assertEqual(percentile([10] * 94, 50, failures=6), 10)
        self.assertIsNone(percentile([], 50))


def frame(at_ms, color=None, progress=0.0):
    band = None if color is None else {"color": color, "rect": [0, 0, 1280, 24]}
    return {"displayed": round(at_ms * 1e6), "arrived": 0, "band": band, "progress": progress}


class SwitchTest(unittest.TestCase):
    def test_band_counts_from_the_first_frame_in_the_new_colour(self):
        report = {"before": frame(0, 0), "frames": [frame(20, 0), frame(37), frame(53, 2), frame(70, 2)]}
        self.assertAlmostEqual(screen.switch_by_band(report, 10e6, 2), 43)
        self.assertAlmostEqual(screen.blank_ms(report, 2), 16)

    def test_no_number_without_a_real_switch(self):
        cases = {
            "nothing happened": {"before": frame(0, 0), "frames": []},
            "still the old service": {"before": frame(0, 0), "frames": [frame(20, 0)]},
            "another service": {"before": frame(0, 0), "frames": [frame(20, 3)]},
            "already shown": {"before": frame(0, 2), "frames": [frame(20, 2)]},
            "shown and lost": {"before": frame(0, 0), "frames": [frame(20, 2), frame(40, 0)]},
        }
        for name, report in cases.items():
            with self.subTest(name), self.assertRaises(Failed):
                screen.switch_by_band(report, 0, 2)

    def test_body_ignores_a_blank_frame_before_the_content(self):
        report = {"before": frame(0), "changed": 0.4, "frames": [frame(20, progress=0.3), frame(60, progress=0.95), frame(80, progress=1)]}
        self.assertAlmostEqual(screen.switch_by_body(report, 0), 60)

    def test_body_that_does_not_change_is_a_failure(self):
        for report in ({"before": frame(0), "frames": []},
                       {"before": frame(0), "changed": 0.001, "frames": [frame(20, progress=1)]},
                       {"before": None, "frames": [frame(20)]}):
            with self.assertRaises(Failed):
                screen.switch_by_body(report, 0)


class ReportTest(unittest.TestCase):
    def rows(self, metric, *rows):
        return [{"target": "a", "round": 0, "metric": metric, **row} for row in rows]

    def line(self, records, title):
        return next(line for line in report.table(records).splitlines() if line.startswith(f"| {title}"))

    def test_failed_runs_are_counted_next_to_the_median(self):
        rows = self.rows("memory_mib", {"value": 200.0}, {"error": "gone"}, {"value": 100.0}, {"value": 300.0})
        self.assertEqual(self.line(rows, "合計"), "| 合計 footprint (MiB) | 200（100–300、3 回、失敗 1/4） |")

    def test_all_failures_print_no_number(self):
        rows = self.rows("memory_mib", {"error": "gone"}) + self.rows("switch_sample", *[{"error": "x"}] * 3) \
            + self.rows("switch_ms", {"p50": None, "p95": None, "failures": 3})
        self.assertIn("値なし（失敗 1/1）", self.line(rows, "合計"))
        self.assertIn("値なし（3 回、失敗 3）", self.line(rows, "切替 (ms) p95"))

    def test_what_was_not_measured_says_so(self):
        self.assertIn("未検証", self.line(self.rows("memory_mib", {"value": 1.0}), "起動"))


if __name__ == "__main__":
    unittest.main()
