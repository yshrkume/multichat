#!/usr/bin/env python3
"""Summarise how background pages behaved, from the server log and one app log per window state.

  usage: experiments/a-webkit/matrix.py <server.jsonl> <since ms> <until ms> <state>=<app.jsonl> ...

For each window state and page: receive delay (server send to page) and notification delay
(server send to UNUserNotificationCenter accepting it) as p50/max in ms, messages lost, the
longest pause of a 100 ms timer, and timer ticks and frames per second.
"""
import json, statistics as st, sys

rows = [json.loads(l) for l in open(sys.argv[1])]
since, until = float(sys.argv[2]), float(sys.argv[3])
sent = {r["seq"]: r for r in rows if r["event"] == "sent" and since <= r["t"] <= until}
print("| 窓 | ページ | 送信 | 受信漏れ | 受信遅延 p50/最大 ms | 通知遅延 p50/最大 ms | 100ms タイマー 回/秒 | 最長の停止 ms | 描画 回/秒 | visibility |")
print("|---|---|--:|--:|--:|--:|--:|--:|--:|---|")
for arg in sys.argv[4:]:
    state, path = arg.split("=", 1)
    app = [json.loads(l) for l in open(path)]
    launched = max(r["t"] for r in app if r["event"] == "launched")
    for page in [r["service"] for r in app if r["event"] == "loaded" and r["t"] > launched]:
        host = f"{page}-{state}"
        acks = {r["seq"]: r for r in rows if r["event"] == "ack" and r["service"] == host and r["seq"] in sent}
        notes = {int(r["tag"]): r["t"] for r in app if r["event"] == "notification" and r["service"] == page and int(r["tag"]) in sent}
        due = [s for s, r in sent.items() if host in r["to"]]
        lost = [s for s in due if s not in acks]
        if not acks:
            print(f"| {state} | {page} | {len(due)} | {len(lost)} | | | | | | |"); continue
        recv = [a["page"] - a["sent"] for a in acks.values()]
        note = [notes[s] - acks[s]["sent"] for s in acks if s in notes]
        span = sum(a["span"] for a in acks.values()) / 1000
        f = lambda v: f"{st.median(v):.0f} / {max(v):.0f}" if v else "なし"
        print(f"| {state} | {page} | {len(due)} | {len(lost)} | {f(recv)} | {f(note)}（{len(note)}件） | {sum(a['ticks'] for a in acks.values())/span:.2f} | {max(a['gap'] for a in acks.values()):.0f} | {sum(a['frames'] for a in acks.values())/span:.1f} | {'/'.join(sorted({a['visibility'] for a in acks.values()}))} |")
