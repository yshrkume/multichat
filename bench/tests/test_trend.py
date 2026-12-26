import contextlib
import io
import unittest

from benchlib.trend import summarize


class SoakTest(unittest.TestCase):
    def test_detect_growth_and_reject_invalid_runs(self):
        rows = [dict(time=i*300, mib=2000+i/6, process=[1, 0], asar='one') for i in range(72*12+1)]
        rows[20]['mib'] += 500
        with contextlib.redirect_stdout(io.StringIO()) as output:
            summarize(rows)
            self.assertIn('+2.00 MiB/h', output.getvalue())
            for invalid in [rows[:-1], rows[:1]+rows[85:], rows[:71]+rows[74:], rows[:144]+rows[216:], rows[::-1],
                            rows + [dict(rows[-1], asar='two')], rows + [dict(rows[-1], process=[2, 1])]]:
                with self.assertRaises(ValueError):
                    summarize(invalid)
