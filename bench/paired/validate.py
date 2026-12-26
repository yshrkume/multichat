"""Reject incomplete or incomparable measurements before printing a comparison."""
import json
from pathlib import Path
import sys

folder = Path(sys.argv[1])
number = int(sys.argv[2]) if len(sys.argv) > 2 else 0
records = [r for r in map(json.loads, (folder / 'records.jsonl').read_text().splitlines()) if r['round'] == number]
for target in ('ferdium-7.2.3', 'multichat'):
    memory = [r for r in records if r['target'] == target and r.get('metric') == 'memory_mib']
    if len(memory) != 1 or memory[0].get('outside_tree') != []:
        sys.exit(f'{target}: missing, duplicate or incomplete process sample')
    sample = memory[0]
    log = folder / f"serve-{target}-{sample['round']}-{sample['attempt']}.jsonl"
    events = map(json.loads, log.read_text().splitlines())
    sizes = sorted((e['service'], e['width'], e['height']) for e in events if e['event'] == 'viewport')
    if sizes != [(f's{i}', 1280, 800) for i in range(1, 8)]:
        sys.exit(f'{target}: expected seven 1280x800 pages, found {sizes}')
