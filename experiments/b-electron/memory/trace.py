"""memory-infra の記録（Perfetto の protobuf）から、最後の1回の内訳を MiB で出す。

  python3 -I memory/trace.py <weigh の出力フォルダ> <名前> [深さ]
"""
import json
import sys


def varint(data, at):
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, at
        shift += 7


def fields(data):
    at = 0
    while at < len(data):
        key, at = varint(data, at)
        kind = key & 7
        if kind == 0:
            value, at = varint(data, at)
        elif kind == 1:
            value, at = data[at:at + 8], at + 8
        elif kind == 2:
            size, at = varint(data, at)
            value, at = data[at:at + size], at + size
        elif kind == 5:
            value, at = data[at:at + 4], at + 4
        else:
            raise ValueError(f"wire type {kind}")
        yield key >> 3, value


def dumps(path):
    """pid ごとに、最後に出た記録を返す。番号は perfetto の trace_packet.proto と memory_graph.proto による。"""
    with open(path, "rb") as file:
        trace = memoryview(file.read())
    found = {}
    for _, packet in fields(trace):
        for number, snapshot in fields(packet):
            if number != 73:
                continue
            for key, process in fields(snapshot):
                if key != 3:
                    continue
                pid, nodes = None, {}
                for inner, value in fields(process):
                    if inner == 1:
                        pid = value
                    elif inner == 2:
                        node = {}
                        name = None
                        for part, content in fields(value):
                            if part == 2:
                                name = bytes(content).decode()
                            elif part == 4:
                                node["size"] = content
                            elif part == 5:
                                entry = dict(fields(content))
                                if 3 in entry:
                                    node[bytes(entry[1]).decode()] = entry[3]
                        nodes[name] = node
                found[pid] = nodes
    return found


def main():
    folder, label = sys.argv[1:3]
    depth = int(sys.argv[3]) if len(sys.argv) > 3 else 1
    with open(f"{folder}/{label}.pids.json") as file:
        names = {row["pid"]: row["name"] for row in json.load(file)}
    for pid, nodes in dumps(f"{folder}/{label}.trace.json").items():
        print(f"\n== {names.get(pid, pid)}")
        for name, node in sorted(nodes.items()):
            size = node.get("size", 0)
            if name.count("/") < depth and size >= 1 << 19:
                extra = {k: round(v / (1 << 20), 1) for k, v in node.items() if k.endswith("size") and k != "size" and v >= 1 << 19}
                print(f"{size / (1 << 20):8.1f}  {name}  {extra or ''}")


if __name__ == "__main__":
    main()
