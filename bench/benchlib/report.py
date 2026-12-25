"""Records of one or more runs to a Markdown table."""
import json
from collections import Counter

from .stats import percentile, spread

SINGLE = [("startup_ms", "起動 (ms)"), ("memory_mib", "合計 footprint (MiB)"), ("idle_cpu_percent", "待機時 CPU (%)")]
TOO_BUSY = "負荷が高く測れない"
SAMPLED = [("switch", "切替 (ms)"), ("notification", "通知遅延 (ms)")]


def load(path):
    with open(path) as file:
        return [json.loads(line) for line in file if line.strip()]


def run_of(row):
    return row["target"], row["round"], row.get("attempt", 0)


def noisy_runs(records):
    """The runs in which another process kept a CPU core busy, with those processes."""
    return {run_of(r): r["noisy"] for r in records if r["metric"] == "load" and r["noisy"]}


def touched_runs(records):
    """The runs that stopped because someone used the Mac."""
    return {run_of(r) for r in records if r["metric"] == "load" and r.get("touched")}


def blocked_runs(records):
    """The runs in which something else hid the app, with its name."""
    return {run_of(r): r["blocked"] for r in records if r["metric"] == "load" and r.get("blocked")}


def cut_runs(records):
    """The runs that were stopped before every metric had a value or a reason, or that never got as far as the app."""
    return {run_of(r) for r in records} - {run_of(r) for r in records if r["metric"] == "load" and r.get("finished", True)}


def void_runs(records):
    """The runs that someone set aside by hand, with the reason."""
    return {run_of(r): r["reason"] for r in records if r["metric"] == "void"}


def usable(records):
    """Without the runs that say nothing about the app. Its own failures stay."""
    dropped = {*noisy_runs(records), *touched_runs(records), *blocked_runs(records), *cut_runs(records), *void_runs(records)}
    return [r for r in records if run_of(r) not in dropped]


def unresolved(records):
    """Targets with a round that another process spoilt however often it was repeated."""
    settled = {run_of(r)[:2] for r in usable(records)}
    return {target for target, number, _ in set(noisy_runs(records)) - set(void_runs(records)) if (target, number) not in settled}


def left(records, names, rounds):
    """The rounds of each target that still lack a usable run."""
    settled = {run_of(r)[:2] for r in usable(records)}
    return [(name, number) for number in range(rounds) for name in names if (name, number) not in settled]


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


def dropped_cell(records):
    void = Counter(void_runs(records).values())
    records = [r for r in records if run_of(r) not in void_runs(records)]
    noisy, touched, blocked, cut = noisy_runs(records), touched_runs(records), blocked_runs(records), cut_runs(records)
    worst = {}
    for process in (p for found in noisy.values() for p in found):
        worst[process["name"]] = max(worst.get(process["name"], 0), process["percent"])
    names = "、".join(f"{name} {percent:.0f}%" for name, percent in sorted(worst.items(), key=lambda item: -item[1]))
    parts = [f"{reason} {count}" for reason, count in void.items()]
    parts += [f"負荷 {len(noisy)}（{names}）"] if noisy else []
    parts += [f"持ち主の入力 {len(touched)}"] if touched else []
    parts += [f"画面が隠れた {len(blocked)}（{'、'.join(sorted(set().union(*blocked.values())))}）"] if blocked else []
    parts += [f"途中で停止 {len(cut)}"] if cut else []
    return "、".join(parts) or "0"


def table(records):
    """A run that was spoilt from outside counts for nothing but the last row. A target that never got a quiet one has no numbers."""
    names = list(dict.fromkeys(r["target"] for r in records))
    hopeless = unresolved(records)
    by_name = {name: [r for r in usable(records) if r["target"] == name] for name in names}
    lines = ["| 項目 | " + " | ".join(names) + " |", "|---" * (len(names) + 1) + "|"]
    for metric, title in SINGLE:
        cells = [TOO_BUSY if name in hopeless else single_cell([r for r in by_name[name] if r["metric"] == metric]) for name in names]
        lines.append(f"| {title} | " + " | ".join(cells) + " |")
    for metric, title in SAMPLED:
        columns = [[TOO_BUSY] * 2 if name in hopeless else sampled_cells(by_name[name], metric) for name in names]
        for index, percent in enumerate(("p50", "p95")):
            lines.append(f"| {title} {percent} | " + " | ".join(cells[index] for cells in columns) + " |")
    lines.append("| 外した回 | " + " | ".join(dropped_cell([r for r in records if r["target"] == name]) for name in names) + " |")
    return "\n".join(lines)


