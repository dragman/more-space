import json
import pathlib
import statistics
import sys
from collections import defaultdict
from summarise_campaigns import validate, modules

groups = defaultdict(list)
seeds = defaultdict(set)
for path in sorted(pathlib.Path(sys.argv[1]).glob("*.json")):
    r = json.loads(path.read_text())
    assert r["schema_version"] == 1
    slots = r["rival_slots"]
    assert r["seed"] not in seeds[slots]
    seeds[slots].add(r["seed"])
    owners = {o["owner"]:o for o in r["owners"]}
    assert set(owners) == set(range(5))
    histories = {i:{row["settlement"]["seed"]:row for row in o["rounds"]} for i,o in owners.items()}
    for i,o in owners.items():
        assert len(histories[i]) == len(o["rounds"])
        validate(dict(o, schema_version=4, seed=r["seed"], max_turns=r["max_turns"],
                      requested_expeditions=r["requested_expeditions"],
                      terminal="completed" if o["final_state"]["fleet"] else "bankrupt"), shared=True)
    current = {i: {} for i in owners}
    seen = set()
    transfers = 0
    for offset,e in enumerate(r["encounters"]):
        assert int(e["seed"]) == int(r["seed"])+offset
        assert 0 <= e["turns"] <= r["max_turns"]
        participants = list(e["participants"].values())
        assert participants[0] == 0 and len(set(participants)) == len(participants)
        assert len(participants) <= slots+1
        assert e["barbarian_teams"] + len(participants) == 5
        rows = {i:histories[i].pop(e["seed"]) for i in participants}
        lost = {}
        before_global = {}
        for i,row in rows.items():
            before = row["before"]
            fitted = modules({s["id"]:s for s in before["fleet"]})
            held = fitted | {m["id"]:m for m in before["stash"]}
            assert not set(held)&set(before_global)
            before_global.update(held)
            fresh = set(held)-set(current[i])
            assert not fresh&seen
            seen.update(fresh)
            settlement = row["settlement"]
            assert settlement["turns"] == e["turns"]
            lost_ships = set(settlement["destroyed"])|set(settlement["stranded"])
            for s in before["fleet"]:
                if s["id"] in lost_ships:
                    for m in s["modules"].values():
                        lost[m["id"]] = (i,m)
        recovered = set()
        for i,row in rows.items():
            for m in row["settlement"]["recovered_modules"]:
                mid = m["id"]
                assert mid not in recovered
                recovered.add(mid)
                if mid in seen:
                    assert mid in lost
                    origin,old = lost[mid]
                    assert old["kind"] == m["kind"] and old["integrity"] >= m["integrity"]
                    transfers += origin != i
                seen.add(mid)
            after = row["after"]
            current[i] = modules({s["id"]:s for s in after["fleet"]}) | {m["id"]:m for m in after["stash"]}
        ids = [mid for items in current.values() for mid in items]
        assert len(ids) == len(set(ids))
    assert all(not h for h in histories.values())
    assert len(r["encounters"]) <= r["requested_expeditions"]
    if owners[0]["final_state"]["fleet"]: assert len(r["encounters"]) == r["requested_expeditions"]
    groups[slots].append((r, transfers))
assert set(groups)=={0,2,4} and seeds[0]==seeds[2]==seeds[4]
print("# Persistent rival ecosystem")
print("\n| Rival slots | Campaigns | Mean encounters | Focal median wealth | Focal bankruptcies | Mean rival bankruptcies | Mean cross-owner module transfers | Mean actual rival teams |")
print("|---:|---:|---:|---:|---:|---:|---:|---:|")
for slots,rows in sorted(groups.items()):
    reports=[r for r,_ in rows]
    focal=[r["owners"][0]["final_state"] for r in reports]
    encounters=[e for r in reports for e in r["encounters"]]
    print(f"| {slots} | {len(rows)} | {statistics.mean(len(r['encounters']) for r in reports):.1f} | {statistics.median(o['asset_value'] for o in focal):.1f} | {sum(not o['fleet'] for o in focal)}/{len(rows)} | {statistics.mean(sum(not o['final_state']['fleet'] for o in r['owners'][1:]) for r in reports):.1f} | {statistics.mean(t for _,t in rows):.1f} | {statistics.mean(len(e['participants'])-1 for e in encounters):.2f} |")
print("\n| Rival slots | Owner | Tactical | Strategic | Mean participations | Median wealth | Median hulls | Bankruptcies |")
print("|---:|---:|---|---|---:|---:|---:|---:|")
for slots,rows in sorted(groups.items()):
    for i in range(5):
        os=[r["owners"][i] for r,_ in rows]
        print(f"| {slots} | {i} | {os[0]['agent']} | {os[0]['strategy']} | {statistics.mean(len(o['rounds']) for o in os):.1f} | {statistics.median(o['final_state']['asset_value'] for o in os):.1f} | {statistics.median(len(o['final_state']['fleet']) for o in os):.1f} | {sum(not o['final_state']['fleet'] for o in os)}/{len(os)} |")
