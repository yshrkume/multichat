"""Which build is being measured. An app that someone rebuilds between two runs would give two apps one name."""
import hashlib
import json
import os

PINNED = os.path.expanduser("~/multichat-lab/bench/pinned")


def digest(app):
    """One sha256 over the name, kind and content of everything in the bundle."""
    whole = hashlib.sha256()
    for folder, folders, files in os.walk(app):
        folders.sort()
        for name in sorted(files + [f for f in folders if os.path.islink(os.path.join(folder, f))]):
            path = os.path.join(folder, name)
            if os.path.islink(path):
                content = "link " + os.readlink(path)
            else:
                with open(path, "rb") as file:
                    content = hashlib.file_digest(file, "sha256").hexdigest()
            whole.update(f"{os.path.relpath(path, app)}\0{content}\n".encode())
    return whole.hexdigest()


def pin_of(app):
    """What bench/targets/pin wrote when it made this copy, or None for an app that lives elsewhere."""
    if not app.startswith(PINNED + os.sep):
        return None
    with open(os.path.join(PINNED, os.path.relpath(app, PINNED).split(os.sep)[0], "pin.json")) as file:
        return json.load(file)


def check(app):
    """The app's digest. A pinned copy must still be what was pinned."""
    found = digest(app)
    pin = pin_of(app)
    if pin and pin["bundle_sha256"] != found:
        raise SystemExit(f"bench: {app} is not what was pinned at {pin['copied_at']}")
    return found
