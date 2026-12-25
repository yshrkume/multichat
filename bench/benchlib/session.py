"""Whether the Mac can be measured right now."""
from .errors import Failed
from .probe import uptime_ns


class UserActive(Failed):
    """Someone touched the keyboard or mouse. The run stops so that the app gets out of their way."""


class Unusable(Failed):
    """The screen is locked or asleep. That can pass."""


class NotAllowed(Unusable):
    """No GUI session or a missing permission. Waiting does not help."""


class Session:
    """One of these serves every app of a run, so that input between two apps is noticed too."""

    def __init__(self, probe):
        self.last_input = probe.call("session")["last_input_ns"]

    def check(self, probe):
        state = probe.call("session")
        for name, bad in (("gui", False), ("accessibility", False), ("screen_recording", False), ("post_events", False),
                          ("locked", True), ("display_asleep", True)):
            if state[name] is bad:
                raise (Unusable if bad else NotAllowed)(f"session is not usable: {name}={state[name]}")
        if state["last_input_ns"] > self.last_input + 0.1e9:
            raise UserActive("someone used the keyboard or mouse")

    def sent_key(self):
        """A key sent the "system" way counts as input. One sent to a pid does not."""
        self.last_input = uptime_ns()
