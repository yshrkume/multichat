"""Adapt a disposable copy of the five-page benchmark. Never edit the checkout or a saved profile."""
import json
from pathlib import Path
import plistlib
import shutil
import sys

root, profiles = map(Path, sys.argv[1:])
bench = root / "bench"
app = root / "app"
shutil.copytree("bench", bench, ignore=shutil.ignore_patterns(".build", "__pycache__"))
shutil.copy(bench / "paired/paired.js", app)


def replace(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        sys.exit(f"unexpected source in {path}")
    path.write_text(text.replace(old, new))


replace(app / "package.json", '"main.js"', '"paired.js"')
# Keep the real atHome guard, trim and unread handlers active on the fixture.
replace(app / "service-preload.js", "const [origin, path, read] =",
        "const origin = /^http:\\/\\/s[1-7]\\.localhost:47100$/.test(self.origin) ? self.origin : null\n"
        "const path = /^\\/$/\nconst [, , read] =")
replace(bench / "page/index.html", 'if (permission === "default") report("permission", { state: await Notification.requestPermission().catch(String) });', '')
# Hidden Multichat pages can report 0 x 0 before their first frame.
replace(bench / "page/index.html", "connect();\nstart();", """connect();
start();
requestAnimationFrame(function visibleSize() {
  if (innerWidth && innerHeight) report("viewport", {width: innerWidth, height: innerHeight});
  else requestAnimationFrame(visibleSize);
});""")
# Cross-check the process tree against the processes new since open, and retain trim coverage.
replace(bench / "benchlib/measure.py", '            "value": round(sum(p["footprint"]', """
            "outside_tree": [os.path.basename(p["path"]) for p in processes
                             if identity(p) not in self.app.before and p not in members
                             and p["path"].startswith(self.target.app + "/")],
            "trimmed": len(set(e["pid"] for e in self.events("trimmed"))),
            "value": round(sum(p["footprint"]""")
with (bench / "benchlib/services.py").open("a") as file:
    file.write('\nCOLORS.update(s6=(0, 165, 185), s7=(205, 175, 20))\n')

# Make target prepare its offline UI and SQLite schema from scratch, in our profile only.
target = bench / "targets/target"
replace(target, "range(1, 6)", "range(1, 8)")
replace(target, '"team": slack_team()', '"team": "app"')
replace(target, "self.home = os.path.join(LAB, name)", f"self.home = {str(profiles)!r}")
ferdium = json.loads((bench / "targets/ferdium-7.2.3.json").read_text())
bundle = Path(ferdium["app"]).expanduser()
info = plistlib.loads((bundle / "Contents/Info.plist").read_bytes())
if info["CFBundleIdentifier"] != "dev.yshrkume.multichat.ferdium-7-2-3" or info["CFBundleShortVersionString"] != "7.2.3":
    sys.exit("expected the isolated 7.2.3 bundle")
ferdium["dataDir"] = str(profiles / "data/test")
(root / "ferdium.json").write_text(json.dumps(ferdium))
(root / "multichat.json").write_text(json.dumps({
    "name": "multichat", "app": str(root / "release/dist/Multichat Verify.app"),
    "dataDir": str(profiles / "multichat"), "args": ["--config", "{config}"], "config": {}
}))
