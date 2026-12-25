"""The checks that keep the owner's apps safe: python3 -m unittest discover -s bench/targets/tests"""
import glob
import hashlib
import importlib.machinery
import importlib.util
import json
import os
import sqlite3
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

TARGETS = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, TARGETS)
import asar
import owner

loader = importlib.machinery.SourceFileLoader("target", os.path.join(TARGETS, "target"))
target = importlib.util.module_from_spec(importlib.util.spec_from_loader("target", loader))
loader.exec_module(target)


def write_asar(path, files):
    header, body = {"files": {}}, b""
    for name, data in files.items():
        digest = hashlib.sha256(data).hexdigest()
        header["files"][name] = {"size": len(data), "offset": str(len(body)), "integrity": {
            "algorithm": "SHA256", "hash": digest, "blockSize": 4, "blocks": [
                hashlib.sha256(data[i:i + 4]).hexdigest() for i in range(0, len(data), 4)]}}
        body += data
    text = json.dumps(header, separators=(",", ":")).encode()
    padded = text + b"\0" * (-len(text) % 4)
    with open(path, "wb") as file:
        file.write(struct.pack("<4I", 4, len(padded) + 8, len(padded) + 4, len(text)) + padded + body)


class AsarPatch(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = os.path.join(folder.name, "app.asar")
        write_asar(self.path, {"a.js": b"untouched", "b.js": b"app.set(1);"})

    def read(self, name):
        with open(self.path, "rb") as file:
            header, _, base = asar.read_header(file)
            entry = header["files"][name]
            file.seek(base + int(entry["offset"]))
            return file.read(entry["size"]), entry["integrity"]

    def test_replaces_the_text_and_every_hash(self):
        returned = asar.patch(self.path, {"b.js": [(b"set(", b"get(")]})
        data, integrity = self.read("b.js")
        self.assertEqual(data, b"app.get(1);")
        self.assertEqual(integrity["hash"], hashlib.sha256(data).hexdigest())
        self.assertEqual(integrity["blocks"][1], hashlib.sha256(data[4:8]).hexdigest())
        self.assertEqual(self.read("a.js")[0], b"untouched")
        with open(self.path, "rb") as file:
            _, size, _ = asar.read_header(file)
            file.seek(16)
            self.assertEqual(returned, hashlib.sha256(file.read(size)).hexdigest())

    def test_refuses_a_release_without_the_expected_call(self):
        with self.assertRaises(ValueError):
            asar.patch(self.path, {"b.js": [(b"gone(", b"none(")]})


class KillProfile(unittest.TestCase):
    def test_kills_a_process_that_touches_a_guarded_folder(self):
        with tempfile.TemporaryDirectory() as folder:
            guarded = os.path.join(os.path.realpath(folder), "Library/Application Support/Ferdium")
            os.makedirs(guarded)
            roots, owner.ROOTS = owner.ROOTS, {"ferdium": [guarded], "chrome": [], "system": []}
            self.addCleanup(setattr, owner, "ROOTS", roots)
            profile = owner.kill_profile()
            for command in (["/bin/ls", guarded], ["/usr/bin/touch", os.path.join(guarded, "x")]):
                self.assertEqual(subprocess.run(["sandbox-exec", "-p", profile, *command]).returncode, -9)
            self.assertEqual(subprocess.run(["sandbox-exec", "-p", profile, "/bin/ls", folder],
                                            capture_output=True).returncode, 0)


class BenchSettings(unittest.TestCase):
    """bench/bench launches the apps itself, so its settings must isolate them the way target does."""

    def test_same_launch(self):
        paths = glob.glob(os.path.join(TARGETS, "ferdium-*.json")) + glob.glob(os.path.join(TARGETS, "chrome*.json"))
        self.assertEqual(len(paths), 6)
        for path in paths:
            with open(path) as file:
                text = file.read()
            data = json.loads(text)["dataDir"]
            settings = json.loads(text.replace("{dataDir}", os.path.expanduser(data)))
            _, _, name, _, policy, *_ = settings["prepare"]
            app = target.make(name)
            with self.subTest(settings["name"]):
                self.assertEqual(settings["name"], name if policy == "active" else f"{name}-{policy}")
                self.assertEqual(os.path.expanduser(settings["app"]), app.app)
                self.assertEqual(os.path.expanduser(data), app.data)
                self.assertEqual(settings["env"], app.environment())
                self.assertEqual([a for a in settings.get("args", []) if a != "{urls}"],
                                 [a for a in app.arguments(policy) if not a.startswith("http")])


class Lab(unittest.TestCase):
    """Settings are written to a temporary lab. Nothing starts."""

    PORTS = ("47100", "47101")

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.lab = folder.name
        self.addCleanup(setattr, target, "LAB", target.LAB)
        target.LAB = self.lab

    @staticmethod
    def urls(port):
        return [f"http://s{n}.localhost:{port}/?weight=heavy" for n in range(1, 6)]

    def test_chrome_may_notify_from_the_given_addresses(self):
        for port in self.PORTS:
            chrome = target.make("chrome", urls=self.urls(port))
            chrome.prepare("active")
            with open(os.path.join(chrome.data, "Default", "Preferences")) as file:
                allowed = json.load(file)["profile"]["content_settings"]["exceptions"]["notifications"]
            for n in range(1, 6):
                self.assertEqual(allowed[f"http://s{n}.localhost:{port},*"], {"setting": 1})

    def test_ferdium_keeps_its_ids_when_the_addresses_change(self):
        """The restored window state names the open service by id, so the id must not follow the address."""
        for port in self.PORTS:
            app = target.make("ferdium-7.1.2", urls=self.urls(port))
            app.version = lambda: "7.1.2"
            os.makedirs(app.data, exist_ok=True)
            if not os.path.isdir(app.ui_state):
                app.log_in = lambda: os.makedirs(app.ui_state)
            database_path = os.path.join(app.data, "server.sqlite")
            with sqlite3.connect(database_path) as database:
                database.execute("CREATE TABLE IF NOT EXISTS services (serviceId, name, recipeId, settings)")
            app.prepare("suspended")
            with sqlite3.connect(database_path) as database:
                rows = database.execute("SELECT serviceId, settings FROM services").fetchall()
            self.assertEqual([row[0] for row in rows], target.make("ferdium-7.2.3").ids)
            self.assertEqual([json.loads(row[1])["customUrl"] for row in rows], self.urls(port))

    def test_a_running_app_is_left_alone(self):
        chrome = target.make("chrome")
        chrome.pids = lambda: [1]
        with self.assertRaises(SystemExit):
            chrome.start("active", debug=False)
        self.assertEqual(os.listdir(self.lab), [])

    def test_first_start_stops_the_app_when_it_fails(self):
        app = target.make("ferdium-7.1.2")
        calls = []
        app.launch = lambda policy, debug: calls.append("launch")
        app.stop = lambda: calls.append("stop")
        self.addCleanup(setattr, target.cdp, "port", target.cdp.port)

        def port(data):
            raise TimeoutError
        target.cdp.port = port
        with self.assertRaises(TimeoutError):
            app.log_in()
        self.assertEqual(calls, ["launch", "stop"])
        self.assertFalse(os.path.exists(app.ui_state))

    def test_login_is_not_copied_onto_itself(self):
        done = subprocess.run([sys.executable, os.path.join(TARGETS, "target"), "copy-login", "ferdium-7.1.2", "ferdium-7.1.2"],
                              capture_output=True, text=True)
        self.assertEqual(done.returncode, 2)
        self.assertIn("two different", done.stderr)


class Audit(unittest.TestCase):
    APP = "/lab/Applications/Ferdium.app"

    def report(self, folder, name, **changes):
        body = {"pid": 20, "parentPid": 10, "procName": "Ferdium Helper (Renderer)", "captureTime": "2026-12-25 12:00:05.0000 +0900",
                "procPath": "/Users/USER/*/Ferdium.app/Contents/x", "termination": {"namespace": "SANDBOX"}, **changes}
        with open(os.path.join(folder, name + ".ips"), "w") as file:
            file.write('{"bug_type":"309"}\n' + json.dumps(body, indent=1))

    def test_reports_of_this_app_only(self):
        since = target.datetime.datetime(2026, 12, 25, 3, 0, tzinfo=target.datetime.timezone.utc).timestamp()
        with tempfile.TemporaryDirectory() as folder:
            self.report(folder, "child-killed")
            self.report(folder, "grandchild-killed", pid=30, parentPid=20)
            self.report(folder, "child-crashed", pid=21, termination={"namespace": "SIGNAL"})
            self.report(folder, "owner-crashed", pid=40, parentPid=1, termination={"namespace": "SIGNAL"},
                        procPath="/Applications/Ferdium.app/Contents/MacOS/Ferdium")
            self.report(folder, "other-app-killed", pid=50, parentPid=1, procPath="/bin/cat")
            self.report(folder, "before-the-audit", captureTime="2026-12-25 11:59:59.0000 +0900")
            with open(os.path.join(folder, "other-kind.ips"), "w") as file:
                file.write("{}\nnot json")
            found = target.crash_reports(folder, since, self.APP, 10, {20})
        self.assertEqual(sorted(os.path.basename(row["report"]) for row in found),
                         ["child-crashed.ips", "child-killed.ips", "grandchild-killed.ips"])

    def test_verdict(self):
        """A dead app, or a report of a killed child, fails the audit. A page process that ended does not."""
        kill = {"pid": 20, "process": "x", "reason": "SANDBOX", "report": "x.ips"}
        for alive, reports, passed in ((True, [], True), (False, [], False), (True, [kill], False)):
            app = target.make("ferdium-7.1.2")
            app.start = lambda policy, debug: {"pid": 10, "t": (target.time.time() - 59.5) * 1000}
            looks = iter([{20: "renderer", 21: "renderer"}])
            app.children = lambda pid: next(looks, {21: "renderer"})
            app.pids = lambda: [10] if alive else []
            app.stop = lambda: None
            with mock.patch.object(target, "crash_reports", lambda *_: reports), \
                    mock.patch.object(target.time, "sleep", lambda _: None):
                result = app.audit()
            self.assertEqual(result["passed"], passed)
            self.assertEqual([row["pid"] for row in result["ended_early"]], [20])


if __name__ == "__main__":
    unittest.main()
