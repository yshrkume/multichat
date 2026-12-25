import contextlib
import json
import os
import subprocess
import time

from .errors import Failed

BENCH = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BINARY = os.path.join(BENCH, ".build", "probe")


def uptime_ns():
    """The clock of every time the probe returns."""
    return time.clock_gettime_ns(time.CLOCK_UPTIME_RAW)


def build():
    folder = os.path.join(BENCH, "probe")
    sources = sorted(os.path.join(folder, name) for name in os.listdir(folder) if name.endswith(".swift"))
    if os.path.exists(BINARY) and all(os.path.getmtime(s) < os.path.getmtime(BINARY) for s in sources):
        return BINARY
    os.makedirs(os.path.dirname(BINARY), exist_ok=True)
    fresh = f"{BINARY}.{os.getpid()}"
    subprocess.run(["xcrun", "swiftc", "-O", "-swift-version", "5", "-o", fresh, *sources], check=True)
    os.replace(fresh, BINARY)
    return BINARY


class Probe:
    def __init__(self):
        # Its own session, because Ctrl-C would kill it before the run that needs it to clean up.
        self.process = subprocess.Popen([build()], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        with contextlib.suppress(BrokenPipeError):
            self.process.stdin.close()
        self.process.stdout.close()
        self.process.wait(20)

    def call(self, command, **fields):
        try:
            self.process.stdin.write(json.dumps({"cmd": command, **fields}) + "\n")
            self.process.stdin.flush()
            line = self.process.stdout.readline()
        except BrokenPipeError:
            line = ""
        if not line:
            raise Failed(f"the probe died on {command}")
        answer = json.loads(line)
        if "error" in answer:
            raise Failed(f"{command}: {answer['error']}")
        return answer["result"]
