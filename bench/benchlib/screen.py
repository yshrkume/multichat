"""Turn the frames that the probe saw after a key press into one latency, or a reason why there is none.

A report is {"before": frame or None, "frames": [frame, ...], "changed": share of body cells that changed}.
A frame is {"displayed": ns, "arrived": ns, "band": {"color": index, "rect": [x, y, w, h]} or None, "progress": 0..1}.
"""
from .errors import Failed

BODY_MATCH = 0.9
BODY_CHANGED = 0.01


def band_color(frame):
    return frame["band"]["color"] if frame and frame["band"] else None


def milliseconds(start, end):
    return (end - start) / 1e6


def shown_at(report, color):
    """First frame that shows the band of `color`, or None."""
    return next((f for f in report["frames"] if band_color(f) == color), None)


def switch_by_band(report, since, color):
    if band_color(report["before"]) == color:
        raise Failed("the service was already on screen")
    frame = shown_at(report, color)
    if not frame:
        seen = sorted({band_color(f) for f in report["frames"]} - {None, band_color(report["before"])})
        raise Failed(f"another service appeared: {seen}" if seen else "the service never appeared")
    if band_color(report["frames"][-1]) != color:
        raise Failed("the service appeared and went away again")
    return milliseconds(since, frame["displayed"])


def switch_by_body(report, since):
    """For pages without a band: the first frame that mostly looks like the last one."""
    if not report["before"]:
        raise Failed("no frame from before the switch")
    if not report["frames"] or report.get("changed", 0) < BODY_CHANGED:
        raise Failed("the body did not change")
    frame = next(f for f in report["frames"] if f["progress"] >= BODY_MATCH)
    return milliseconds(since, frame["displayed"])


def blank_ms(report, color):
    """How long neither the old nor the new band was on screen."""
    old = band_color(report["before"])
    gone = next((f for f in report["frames"] if band_color(f) != old), None)
    new = shown_at(report, color)
    return milliseconds(gone["displayed"], new["displayed"]) if gone and new else None


def off_refresh_ms(frame, refresh):
    """Distance from the frame's display time to the nearest refresh of the display. Near 0 when the clocks agree."""
    if not refresh:
        return None
    phase = (frame["displayed"] - refresh["shown"]) % refresh["period"]
    return min(phase, refresh["period"] - phase) / 1e6
