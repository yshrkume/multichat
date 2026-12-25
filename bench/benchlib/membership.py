"""Which processes belong to an app.

WebKit's helpers are children of launchd, so the parent tree misses them. Chromium's helpers are children of
the browser, but its crash handler is not. The responsible pid that macOS keeps covers both kinds, except for
a process that hands responsibility to itself. Hence the union, taken until nothing new joins.
"""


def identity(process):
    """A pid alone can be reused."""
    return (process["pid"], process["start"])


def members(processes, roots):
    """All of `processes` that descend from, or answer to, a pid in `roots`."""
    found = {pid for pid in roots if any(p["pid"] == pid for p in processes)}
    while True:
        joined = {p["pid"] for p in processes
                  if p["pid"] not in found and (p["ppid"] in found or p["responsible"] in found)}
        if not joined:
            return [p for p in processes if p["pid"] in found]
        found |= joined


def descendants(processes, roots):
    found = set(roots)
    while True:
        joined = {p["pid"] for p in processes if p["pid"] not in found and p["ppid"] in found}
        if not joined:
            return [p for p in processes if p["pid"] in found]
        found |= joined
