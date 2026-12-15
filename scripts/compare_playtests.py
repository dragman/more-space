"""Compare identical starting seeds; subsequent RNG paths may diverge."""
import json
import pathlib
import statistics
import sys

root = pathlib.Path(sys.argv[1])
def load(path):
    rows = [json.loads(line) for line in path.read_text().splitlines()]
    result = {r["seed"]: r for r in rows}
    assert len(result) == len(rows)
    return result

def team(r):
    return next(t for t in r["teams"] if t["team_id"] == r["controlled_team"])

a = load(root / "runs.jsonl")
b = load(root / "extraction-first" / "runs.jsonl")
assert a.keys() == b.keys() and a
for seed in a:
    x, y = a[seed], b[seed]
    assert x["agent"] == "legacy-ai" and y["agent"] == "extraction-first"
    assert x["config"] == y["config"] and x["max_turns"] == y["max_turns"]
    assert [(t["team_id"], t["initial_units"]) for t in x["teams"]] == [(t["team_id"], t["initial_units"]) for t in y["teams"]]

print("# Paired policy comparison")
print(f"\n{len(a)} identical starting seeds; RNG paths may diverge after actions. Legacy opponents in both.")
print("\n| Metric | Legacy median | Extraction-first median | Median paired delta (new-old) |")
print("|---|---:|---:|---:|")
for label, fn in [("Turns", lambda r: r["turns"]),
                  ("Units extracted", lambda r: team(r)["extracted"]),
                  ("Units destroyed", lambda r: team(r)["destroyed"]),
                  ("Cargo extracted", lambda r: team(r)["extracted_value"]),
                  ("Cargo recovered", lambda r: team(r)["recovered_value"])]:
    old = [fn(a[k]) for k in a]
    new = [fn(b[k]) for k in a]
    print(f"| {label} | {statistics.median(old)} | {statistics.median(new)} | {statistics.median(y-x for x,y in zip(old,new))} |")
print("\n| Seed | Legacy outcome | Extraction-first outcome | Turns old/new | Cargo extracted old/new |")
print("|---|---|---|---|---|")
for k in a:
    x,y = a[k],b[k]
    print(f"| {k} | {x['terminal']} | {y['terminal']} | {x['turns']}/{y['turns']} | {team(x)['extracted_value']}/{team(y)['extracted_value']} |")
