"""Whether the Mac can be measured right now."""
import time

from .errors import Failed


class UserActive(Failed):
    """Someone touched the keyboard or mouse. The run stops so that the app gets out of their way."""


class Unusable(Failed):
    """The screen is locked or asleep, or a permission is missing."""


class Session:
    """One of these serves every app of a run, so that input between two apps is noticed too."""

    def __init__(self, probe):
        self.last_input = time.monotonic() - probe.call("session")["user_idle_s"]

    def check(self, probe):
        state = probe.call("session")
        for name, bad in (("gui", False), ("accessibility", False), ("screen_recording", False), ("post_events", False),
                          ("locked", True), ("display_asleep", True)):
            if state[name] is bad:
                raise Unusable(f"session is not usable: {name}={state[name]}")
        if time.monotonic() - state["user_idle_s"] > self.last_input + 0.1:
            raise UserActive("someone used the keyboard or mouse")

    def sent_key(self):
        """A key sent the "system" way counts as input. One sent to a pid does not."""
        self.last_input = time.monotonic()
