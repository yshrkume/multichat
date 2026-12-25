"""Whether the app's window can be seen: in front of the other apps, with nothing over it."""
from .errors import Failed

# The Dock and Notification Center each keep a transparent window over the whole screen and draw inside it.
ALWAYS_THERE = {("Dock", 20), ("Notification Center", 21), ("Window Server", 24)}  # the last is the menu bar


def overlap(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


def check_clear(windows, rect):
    """Nothing in `windows` may lie over `rect`."""
    for window in windows:
        if (window["owner"], window["layer"]) not in ALWAYS_THERE and overlap(window["rect"], rect):
            raise Failed(f"a window of {window['owner']} (layer {window['layer']}) covers the app")


def main_window(windows, pids):
    """The app's largest window, the one in front if several are as large."""
    mine = [w for w in windows if w["pid"] in pids and w["layer"] == 0]
    if not mine:
        raise Failed("the app has no window on screen")
    return max(mine, key=lambda w: w["rect"][2] * w["rect"][3])


def check_view(windows, pids):
    """`windows` is every window on screen, front to back."""
    window = main_window(windows, pids)
    check_clear(windows[:windows.index(window)], window["rect"])
    front = next(w for w in windows if w["layer"] == 0)
    if front["pid"] not in pids:
        raise Failed(f"{front['owner']} is in front of the app")
