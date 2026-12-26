import contextlib
import io
import unittest

from benchlib.trend import summarize


class SoakTest(unittest.TestCase):
    def test_detect_growth_and_reject_invalid_runs(self):
        rows = [dict(time=h*3600, mib=2000+h*2, process=[1, 0], asar='one') for h in range(73)]
        rows[20]['mib'] += 500
        with contextlib.redirect_stdout(io.StringIO()) as output:
            summarize(rows)
            self.assertIn('+2.00 MiB/h', output.getvalue())
            for invalid in [rows[:-1], rows[:12]+rows[18:], rows[::-1],
                            rows + [dict(rows[-1], asar='two')], rows + [dict(rows[-1], process=[2, 1])]]:
                with self.assertRaises(ValueError):
                    summarize(invalid)
