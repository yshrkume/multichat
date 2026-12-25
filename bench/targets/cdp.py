"""A minimal Chrome DevTools Protocol client: evaluate JavaScript in one page."""
import base64
import json
import os
import socket
import struct
import time
import urllib.request


def port(data_dir, timeout=30):
    """The port chosen for --remote-debugging-port=0."""
    path = os.path.join(data_dir, "DevToolsActivePort")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with open(path) as file:
                return int(file.readline())
        except (FileNotFoundError, ValueError):
            time.sleep(0.1)
    raise TimeoutError(f"no {path}")


def pages(number):
    return json.loads(request(number, "list"))


def request(number, action, method="GET"):
    """list, new?<url>, activate/<id> or close/<id>."""
    with urllib.request.urlopen(urllib.request.Request(
            f"http://127.0.0.1:{number}/json/{action}", method=method), timeout=5) as reply:
        return reply.read()


def _read(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise ConnectionError("the page closed the connection")
        data += chunk
    return data


def call(page, method, **params):
    number, path = page["webSocketDebuggerUrl"].removeprefix("ws://").split("/", 1)
    host, number = number.split(":")
    with socket.create_connection((host, int(number)), timeout=20) as sock:
        key = base64.b64encode(os.urandom(16)).decode()
        sock.sendall((f"GET /{path} HTTP/1.1\r\nHost: {host}:{number}\r\nUpgrade: websocket\r\n"
                      f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        reply = b""
        while not reply.endswith(b"\r\n\r\n"):
            reply += _read(sock, 1)
        if b" 101 " not in reply.split(b"\r\n")[0]:
            raise ConnectionError(reply.split(b"\r\n")[0].decode())
        payload = json.dumps({"id": 1, "method": method, "params": params}).encode()
        mask = os.urandom(4)
        size = len(payload)
        head = struct.pack("!BB", 0x81, 0x80 | size) if size < 126 else struct.pack("!BBH", 0x81, 0x80 | 126, size)
        sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
        while True:
            message = b""
            final = False
            while not final:
                first, size = _read(sock, 2)
                final = bool(first & 0x80)
                if size == 126:
                    size, = struct.unpack("!H", _read(sock, 2))
                elif size == 127:
                    size, = struct.unpack("!Q", _read(sock, 8))
                message += _read(sock, size)
            reply = json.loads(message)
            if reply.get("id") == 1:
                if "error" in reply:
                    raise RuntimeError(reply["error"]["message"])
                return reply["result"]


def evaluate(page, expression):
    result = call(page, "Runtime.evaluate", expression=expression, awaitPromise=True, returnByValue=True)
    if "exceptionDetails" in result:
        raise RuntimeError(result["exceptionDetails"].get("exception", {}).get("description", "JavaScript failed"))
    return result["result"].get("value")
