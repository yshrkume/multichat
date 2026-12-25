"""Whether the app's window can be seen: in front of the other apps, with nothing over it."""
from .errors import Failed

# The Dock and Notification Center each keep a transparent window over the whole screen and draw inside it.
ALWAYS_THERE = {("Dock", 20), ("Notification Center", 21), ("Window Server", 24)}  # the last is the menu bar


class Hidden(Failed):
    """`window` is what hides the app. It may be the app's own."""

    def __init__(self, message, window):
        super().__init__(message)
        self.window = window


def overlap(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


def always_covered(display, width=1280, height=800):
    """The part of the display that a window of the common size covers wherever it opens."""
    x, y = display["width"] - width, display["height"] - height
    return [x, y, display["width"] - 2 * x, display["height"] - 2 * y]


def check_clear(windows, rect):
    """Nothing in `windows` may lie over `rect`."""
    for window in windows:
        if (window["owner"], window["layer"]) not in ALWAYS_THERE and overlap(window["rect"], rect):
            raise Hidden(f"a window of {window['owner']} (layer {window['layer']}) covers the app", window)


def main_window(windows, pids, placed=None):
    """The app's window at `placed`, or its largest before it was placed. An app with one window per service stacks them, so take the front one."""
    mine = [w for w in windows if w["pid"] in pids and w["layer"] == 0]
    if placed:
        mine = [w for w in mine if all(abs(a - b) <= 2 for a, b in zip(w["rect"], placed))]
    if not mine:
        raise Failed(f"the app has no window {'where it was placed' if placed else 'on screen'}")
    return max(mine, key=lambda w: w["rect"][2] * w["rect"][3])


def check_view(windows, pids, placed=None):
    """`windows` is every window on screen, front to back."""
    window = main_window(windows, pids, placed)
    check_clear(windows[:windows.index(window)], window["rect"])
    front = next(w for w in windows if w["layer"] == 0)
    if front["pid"] not in pids:
        raise Hidden(f"{front['owner']} is in front of the app", front)
