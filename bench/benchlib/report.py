"""Records of one or more runs to a Markdown table."""
import json
from collections import Counter

from .stats import percentile, spread

SINGLE = [("startup_ms", "起動 (ms)"), ("memory_mib", "合計 footprint (MiB)"), ("idle_cpu_percent", "待機時 CPU (%)")]
SAMPLED = [("switch", "切替 (ms)"), ("notification", "通知遅延 (ms)")]


def load(path):
    with open(path) as file:
        return [json.loads(line) for line in file if line.strip()]


def number(value):
    return f"{value:.0f}" if abs(value) >= 100 else f"{value:.1f}"


def single_cell(rows):
    values = [r["value"] for r in rows if "error" not in r]
    failed = len(rows) - len(values)
    if not rows:
        return "未検証"
    note = f"、失敗 {failed}/{len(rows)}" if failed else ""
    if not values:
        return f"値なし（失敗 {failed}/{len(rows)}）"
    s = spread(values)
    return f"{number(s['median'])}（{number(s['min'])}–{number(s['max'])}、{s['n']} 回{note}）"


def sampled_cells(records, metric):
    samples = [r for r in records if r["metric"] == f"{metric}_sample"]
    totals = [r for r in records if r["metric"] == f"{metric}_ms"]
    aborted = sum("error" in r for r in totals)
    if not totals:
        return "未検証", "未検証"
    values = [r["value"] for r in samples if "error" not in r]
    failed = len(samples) - len(values)
    note = f"{len(samples)} 回、失敗 {failed}" + (f"、中断 {aborted}/{len(totals)} 走" if aborted else "")
    rounds = [r["p95"] for r in totals if r.get("p95") is not None]
    cells = []
    for percent in (50, 95):
        value = percentile(values, percent, failed)
        extra = f"、各走 {number(min(rounds))}–{number(max(rounds))}" if percent == 95 and len(rounds) > 1 else ""
        cells.append(f"{number(value)}（{note}{extra}）" if value is not None else f"値なし（{note}）")
    return cells


def table(records):
    names = list(dict.fromkeys(r["target"] for r in records))
    by_name = {name: [r for r in records if r["target"] == name] for name in names}
    lines = ["| 項目 | " + " | ".join(names) + " |", "|---" * (len(names) + 1) + "|"]
    for metric, title in SINGLE:
        cells = [single_cell([r for r in by_name[name] if r["metric"] == metric]) for name in names]
        lines.append(f"| {title} | " + " | ".join(cells) + " |")
    for metric, title in SAMPLED:
        columns = [sampled_cells(by_name[name], metric) for name in names]
        for index, percent in enumerate(("p50", "p95")):
            lines.append(f"| {title} {percent} | " + " | ".join(cells[index] for cells in columns) + " |")
    return "\n".join(lines)


def conditions(records):
    lines = []
    for name in dict.fromkeys(r["target"] for r in records):
        rows = [r for r in records if r["target"] == name]
        runs = [r for r in rows if r["metric"] == "run"]
        agents = {p["agent"] for r in rows if r["metric"] == "pages" for p in r["loaded"]}
        loads = [r["load"][0] for r in rows if "load" in r]
        lines.append(f"- {name}: 版 {', '.join(sorted({r['app_version'] for r in runs}))}、macOS {', '.join(sorted({r['macos'] for r in runs}))}、"
                     f"{len(runs)} 走、負荷平均 {min(loads):.1f}–{max(loads):.1f}")
        lines += [f"  - UA: `{agent}`" for agent in sorted(agents)]
        errors = Counter((r["metric"], r["error"]) for r in rows if "error" in r)
        lines += [f"  - 失敗 {count} 件: {metric}: {error}" for (metric, error), count in errors.most_common()]
        killed = [path for r in rows if r["metric"] == "quit" for path in r["killed"]]
        lines += [f"  - 終了に応じず止めたプロセス: {len(killed)}"] if killed else []
        busy = {}
        for r in rows:
            for other in r.get("others", []):
                busy[other["name"]] = max(busy.get(other["name"], 0), other["percent"])
        top = sorted(busy.items(), key=lambda item: -item[1])[:5]
        lines += ["  - ほかに CPU を使っていたもの（待機時の最大）: " + "、".join(f"{n} {p:.0f}%" for n, p in top)] if top else []
    return "\n".join(lines)


def markdown(records):
    return f"{table(records)}\n\n{conditions(records)}\n"
