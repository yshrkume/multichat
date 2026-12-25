"""The checks that keep the owner's apps safe: python3 -m unittest discover -s bench/targets/tests"""
import glob
import hashlib
import importlib.machinery
import importlib.util
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest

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


if __name__ == "__main__":
    unittest.main()
