import json
import os
import tempfile
import types
import unittest
from unittest import mock

from benchlib import pins, report, screen, windows
from benchlib.errors import Failed
from benchlib.load import peaks
from benchlib.measure import notification_times
from benchlib.membership import members
from benchlib.probe import uptime_ns
from benchlib.session import NotAllowed, Session, Unusable, UserActive
from benchlib.stats import percentile
from benchlib.target import App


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


def window(pid, rect=(60, 60, 1280, 828), layer=0, owner=None):
    return {"pid": pid, "owner": owner or f"app{pid}", "layer": layer, "rect": list(rect)}


class ViewTest(unittest.TestCase):
    SYSTEM = [window(1, (0, 0, 1920, 30), 24, "Window Server"), window(2, (0, 0, 1920, 1080), 21, "Notification Center"),
              window(3, (0, 0, 1920, 1080), 20, "Dock")]

    def test_a_window_with_only_the_system_and_other_apps_behind_it(self):
        windows.check_view([*self.SYSTEM, window(100), window(200)], {100})

    def test_what_hides_the_window(self):
        cases = {
            "another app in front": [window(200), window(100)],
            "another app in front, beside it": [window(200, (1500, 60, 300, 300)), window(100)],
            "a system dialog": [window(300, (859, 217, 260, 318), 8, "UserNotificationCenter"), window(100)],
            "the sharing picker": [window(400, (0, 500, 1920, 80), 499, "Control Center"), window(100)],
            "the app's own dialog": [window(100, (400, 300, 400, 200)), window(100)],
            "no window at all": [window(200)],
        }
        for name, found in cases.items():
            with self.subTest(name), self.assertRaises(Failed):
                windows.check_view([*self.SYSTEM, *found], {100})

    def test_once_placed_the_app_is_judged_by_that_window_and_not_by_a_larger_dialog_of_its_own(self):
        place, dialog = [60, 60, 1280, 828], window(100, (0, 30, 1500, 1000))
        windows.check_view([window(100), window(100)], {100}, place)  # one window per service, stacked
        with self.assertRaisesRegex(Failed, "covers"):
            windows.check_view([dialog, window(100)], {100}, place)
        with self.assertRaisesRegex(Failed, "where it was placed"):
            windows.check_view([dialog], {100}, place)

    def test_a_floating_window_elsewhere_hides_nothing(self):
        windows.check_view([window(300, (0, 0, 144, 58), 101), window(100), window(200)], {100})

    def test_the_place_for_a_window_that_opens_anywhere(self):
        place = windows.always_covered({"width": 1920, "height": 1080})
        self.assertEqual(place, [640, 280, 640, 520])
        windows.check_clear([window(815, (0, 0, 144, 58), 101)], place)
        with self.assertRaises(Failed):
            windows.check_clear([window(300, (859, 217, 260, 318), 8)], place)

    def test_the_place_for_the_window_before_the_launch(self):
        windows.check_clear(self.SYSTEM, [0, 0, 1920, 1080])
        with self.assertRaisesRegex(Failed, r"UserNotificationCenter \(layer 8\)"):
            windows.check_clear([*self.SYSTEM, window(300, (859, 217, 260, 318), 8, "UserNotificationCenter")], [60, 60, 1280, 828])


class NotificationTest(unittest.TestCase):
    def line(self, message, ticks):
        return json.dumps({"timestamp": "2026-12-25 15:01:01.557000+0900", "eventMessage": message, "machTimestamp": ticks})

    def test_times_come_from_the_ticks_and_not_from_the_printed_clock(self):
        record = '<NotificationRecord app:"x" ident:"1">'
        text = "\n".join(["Filtering the log data", self.line(f"Added request {record}", 24_000_000),
                          self.line(f"Adding new request, remove notifications similar to: {record}", 23_999_976), self.line(f"Delivering {record}", 26_400_000)])
        found = notification_times(text, boot=5000)
        self.assertEqual({kind: [round(t, 3) for t in times] for kind, times in found.items()},
                         {"accepted": [5999.999, 6000.0], "delivered": [6100.0]})


class PinTest(unittest.TestCase):
    def test_any_change_inside_an_app_changes_its_digest(self):
        with tempfile.TemporaryDirectory() as app:
            os.mkdir(os.path.join(app, "Resources"))
            path = os.path.join(app, "Resources", "app.asar")
            found = []
            for content in ("one", "two", "one"):
                with open(path, "w") as file:
                    file.write(content)
                found.append(pins.digest(app))
            os.symlink("Resources", os.path.join(app, "Current"))
            found.append(pins.digest(app))
        self.assertEqual(found[0], found[2])
        self.assertEqual(len(set(found)), 3)


