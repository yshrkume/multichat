"""Exercise the release CLI without a GUI, credentials or changes to /Applications."""
import importlib.machinery
import importlib.util
import io
import json
import os
import re
from pathlib import Path
import shutil
import struct
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
loader = importlib.machinery.SourceFileLoader("release_run", str(HERE / "run"))
run = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(run)


class ReleaseInputs(unittest.TestCase):
    def test_locked_build_tools(self):
        package = json.loads((HERE / "package.json").read_text())
        packages = json.loads((HERE / "package-lock.json").read_text())["packages"]
        self.assertEqual(packages[""]["devDependencies"], package["devDependencies"])
        for name, version in package["devDependencies"].items():
            self.assertEqual(packages["node_modules/" + name]["version"], version)
        for name, item in packages.items():
            if name:
                self.assertTrue(item["resolved"].startswith("https://registry.npmjs.org/"), name)
                self.assertRegex(item["integrity"], r"^sha512-[A-Za-z0-9+/]{86}==$", name)

    def test_pin(self):
        run.pinned()

    def test_update_detection(self):
        pin = dict(version="1.0.0", sha256="a" * 64)
        for version, digest, error in [
            ("1.0.0", "a", None),
            ("1.0.1", "b", "1.0.0 → 1.0.1"),
            ("1.0.0", "b", "SHA-256"),
            ("1.0.0", "", "SHA-256"),
            ("1.0.1-beta.1", "a", "安定版"),
        ]:
            sums = f"{digest * 64} *electron-v{version}-darwin-arm64.zip\n".encode()
            responses = [json.dumps(dict(version=version)).encode(), sums]
            with self.subTest(version=version, digest=digest), patch.object(run, "pinned", return_value=pin), \
                    patch.object(run, "download", side_effect=responses):
                if error:
                    with self.assertRaisesRegex(SystemExit, error):
                        run.check_update()
                else:
                    with patch("sys.stdout", new_callable=io.StringIO) as output:
                        run.check_update()
                    self.assertIn(version, output.getvalue())


class Publish(unittest.TestCase):
    def test_rejects_an_app_built_from_other_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            source, app = Path(tmp) / "app", Path(tmp) / "Multichat.app"
            (source / "sub").mkdir(parents=True)
            (app / "Contents/Resources").mkdir(parents=True)
            (source / "package.json").write_text('{"name": "m", "version": "1.0.0", "main": "sub/main.js", "private": true}')
            (source / "sub/main.js").write_text("one")
            package = b'{"name": "m", "version": "1.0.0", "main": "sub/main.js"}'
            header = json.dumps({"files": {
                "package.json": {"offset": "0", "size": len(package)},
                "sub": {"files": {"main.js": {"offset": str(len(package)), "size": 3}}},
            }}).encode()
            prefix = struct.pack("<4I", 4, len(header) + 8, len(header) + 4, len(header))
            (app / "Contents/Resources/app.asar").write_bytes(prefix + header + package + b"one")
            run.check_source(app, source)
            (source / "sub/main.js").write_text("two")
            with self.assertRaisesRegex(SystemExit, "作り直して"):
                run.check_source(app, source)

    def test_update_feed_points_at_the_published_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "Multichat-9.8.7-arm64.zip"
            archive.write_bytes(b"zip")
            feed = run.manifest("9.8.7", archive, "a" * 64)
        [release] = feed["releases"]
        self.assertEqual({feed["currentRelease"], release["version"], release["updateTo"]["version"]}, {"9.8.7"})
        cask = run.CASK.read_text()
        url = re.search(r'url "(.*)"', cask)[1].replace("#{version}", "9.8.7")
        self.assertEqual(release["updateTo"]["url"], url)
        self.assertEqual((release["updateTo"]["size"], release["updateTo"]["sha256"]), (3, "a" * 64))


class Cask(unittest.TestCase):
    def test_points_at_the_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            cask = Path(tmp) / "multichat.rb"
            cask.write_text(run.CASK.read_text())
            run.point_cask(cask, "9.8.7", "a" * 64)
            text = cask.read_text()
            self.assertIn('  version "9.8.7"\n', text)
            self.assertIn(f'  sha256 "{"a" * 64}"\n', text)
            self.assertEqual(len(text.splitlines()), len(run.CASK.read_text().splitlines()))
            cask.write_text('cask "multichat" do\nend\n')
            with self.assertRaisesRegex(SystemExit, "version"):
                run.point_cask(cask, "9.8.7", "a" * 64)


