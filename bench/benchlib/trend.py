"""Summarize the installed app's footprint without combining versions or processes."""
from statistics import median


MAX_GAP_SECONDS = 3 * 300  # Missing more than two consecutive five-minute observations.


def summarize(rows):
    if len(rows) < 2:
        raise ValueError("at least two samples required")
    first = rows[0]
    bins = {}
    gaps = []
    for index, row in enumerate(rows):
        if row['process'] != first['process'] or row['asar'] != first['asar']:
            raise ValueError("process or application changed")
        if index:
            gap = row['time'] - rows[index - 1]['time']
            if gap <= 0:
                raise ValueError("timestamps must increase")
            gaps.append(gap)
        block = int((row['time'] - first['time']) // 21600)
        bins.setdefault(block, []).append(row['mib'])
    hours = (rows[-1]['time'] - first['time']) / 3600
    complete = int(hours // 6)
    points = [(6 * block, median(bins[block])) for block in range(complete) if block in bins]
    print(f"{len(rows)} samples over {hours:.2f} h, longest gap {max(gaps):.1f} s")
    for block in range(complete):
        values = bins.get(block, [])
        print(f"{block * 6:3d}–{block * 6 + 6:3d} h", len(values),
              f"median {median(values):.1f} MiB" if values else "MISSING")
    if len(points) >= 2:
        slopes = [(y2 - y1) / (x2 - x1) for x1, y1 in points for x2, y2 in points if x2 > x1]
        print(f"Median slope of six-hour medians: {median(slopes):+.2f} MiB/h")
    if hours < 72 or len(points) != complete or max(gaps) > MAX_GAP_SECONDS:
        raise ValueError("incomplete coverage")
