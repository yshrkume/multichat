import json
from pathlib import Path
import tempfile
import unittest

from daily.report import check


class Daily(unittest.TestCase):
    def test_report_requires_all_fresh_frames(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'run.log'
            summary = '7 current ' + json.dumps(dict(p50=45, p95=130, p99=130))
            rows = json.dumps(dict(switches=[dict(ms=45)] * 28 + [dict(ms=130)] * 2))
            path.write_text(rows + '\n' + summary)
            self.assertGreater(check(path, 7)['p95'], 100)
            for bad in [summary, rows, rows + '\n' + summary.replace('130', '45')]:
                path.write_text(bad)
                with self.assertRaises(ValueError):
                    check(path, 7)
