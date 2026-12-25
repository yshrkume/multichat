import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

from .errors import Failed
from .probe import BENCH


class MockFailed(Failed):
    """The mock services did not start, so nothing was launched."""


class Mock:
    """bench/serve, started for one run with its own log."""

    def __init__(self, port, log):
        self.port = port
        self.log = log
        self.process = None

    def __enter__(self):
        self.process = subprocess.Popen([sys.executable, os.path.join(BENCH, "serve"), "--port", str(self.port), "--log", self.log],
                                        stderr=subprocess.PIPE, text=True)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                raise MockFailed(self.process.stderr.read().strip())
            try:
                self.state()
                return self
            except urllib.error.URLError:
                time.sleep(0.05)
        self.process.kill()
        raise MockFailed("the mock services did not start")

    def __exit__(self, *_):
        self.process.terminate()
        self.process.wait(10)

    def request(self, path, method="POST"):
        with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method), timeout=30) as answer:
            return json.load(answer)

    def state(self):
        return self.request("/api/state", "GET")

    def rows(self, event):
        with open(self.log) as file:
            return [row for row in (json.loads(line) for line in file if line.endswith("\n")) if row["event"] == event]