class SessionTest(unittest.TestCase):
    USABLE = {"gui": True, "accessibility": True, "screen_recording": True, "post_events": True, "locked": False, "display_asleep": False}

    def probe(self, idle, **state):
        """What the probe says when the last input was `idle` seconds before the test began."""
        return types.SimpleNamespace(call=lambda _: {**self.USABLE, "last_input_ns": self.began - idle * 10**9, **state})

    def setUp(self):
        self.began = uptime_ns()

    def test_input_since_the_start_stops_every_later_app(self):
        session = Session(self.probe(200))
        session.check(self.probe(200))
        for idle in (0, 5, 60):
            with self.assertRaises(UserActive):
                session.check(self.probe(idle))

    def test_a_key_that_bench_sent_is_not_the_user(self):
        session = Session(self.probe(200))
        session.sent_key()
        session.check(self.probe(0))

    def test_a_locked_screen_is_no_place_to_measure(self):
        with self.assertRaisesRegex(Failed, "locked"):
            Session(self.probe(200)).check(self.probe(200, locked=True))

    def test_only_a_missing_permission_is_beyond_waiting(self):
        for state, kind in (({"screen_recording": False}, NotAllowed), ({"display_asleep": True}, Unusable)):
            with self.assertRaises(Unusable) as raised:
                Session(self.probe(200)).check(self.probe(200, **state))
            self.assertIs(type(raised.exception), kind)


class QuitTest(unittest.TestCase):
    def test_after_a_failed_launch_only_the_copy_with_our_data_folder_is_stopped(self):
        copy = {"ppid": 1, "path": "/Chrome", "start": 1, "arguments": []}
        owners, ours = {**copy, "pid": 501, "responsible": 501}, {**copy, "pid": 502, "responsible": 502, "arguments": [0]}
        lists = iter([[owners, ours], [owners]])
        probe = types.SimpleNamespace(call=lambda *_, **__: next(lists))
        app = App(probe, types.SimpleNamespace(root_rules=[], data="/lab/data", executable="/Chrome"))
        app.launched = 1
        with mock.patch("os.kill") as kill:
            self.assertEqual(app.quit(), [])
        self.assertEqual([call.args[0] for call in kill.call_args_list], [502])


class LoadTest(unittest.TestCase):
    def percents(self, *samples, excluded=()):
        return {p["name"]: p["percent"] for p in peaks(list(samples), excluded)}

    def test_highest_window_counts_not_the_average(self):
        found = self.percents((0, {(1, "a"): 100}), (10, {(1, "a"): 100}), (20, {(1, "a"): 109}), (30, {(1, "a"): 109}))
        self.assertEqual(found, {"a": 90})

    def test_a_process_that_starts_during_the_run_counts_from_zero(self):
        self.assertEqual(self.percents((0, {}), (10, {(2, "b"): 6}), excluded=()), {"b": 60})

    def test_the_app_itself_is_left_out(self):
        self.assertEqual(self.percents((0, {}), (10, {(1, "app"): 10, (2, "b"): 1}), excluded={1}), {"b": 10})

    def test_a_short_last_window_is_lengthened(self):
        found = self.percents((0, {(1, "a"): 0}), (10, {(1, "a"): 0}), (11, {(1, "a"): 1}))
        self.assertEqual(found, {"a": 9.1})


