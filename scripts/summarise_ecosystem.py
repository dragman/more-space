"""Matched tactical ecosystem comparisons, including all-team outcomes."""
import json
import pathlib
import statistics
import sys
from collections import defaultdict

root = pathlib.Path(sys.argv[1])
groups = defaultdict(list)
starts = {}
for path in sorted(root.glob("*.jsonl")):
    for line in path.read_text().splitlines():
        r = json.loads(line)
        key = (r["population"], r["agent"])
        assert r["seed"] not in {x["seed"] for x in groups[key]}
        groups[key].append(r)
        start = (r["config"], [(t["team_id"], t["initial_units"]) for t in r["teams"]])
        assert starts.setdefault(r["seed"], start) == start
        assert len(r["team_policies"]) == len(r["teams"])
        assert r["team_policies"]["0"] == r["agent"]
        assert "legacy-ai" not in r["team_policies"].values()
        assert r["turns"] <= r["max_turns"]
        assert r["turns"] == r["max_turns"] or all(t["remaining"] == 0 for t in r["teams"])
        for t in r["teams"]:
            assert t["initial_units"] == t["extracted"] + t["destroyed"] + t["remaining"]
            assert t["recovered_value"] == t["extracted_value"] + t["lost_value"] + t["carried_value"]
        assert sum(t["damage_dealt"] for t in r["teams"]) == sum(t["damage_taken"] for t in r["teams"])
assert groups and all({r["seed"] for r in rows} == set(starts) for rows in groups.values())
print("# Mixed-agent tactical ecosystem")
print("\nAll teams use restricted observations; each expedition ends when all fleets resolve or the cap is reached. Identical starting seeds; automatic combat and cooldown-based active scans.")
print("\n| Opponents | Focal policy | Runs | Full extraction | Cash per run | Cash per initial hull | Hulls lost (%) | Damage dealt per run | All-team cash per run | All-team hull losses (%) |")
print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
for (pop,agent),rows in sorted(groups.items()):
    focal = [next(t for t in r["teams"] if t["team_id"]==0) for r in rows]
    everyone = [t for r in rows for t in r["teams"]]
    cash = sum(t["extracted_value"] for t in focal)
    hulls = sum(t["initial_units"] for t in focal)
    loss = sum(t["destroyed"] for t in focal)
    full = sum(t["initial_units"]==t["extracted"] for t in focal)
    print(f"| {pop} | {agent} | {len(rows)} | {full} | {cash/len(rows):.1f} | {cash/hulls:.1f} | {100*loss/hulls:.1f} | {statistics.mean(t['damage_dealt'] for t in focal):.1f} | {sum(t['extracted_value'] for t in everyone)/len(rows):.1f} | {100*sum(t['destroyed'] for t in everyone)/sum(t['initial_units'] for t in everyone):.1f} |")