def conditions(records):
    lines = []
    for name in dict.fromkeys(r["target"] for r in records):
        rows = [r for r in records if r["target"] == name]
        runs = [r for r in rows if r["metric"] == "run"]
        builds = {r.get("app_sha256", "記録なし")[:12] for r in usable(rows) if r["metric"] == "run"}
        agents = {p["agent"] for r in rows if r["metric"] == "pages" for p in r["loaded"]}
        loads = [r["load"][0] for r in rows if "load" in r]
        lines.append(f"- {name}: 版 {', '.join(sorted({r['app_version'] for r in runs}))}、macOS {', '.join(sorted({r['macos'] for r in runs}))}、"
                     f"{len(runs)} 走、負荷平均 {min(loads):.1f}–{max(loads):.1f}")
        lines += [f"  - アプリの sha256: {'、'.join(sorted(builds))}"] if builds else []
        lines += [f"  - UA: `{agent}`" for agent in sorted(agents)]
        errors = Counter((r["metric"], r["error"]) for r in usable(rows) if "error" in r)
        lines += [f"  - 失敗 {count} 件: {metric}: {error}" for (metric, error), count in errors.most_common()]
        killed = [path for r in rows if r["metric"] == "quit" for path in r["killed"]]
        lines += [f"  - 終了に応じず止めたプロセス: {len(killed)}"] if killed else []
        busy = {}
        for r in rows:
            for other in r.get("busiest", []):
                busy[other["name"]] = max(busy.get(other["name"], 0), other["percent"])
        top = sorted(busy.items(), key=lambda item: -item[1])[:5]
        lines += ["  - ほかに CPU を使っていたもの（10 秒平均の最大）: " + "、".join(f"{n} {p:.0f}%" for n, p in top)] if top else []
    return "\n".join(lines)


def without_noise(records):
    """For a comparison that was stopped early: the quiet runs so far count although others are still open."""
    noisy = noisy_runs(records)
    return [r for r in records if run_of(r) not in noisy]


def memory_runs(records):
    """The good footprint rows of each target, smallest total first."""
    found = {}
    for row in usable(records):
        if row["metric"] == "memory_mib" and "error" not in row:
            found.setdefault(row["target"], []).append(row)
    return {name: sorted(rows, key=lambda r: r["value"]) for name, rows in found.items() if name not in unresolved(records)}


def breakdown(records):
    """Which processes make up the footprint, in the run with the median total."""
    lines = ["| 対象 | プロセス | 数 | 計 (MiB) | 1つずつ (MiB) |", "|---|---|---|---|---|"]
    for name, rows in memory_runs(records).items():
        kinds = {}
        for process in rows[(len(rows) - 1) // 2].get("processes", []):
            kinds.setdefault(process["name"], []).append(process["mib"])
        for kind, sizes in sorted(kinds.items(), key=lambda item: -sum(item[1])):
            each = "、".join(number(size) for size in sorted(sizes, reverse=True))
            lines.append(f"| {name} | {kind} | {len(sizes)} | {number(sum(sizes))} | {each} |")
    return "\n".join(lines)


def shares(records, base):
    """Median footprint of each target as a share of the base's."""
    medians = {name: spread([r["value"] for r in rows])["median"] for name, rows in memory_runs(records).items()}
    if base not in medians:
        return f"{base} の合計 footprint がないので、割合は出せない。"
    return "\n".join([f"| 対象 | 合計 footprint の中央値 (MiB) | {base} に対する割合 |", "|---|---|---|",
                      *(f"| {name} | {number(median)} | {100 * median / medians[base]:.1f}% |" for name, median in medians.items())])


def markdown(records, base=None):
    parts = [table(records), *([shares(records, base)] if base else []), breakdown(records), conditions(records)]
    return "\n\n".join(parts) + "\n"
