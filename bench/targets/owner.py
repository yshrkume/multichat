"""What belongs to the owner's own Ferdium and Chrome."""
import os

HOME = os.path.expanduser("~")
LIBRARY = os.path.join(HOME, "Library")
FERDIUM_ID = "org.ferdium.ferdium-app"
CHROME_ID = "com.google.Chrome"
ROOTS = {
    "ferdium": [
        "/Applications/Ferdium.app",
        f"{LIBRARY}/Application Support/Ferdium",
        f"{LIBRARY}/Preferences/{FERDIUM_ID}.plist",
        f"{LIBRARY}/Caches/{FERDIUM_ID}",
        f"{LIBRARY}/Caches/{FERDIUM_ID}.ShipIt",
        f"{LIBRARY}/Caches/ferdium-updater",
        f"{LIBRARY}/HTTPStorages/{FERDIUM_ID}",
        f"{LIBRARY}/Saved Application State/{FERDIUM_ID}.savedState",
        f"{LIBRARY}/Logs/Ferdium",
    ],
    "chrome": [
        f"{LIBRARY}/Application Support/Google/Chrome",
        f"{LIBRARY}/Preferences/{CHROME_ID}.plist",
        f"{LIBRARY}/Caches/Google/Chrome",
        f"{LIBRARY}/HTTPStorages/{CHROME_ID}",
        f"{LIBRARY}/Saved Application State/{CHROME_ID}.savedState",
    ],
    # Every Chrome writes here, whatever its profile. No switch keeps it out.
    "google_shared": [
        f"{LIBRARY}/Application Support/Google/GoogleUpdater",
        f"{LIBRARY}/Application Support/Google/RLZ",
    ],
    "system": [
        f"{LIBRARY}/LaunchAgents",
        f"{LIBRARY}/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist",
    ],
}


def kill_profile():
    """A sandbox-exec profile that kills any process reading or writing the owner's data."""
    rules = []
    for root in ROOTS["ferdium"] + ROOTS["chrome"] + ROOTS["system"]:
        rules.append(f'(deny file-write* (subpath "{root}") (with send-signal SIGKILL))')
        if "/Library/Application Support/" in root:
            rules.append(f'(deny file-read-data (subpath "{root}") (with send-signal SIGKILL))')
    return "(version 1)(allow default)" + "".join(rules)
