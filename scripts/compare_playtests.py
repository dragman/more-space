"""Compare policies on matched starting seeds; subsequent RNG paths may diverge."""
import collections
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

baseline = load(root / "runs.jsonl")
policies = {"legacy-ai": baseline}
for agent in ("extraction-first", "explorer", "opportunist", "cautious", "greedy", "hunter", "selective-hunter"):
    policies[agent] = load(root / agent / "runs.jsonl")
for agent, runs in policies.items():
    assert runs.keys() == baseline.keys() and runs
    for seed, y in runs.items():
        x = baseline[seed]
        assert y["agent"] == agent
        assert x["config"] == y["config"] and x["max_turns"] == y["max_turns"]
        assert [(t["team_id"], t["initial_units"]) for t in x["teams"]] == [(t["team_id"], t["initial_units"]) for t in y["teams"]]

print("# Paired policy comparison")
print(f"\n{len(baseline)} identical starting seeds; RNG paths may diverge after actions. Legacy opponents in all runs.")
print("\n| Policy | Full extraction | Mixed | Destroyed | Cap | Median turns | Median cargo extracted | Total cargo extracted | Median units lost |")
print("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
for agent, runs in policies.items():
    rows = list(runs.values())
    counts = collections.Counter(r["terminal"] for r in rows)
    print(f"| {agent} | {counts['extracted']} | {counts['mixed']} | {counts['destroyed']} | {counts['turn_cap']} | "
          f"{statistics.median(r['turns'] for r in rows)} | {statistics.median(team(r)['extracted_value'] for r in rows)} | "
          f"{sum(team(r)['extracted_value'] for r in rows)} | {statistics.median(team(r)['destroyed'] for r in rows)} |")
print("\n| Seed | " + " | ".join(policies) + " |")
print("|" + "---|" * (len(policies) + 1))
print("<!-- Each cell: terminal / turns / extracted cargo -->")
for seed in baseline:
    cells = []
    for runs in policies.values():
        r = runs[seed]
        cells.append(f"{r['terminal']} / {r['turns']} / {team(r)['extracted_value']}")
    print("| " + " | ".join([seed] + cells) + " |")
