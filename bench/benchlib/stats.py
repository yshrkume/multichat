import math
import statistics


def percentile(values, percent, failures=0):
    """Nearest-rank percentile. A failure ranks slower than every success, so enough of them leave no number."""
    ranked = sorted(values)
    total = len(ranked) + failures
    if not total:
        return None
    rank = max(1, math.ceil(percent / 100 * total))
    return ranked[rank - 1] if rank <= len(ranked) else None


def spread(values):
    return {"n": len(values), "median": statistics.median(values), "min": min(values), "max": max(values)} if values else None
