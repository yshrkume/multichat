"""Same-length edits to one file inside an Electron asar archive."""
import hashlib
import json
import struct


def _hashes(data, block_size):
    blocks = [data[i:i + block_size] for i in range(0, len(data), block_size)] or [b""]
    return hashlib.sha256(data).hexdigest(), [hashlib.sha256(b).hexdigest() for b in blocks]


def read_header(archive):
    archive.seek(0)
    _, header_size, _, json_size = struct.unpack("<4I", archive.read(16))
    return json.loads(archive.read(json_size)), json_size, 8 + header_size


def patch(path, edits):
    """Apply {file: [(old, new), ...]}. Return the new header hash for Info.plist.

    Lengths never change, so every offset in the archive stays valid. Each old text must
    occur exactly once: a new release that moves it must fail here, not run unpatched.
    """
    with open(path, "r+b") as archive:
        header, json_size, base = read_header(archive)
        for name, pairs in edits.items():
            entry = header["files"]
            for part in name.split("/"):
                entry = entry[part] if part in entry else entry["files"][part]
            start = base + int(entry["offset"])
            archive.seek(start)
            data = archive.read(entry["size"])
            for old, new in pairs:
                if len(old) != len(new):
                    raise ValueError(f"{name}: {old!r} and {new!r} differ in length")
                if data.count(old) != 1:
                    raise ValueError(f"{name}: expected {old!r} once, found {data.count(old)}")
                data = data.replace(old, new)
            digest, blocks = _hashes(data, entry["integrity"]["blockSize"])
            entry["integrity"].update(hash=digest, blocks=blocks)
            archive.seek(start)
            archive.write(data)
        text = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode()
        if len(text) != json_size:
            raise ValueError(f"header length changed: {json_size} to {len(text)}")
        archive.seek(16)
        archive.write(text)
    return hashlib.sha256(text).hexdigest()
