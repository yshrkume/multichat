"""Check fresh frames from the signed 7- and 12-account runs, separately from CI."""
import json
import math
from pathlib import Path
import sys

from benchlib.stats import percentile


def check(path, count):
    rows = []
    summary = None
    for line in path.read_text().splitlines():
        if line.startswith('{') and '"switches"' in line:
            rows.extend(json.loads(line)['switches'])
        if line.startswith(f'{count} current '):
            summary = json.loads(line.split(' ', 2)[2])
    if len(rows) != 30 or not summary:
        raise ValueError(f'{count}: incomplete run')
    values = [row['ms'] for row in rows]
    if not all(math.isfinite(value) and value > 0 for value in values):
        raise ValueError(f'{count}: invalid frame timing')
    for rank in (50, 95, 99):
        if summary[f'p{rank}'] != percentile(values, rank):
            raise ValueError(f'{count}: summary does not match frames')
    return summary


def report(directory):
    passed = True
    for count in (7, 12):
        row = check(Path(directory) / f'{count}-current.log', count)
        print(f"{count}: p50 {row['p50']} p95 {row['p95']} p99 {row['p99']} ms, {row['afterMiB']} MiB")
        if row['p95'] > 100:
            passed = False
    return passed


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('PYTHONPATH=bench python3 bench/daily/report.py RUN_DIRECTORY')
    sys.exit(0 if report(sys.argv[1]) else 1)
