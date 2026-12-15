"""Validate persistent campaign accounting and identity across expeditions."""
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
print("# Persistent campaign comparison")
print("\nExperimental economy: 200 starting credits, 2 credits/HP, hulls 100/160.")
print("Each policy starts with the same two ships and sequential seeds; fleet composition and RNG may diverge.")
print("\n| Agent | Expeditions | Extracted cargo | Repair cost | Replacement cost | Final credits | Hulls | Lost/stranded | Status |")
print("|---|---:|---:|---:|---:|---:|---:|---:|---|")
for path in sorted(root.glob("*.json")):
    report = json.loads(path.read_text())
    assert report["schema_version"] == 1
    assert report["agent"] == path.stem
    credits = 200
    fleet = {1: {"id": 1, "archetype": "scout", "hp": 24},
             2: {"id": 2, "archetype": "dreadnaught", "hp": 32}}
    seen_ids = set(fleet)
    total = repairs = replacements = losses = 0
    for i, row in enumerate(report["rounds"], 1):
        s = row["settlement"]
        assert s["expedition"] == i
        assert int(s["seed"]) == int(report["seed"]) + i - 1
        assert 0 <= s["turns"] <= report["max_turns"]
        assert set(s["deployed"]) == set(fleet)
        returned = {ship["id"]: ship for ship in s["returned"]}
        destroyed, stranded = set(s["destroyed"]), set(s["stranded"])
        assert len(returned) + len(destroyed) + len(stranded) == len(fleet)
        assert set(returned) | destroyed | stranded == set(fleet)
        assert not (set(returned) & destroyed or set(returned) & stranded or destroyed & stranded)
        for id, ship in returned.items():
            assert ship["archetype"] == fleet[id]["archetype"]
            assert 0 < ship["hp"] <= fleet[id]["hp"]
        assert s["credits_before"] == credits
        assert s["credits_after"] == credits + s["extracted_value"]
        credits = s["credits_after"] - row["repair_cost"] - row["replacement_cost"]
        assert credits >= 0 and credits == row["after"]["credits"]
        after = {ship["id"]: ship for ship in row["after"]["fleet"]}
        assert set(returned) <= set(after)
        assert not ((set(after) - set(returned)) & seen_ids)
        for id in returned:
            assert after[id]["archetype"] == returned[id]["archetype"]
            assert after[id]["hp"] >= returned[id]["hp"]
        assert row["repair_cost"] == 2 * sum(after[id]["hp"] - ship["hp"] for id, ship in returned.items())
        assert row["replacement_cost"] == sum({"scout": 100, "dreadnaught": 160}[after[id]["archetype"]] for id in set(after) - set(returned))
        seen_ids.update(after)
        fleet = after
        total += s["extracted_value"]
        repairs += row["repair_cost"]
        replacements += row["replacement_cost"]
        losses += len(destroyed) + len(stranded)
    final = report["final_state"]
    assert final["credits"] == credits
    assert {s["id"]: s for s in final["fleet"]} == fleet
    assert not final["active"]
    assert len(report["rounds"]) <= report["requested_expeditions"]
    assert report["terminal"] == ("bankrupt" if not fleet else "completed")
    if fleet:
        assert len(report["rounds"]) == report["requested_expeditions"]
    print(f"| {report['agent']} | {len(report['rounds'])} | {total} | {repairs} | {replacements} | {credits} | {len(fleet)} | {losses} | {report['terminal']} |")