class Install(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.app = root / "dist/Multichat.app"
        self.installed = root / "Applications/Multichat.app"
        self.backup = self.installed.parent / ".rollback/Multichat.app"
        self.backup.parent.mkdir(mode=0o700, parents=True)
        for path, version in [(self.app, "3"), (self.installed, "2"), (self.backup, "1")]:
            path.mkdir(parents=True)
            (path / "version").write_text(version)

        def copy(tool, src, dst):
            self.assertEqual(tool, "ditto")
            shutil.copytree(src, dst)

        def verify(path, notarized=False):
            version = self.version(path)
            if path == self.installed and version == self.fail_on:
                raise SystemExit("assessment")
            return version

        self.fail_on = None
        mocks = patch.multiple(run, APP=self.app, INSTALLED=self.installed, BACKUP=self.backup,
                               command=copy, check=verify, latest=lambda: "3",
                               signature=lambda path: ("team", self.version(path)))
        mocks.start()
        self.addCleanup(mocks.stop)
        pgrep = patch.object(run.subprocess, "run")
        self.pgrep = pgrep.start()
        self.pgrep.return_value.returncode = 1
        self.addCleanup(pgrep.stop)

    def version(self, path):
        return (path / "version").read_text()

    def expect(self, current, backup):
        self.assertEqual((self.version(self.installed), self.version(self.backup)), (current, backup))
        self.assertEqual(list(self.backup.parent.iterdir()), [self.backup])

    def test_install_repeat_and_rollback(self):
        run.install(False, True)
        self.expect("2", "1")
        run.install(False, False)
        with patch("sys.stdout", new_callable=io.StringIO):
            run.install(False, False)
        self.expect("3", "2")
        with patch.object(run, "latest", side_effect=AssertionError("network during recovery")):
            run.install(True, False)
        self.expect("2", "3")

    def test_first_install_failure(self):
        shutil.rmtree(self.installed)
        shutil.rmtree(self.backup.parent)
        self.fail_on = "3"
        with self.assertRaisesRegex(SystemExit, "assessment"):
            run.install(False, False)
        self.assertFalse(self.installed.exists())
        self.assertFalse(self.backup.exists())

    def test_reject_stale_build_or_different_team(self):
        with patch.object(run, "latest", return_value="4"), self.assertRaisesRegex(SystemExit, "安定版"):
            run.install(False, False)
        with patch.object(run, "signature", side_effect=[("new", "3"), ("old", "2")]), \
                self.assertRaisesRegex(SystemExit, "チーム"):
            run.install(False, False)
        self.expect("2", "1")

    def test_failed_assessment_reverses_both_operations(self):
        for rollback, version in [(False, "3"), (True, "1")]:
            self.fail_on = version
            with self.assertRaisesRegex(SystemExit, "assessment"):
                run.install(rollback, False)
            self.expect("2", "1")

    def test_launch_during_copy_aborts_install(self):
        self.pgrep.side_effect = [run.subprocess.CompletedProcess([], code) for code in (1, 0)]
        with self.assertRaisesRegex(SystemExit, "終了"):
            run.install(False, False)
        self.expect("2", "1")

    def test_concurrent_rollback_is_rejected(self):
        fd = os.open(self.backup.parent, os.O_RDONLY)
        self.addCleanup(os.close, fd)
        run.fcntl.flock(fd, run.fcntl.LOCK_EX)
        with self.assertRaisesRegex(SystemExit, "進行中"):
            run.install(True, False)
        self.expect("2", "1")

    def test_copy_changed_after_check(self):
        with patch.object(run, "signature", side_effect=[("team", v) for v in ("3", "2", "4")]), \
                self.assertRaisesRegex(SystemExit, "コピー"):
            run.install(False, False)
        self.expect("2", "1")

    def test_failed_restore_preserves_displaced_app(self):
        rename = run.rename

        def fail_restore(src, dst, swap):
            if src == self.installed:
                raise OSError("restore")
            rename(src, dst, swap)

        self.fail_on = "3"
        with patch.object(run, "rename", fail_restore), patch("sys.stderr", new_callable=io.StringIO) as error, \
                self.assertRaisesRegex(OSError, "restore"):
            run.install(False, False)
        saved, = self.backup.parent.glob("*/Multichat.app")
        self.assertIn(str(saved), error.getvalue())
        self.assertEqual(self.version(saved), "2")
        self.assertEqual(self.version(self.backup), "1")

    def test_interruption_right_after_swap_keeps_old_app(self):
        rename = run.rename

        def interrupt(*args):
            rename(*args)
            raise KeyboardInterrupt()

        with patch.object(run, "rename", interrupt), patch("sys.stderr", new_callable=io.StringIO) as error, \
                self.assertRaises(KeyboardInterrupt):
            run.install(False, False)
        saved, = self.backup.parent.glob("*/Multichat.app")
        self.assertEqual(self.version(saved), "2")

    def test_source_changed_during_latest_lookup(self):
        def change():
            (self.app / "version").write_text("0")
            return "3"

        with patch.object(run, "latest", change), self.assertRaisesRegex(SystemExit, "エンジン"):
            run.install(False, False)
        self.expect("2", "1")

    def test_interruption_after_rotating_backup_does_not_restore_older_copy(self):
        rename = run.rename

        def interrupt(src, dst, swap):
            rename(src, dst, swap)
            if dst == self.backup:
                raise KeyboardInterrupt()

        with patch.object(run, "rename", interrupt), self.assertRaises(KeyboardInterrupt):
            run.install(False, False)
        self.assertEqual(self.version(self.installed), "3")
        self.assertEqual(self.version(self.backup), "2")
