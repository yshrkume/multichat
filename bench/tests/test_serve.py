import base64
import json
import os
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

from benchlib.mock import Mock, MockFailed

BENCH = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Page:
    """What a browser tab does with the service: one WebSocket, JSON both ways."""

    def __init__(self, port, service, last=None):
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=5)
        self.file = self.sock.makefile("rb")
        path = "/ws" if last is None else f"/ws?last={last}"
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET {path} HTTP/1.1\r\nHost: {service}.localhost:{port}\r\nUpgrade: websocket\r\n"
                           f"Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n").encode())
        self.status = self.file.readline()
        while self.file.readline() not in (b"\r\n", b""):
            pass

    def receive(self):
        head = self.file.read(2)
        if len(head) < 2:
            return None
        size = head[1]
        if size == 126:
            size = struct.unpack("!H", self.file.read(2))[0]
        return json.loads(self.file.read(size))

    def report(self, message):
        data = json.dumps(message).encode()
        mask = b"\x01\x02\x03\x04"
        assert len(data) < 126
        self.sock.sendall(bytes([0x81, 0x80 | len(data)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def close(self):
        self.file.close()
        self.sock.close()


class ServeTest(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.log_path = os.path.join(self.work.name, "log.jsonl")
        self.port = free_port()
        self.server = subprocess.Popen([sys.executable, os.path.join(BENCH, "serve"), "--port", str(self.port),
                                        "--log", self.log_path])
        self.pages = []
        self.wait_for(lambda row: row["event"] == "listening")

    def tearDown(self):
        for page in self.pages:
            page.close()
        self.server.terminate()
        self.server.wait(10)
        self.work.cleanup()

    def open(self, service, last=None):
        page = Page(self.port, service, last)
        self.pages.append(page)
        return page

    def rows(self):
        if not os.path.exists(self.log_path):
            return []
        with open(self.log_path) as file:
            return [json.loads(line) for line in file if line.endswith("\n")]

    def wait_for(self, match):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            for row in self.rows():
                if match(row):
                    return row
            time.sleep(0.02)
        self.fail(f"no such row in {self.rows()}")

    def http(self, method, path, host=None):
        request = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method)
        if host:
            request.add_header("Host", f"{host}:{self.port}")
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.read().decode()

    def post(self, path):
        return json.loads(self.http("POST", path))

    def test_each_service_paints_its_own_colour(self):
        colours = set()
        for service in ("s1", "s2", "s3", "s4", "s5"):
            page = self.http("GET", "/", f"{service}.localhost")
            self.assertIn(f'"service": "{service}"', page)
            colours.add(re.search(r'"color": "([^"]+)"', page)[1])
        self.assertEqual(len(colours), 5)

    def test_message_reaches_only_its_service_and_counts_unread(self):
        one, two = self.open("s1"), self.open("s2")
        self.assertEqual(one.receive()["unread"], 0)
        two.receive()
        first = self.post("/api/send?service=s1&text=hello")["sent"][0]
        second = self.post("/api/send?service=s1")["sent"][0]
        self.assertEqual((first["id"], second["id"], len(first["clients"])), (1, 2, 1))
        got = [one.receive(), one.receive()]
        self.assertEqual([(m["id"], m["unread"]) for m in got], [(1, 1), (2, 2)])
        self.assertEqual((got[0]["text"], got[0]["t"]), ("hello", first["t"]))
        self.post("/api/send?service=s2")
        self.assertEqual(two.receive()["id"], 1)

    def test_reports_are_logged_with_page_time(self):
        page = self.open("s3")
        page.receive()
        page.report({"event": "received", "page_t": 123, "id": 7})
        row = self.wait_for(lambda row: row["event"] == "received")
        self.assertEqual((row["service"], row["page_t"], row["id"]), ("s3", 123, 7))

    def test_reset_clears_unread_for_open_and_future_pages(self):
        page = self.open("s1")
        page.receive()
        self.post("/api/send?service=s1")
        page.receive()
        self.post("/api/reset?service=s1")
        self.assertEqual(page.receive(), {"type": "unread", "unread": 0})
        self.assertEqual(self.open("s1").receive()["unread"], 0)

    def test_messages_sent_while_disconnected_arrive_on_reconnect(self):
        page = self.open("s1")
        page.receive()
        self.post("/api/disconnect?service=s1&block_ms=400")
        self.assertIsNone(page.receive())
        sent = self.post("/api/send?service=s1")["sent"][0]
        self.assertEqual(sent["clients"], [])
        self.assertEqual(self.open("s1", last=0).status, b"")
        time.sleep(0.5)
        hello = self.open("s1", last=0).receive()
        self.assertEqual(([m["id"] for m in hello["missed"]], hello["unread"]), ([1], 1))
        self.assertEqual(self.open("s1").receive()["missed"], [])

    def test_delays_hold_back_delivery_and_pages(self):
        page = self.open("s1")
        page.receive()
        self.post("/api/delay?service=s1&http_ms=300&ws_ms=300")
        sent = self.post("/api/send?service=s1")["sent"][0]
        message = page.receive()
        self.assertGreaterEqual(time.time() * 1000 - sent["t"], 300)
        self.assertEqual(message["t"], sent["t"])
        start = time.monotonic()
        self.http("GET", "/", "s1.localhost")
        self.assertGreaterEqual(time.monotonic() - start, 0.3)

    def test_bad_requests_are_refused(self):
        for path in ("/api/send?service=s9", "/api/send", "/api/send?service=s1&count=-1", "/api/delay?service=s1&ws_ms=x"):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.post(path)
            self.assertEqual(caught.exception.code, 400)
            caught.exception.close()

    def test_second_server_on_the_port_fails(self):
        run = subprocess.run([sys.executable, os.path.join(BENCH, "serve"), "--port", str(self.port)],
                             capture_output=True, text=True, timeout=10)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("cannot listen", run.stderr)

    def test_a_run_never_uses_the_server_of_someone_else(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(MockFailed, "cannot listen"), Mock(self.port, os.path.join(folder, "log")):
                pass
            with Mock(free_port(), os.path.join(folder, "log")) as mock:
                self.assertEqual(set(mock.state()), {"s1", "s2", "s3", "s4", "s5"})


if __name__ == "__main__":
    unittest.main()