class ReportTest(unittest.TestCase):
    def rows(self, metric, *rows):
        return [{"target": "a", "round": 0, "metric": metric, **row} for row in rows]

    ended = {"target": "a", "round": 0, "metric": "load", "noisy": []}

    def line(self, records, title):
        return next(line for line in report.table(records).splitlines() if line.startswith(f"| {title}"))

    def test_failed_runs_are_counted_next_to_the_median(self):
        rows = self.rows("memory_mib", {"value": 200.0}, {"error": "gone"}, {"value": 100.0}, {"value": 300.0}) + [self.ended]
        self.assertEqual(self.line(rows, "合計"), "| 合計 footprint (MiB) | 200（100–300、3 回、失敗 1/4） |")

    def test_all_failures_print_no_number(self):
        rows = self.rows("memory_mib", {"error": "gone"}) + self.rows("switch_sample", *[{"error": "x"}] * 3) \
            + self.rows("switch_ms", {"p50": None, "p95": None, "failures": 3}) + [self.ended]
        self.assertIn("値なし（失敗 1/1）", self.line(rows, "合計"))
        self.assertIn("値なし（3 回、失敗 3）", self.line(rows, "切替 (ms) p95"))

    def attempt(self, number, attempt, value, *noisy, touched=False, blocked=()):
        noisy = [{"name": name, "percent": percent} for name, percent in noisy]
        return [{"target": "a", "round": number, "attempt": attempt, "metric": "memory_mib", "value": value},
                {"target": "a", "round": number, "attempt": attempt, "metric": "load", "noisy": noisy, "touched": touched, "blocked": blocked}]

    def test_a_noisy_run_is_replaced_by_its_repeat(self):
        rows = self.attempt(0, 0, 100.0) + self.attempt(1, 0, 900.0, ("mysqld", 99.4)) + self.attempt(1, 1, 200.0)
        self.assertIn("150（100–200、2 回）", self.line(rows, "合計"))
        self.assertIn("負荷 1（mysqld 99%）", self.line(rows, "外した回"))

    def test_a_round_that_stays_noisy_leaves_no_numbers(self):
        rows = self.attempt(0, 0, 100.0) + self.attempt(1, 0, 900.0, ("mysqld", 99.4)) + self.attempt(1, 1, 800.0, ("node", 60.0), ("mysqld", 70.0))
        self.assertEqual(self.line(rows, "合計"), "| 合計 footprint (MiB) | 負荷が高く測れない |")
        self.assertIn("負荷が高く測れない", self.line(rows, "切替 (ms) p95"))
        self.assertIn("負荷 2（mysqld 99%、node 60%）", self.line(rows, "外した回"))
        self.assertIn("100（100–100、1 回）", self.line(report.without_noise(rows), "合計"))

    def test_a_run_cut_short_from_outside_is_left_out_and_measured_again(self):
        rows = self.attempt(0, 0, 900.0, touched=True) + self.attempt(1, 0, 800.0)[:1] + self.attempt(2, 0, 100.0) \
            + self.attempt(1, 1, 700.0, blocked=["Finder"])
        self.assertIn("100（100–100、1 回）", self.line(rows, "合計"))
        self.assertIn("持ち主の入力 1、画面が隠れた 1（Finder）、途中で停止 1", self.line(rows, "外した回"))
        self.assertEqual(report.left(rows, ["a", "b"], 3), [("a", 0), ("b", 0), ("a", 1), ("b", 1), ("b", 2)])
        self.assertEqual(report.left(rows + self.attempt(0, 1, 120.0) + self.attempt(1, 2, 140.0), ["a"], 3), [])

    def test_a_run_that_was_stopped_is_open_although_it_cleaned_up(self):
        rows = self.rows("startup_ms", {"value": 500.0}) + [{**self.ended, "finished": False}]
        self.assertEqual(report.left(rows, ["a"], 1), [("a", 0)])
        self.assertIn("途中で停止 1", self.line(rows, "外した回"))

    def test_a_run_set_aside_by_hand_stays_out_of_every_number(self):
        rows = self.attempt(0, 0, 900.0) + self.attempt(1, 0, 800.0, ("mysqld", 99.0)) + self.attempt(0, 1, 100.0)
        rows += [{"target": "a", "round": number, "attempt": 0, "metric": "void", "reason": "版が混在"} for number in (0, 1)]
        self.assertIn("100（100–100、1 回）", self.line(rows, "合計"))
        self.assertEqual(self.line(rows, "外した回"), "| 外した回 | 版が混在 2 |")
        self.assertEqual(report.left(rows, ["a"], 2), [("a", 1)])

    def test_a_failure_of_the_app_itself_is_not_measured_again(self):
        self.assertEqual(report.left(self.rows("memory_mib", {"error": "the app exited"}) + [self.ended], ["a"], 1), [])

    def test_the_footprint_is_broken_down_and_compared(self):
        def memory(target, value, *sizes):
            return [{"target": target, "round": 0, "metric": "memory_mib", "value": value,
                     "processes": [{"name": name, "mib": mib} for name, mib in sizes]}, {**self.ended, "target": target}]
        rows = memory("a", 200.0, ("main", 80.0), ("page", 50.0), ("page", 70.0)) + memory("b", 130.0, ("main", 130.0))
        self.assertIn("| a | page | 2 | 120 | 70.0、50.0 |", report.breakdown(rows))
        self.assertIn("| b | 130 | 65.0% |", report.shares(rows, "a"))
        self.assertIn("割合は出せない", report.shares(rows, "c"))

    def test_an_app_that_was_never_launched_still_gets_a_table(self):
        rows = self.rows("run", {"load": [1.0, 1.0, 1.0], "app_version": "1", "macos": "27"}) + self.rows("startup_ms", {"error": "the app did not start"}) + [self.ended]
        self.assertIn("値なし（失敗 1/1）", report.markdown(rows))

    def test_what_was_not_measured_says_so(self):
        self.assertIn("未検証", self.line(self.rows("memory_mib", {"value": 1.0}) + [self.ended], "起動"))


if __name__ == "__main__":
    unittest.main()
