"""Validate persistent fleet, module ownership and cash across campaigns."""
import json
import pathlib
import statistics
import sys
from collections import defaultdict

prices = {"improved_weapon":80, "reinforced_armour":60, "advanced_sensors":60, "cargo_expansion":40, "improved_propulsion":100, "stock_weapon":20, "stock_engine":20}
hulls = {"scout":100, "dreadnaught":160}
stock_layout = {
    "scout": {"weapon-negative-x":"stock_weapon", "weapon-positive-x":"stock_weapon"},
    "dreadnaught": {"engine-negative-x":"stock_engine", "engine-positive-x":"stock_engine"},
}
bare_hulls = {hull: price-sum(prices[k] for k in stock_layout[hull].values()) for hull,price in hulls.items()}
def stock_ship(id, hull, hp, first_module_id):
    return {"id":id, "archetype":hull, "hp":hp, "modules":{
        point:{"id":first_module_id+i,"kind":kind,"integrity":100}
        for i,(point,kind) in enumerate(stock_layout[hull].items())
    }}

def modules(fleet):
    result = {}
    for ship in fleet.values():
        for module in ship["modules"].values():
            assert module["id"] not in result
            result[module["id"]] = module
    return result
def module_value(m):
    return prices[m['kind']] - repair_cost(m)
def repair_cost(m):
    assert 0 <= m['integrity'] <= 100
    return (prices[m['kind']] * (100-m['integrity']) + 199)//200
def value(fleet):
    return sum(bare_hulls[s["archetype"]] for s in fleet.values()) + sum(module_value(m) for m in modules(fleet).values())
def validate(report, shared=False):
    assert report["schema_version"] == 4
    peak_fleet = 2
    total_deployed = deployed_capital = expansion = reserve_rounds = 0
    first_loss = recovery_turn = None
    recovery_target = None
    stash = {}
    recovered_count = recovered_value = module_repairs = 0
    credits = 200
    fleet = {1:stock_ship(1,"scout",24,1), 2:stock_ship(2,"dreadnaught",32,3)}
    seen_ships = set(fleet)
    seen_modules = set(modules(fleet))
    cargo = repairs = replacements = spending = lost_equipment = losses = 0
    for i, row in enumerate(report["rounds"], 1):
        before = row["before"]
        deployed = {s["id"]:s for s in before["fleet"]}
        assert deployed.keys() == fleet.keys()
        assert not before["active"]
        before_stash = {m["id"]:m for m in before["stash"]}
        old_modules, new_modules = modules(fleet), modules(deployed)
        assert all(new_modules[k] == m for k,m in old_modules.items())
        fresh = set(new_modules) - set(old_modules)
        fitted_from_stash = fresh & set(stash)
        purchased = fresh - fitted_from_stash
        assert not purchased & seen_modules
        assert row["equipment_cost"] == sum(prices[new_modules[k]["kind"]] for k in purchased)
        assert row["module_repair_cost"] == sum(repair_cost(stash[k]) for k in fitted_from_stash)
        for k in fitted_from_stash:
            assert new_modules[k]["kind"] == stash[k]["kind"] and new_modules[k]["integrity"] == 100
        assert before_stash == {k:m for k,m in stash.items() if k not in fitted_from_stash}
        for k, ship in deployed.items():
            assert ship["archetype"] == fleet[k]["archetype"]
            assert all(ship["modules"][slot] == m for slot,m in fleet[k]["modules"].items())
            assert ship["hp"] >= fleet[k]["hp"]
        assert row["fitting_repair_cost"] == 2 * sum(s["hp"]-fleet[k]["hp"] for k,s in deployed.items())
        credits -= row["equipment_cost"] + row["fitting_repair_cost"] + row["module_repair_cost"]
        module_repairs += row["module_repair_cost"]
        assert credits >= 0 and credits == before["credits"]
        assert before["asset_value"] == credits + value(deployed) + sum(map(module_value,before_stash.values()))
        seen_modules.update(fresh)
        s = row["settlement"]
        assert s["expedition"] == i
        if not shared: assert int(s["seed"]) == int(report["seed"])+i-1
        assert 0 <= s["turns"] <= report["max_turns"]
        deployed_ids = set(s["deployed"])
        assert deployed_ids and deployed_ids <= set(deployed)
        assert len(deployed_ids) <= {'fixed':2,'conservative':2,'expansionist':6,'quality':2,'balanced':4}[report['strategy']]
        if report['strategy'] in ('conservative','quality','balanced') and len(deployed)>1: assert len(deployed_ids)<len(deployed)
        reserve = {k:v for k,v in deployed.items() if k not in deployed_ids}
        deployed = {k:v for k,v in deployed.items() if k in deployed_ids}
        if report["strategy"] == "fixed": assert not reserve
        reserve_rounds += bool(reserve)
        total_deployed += len(deployed)
        deployed_capital += s["deployed_value"]
        returned = {ship["id"]:ship for ship in s["returned"]}
        destroyed, stranded = set(s["destroyed"]), set(s["stranded"])
        assert len(returned)+len(destroyed)+len(stranded) == len(deployed)
        assert set(returned)|destroyed|stranded == set(deployed)
        assert not (set(returned)&destroyed or set(returned)&stranded or destroyed&stranded)
        for k,ship in returned.items():
            assert ship["archetype"] == deployed[k]["archetype"]
            assert ship["modules"] == deployed[k]["modules"]
            assert 0 < ship["hp"] <= deployed[k]["hp"]
        assert s["deployed_value"] == value(deployed)
        assert s["equipment_lost_value"] == sum(module_value(m) for k in destroyed|stranded for m in deployed[k]["modules"].values())
        recovered = {m["id"]:m for m in s["recovered_modules"]}
        assert len(recovered) == len(s["recovered_modules"])
        assert not set(recovered) & (set(modules(returned)) | set(modules(reserve)) | set(before_stash))
        lost_ids = set(modules(deployed))-set(modules(returned))
        if not shared: assert set(recovered) & seen_modules <= lost_ids
        seen_modules.update(recovered)
        assert s["module_pickups"] == len(recovered)+s["module_cargo_lost"]+s["module_cargo_stranded"]
        stash = dict(before_stash, **{}) | recovered
        assert {m["id"]:m for m in row["after"]["stash"]} == stash
        recovered_count += len(recovered)
        recovered_value += sum(map(module_value,recovered.values()))
        assert s["credits_before"] == credits
        assert s["credits_after"] == credits + s["extracted_value"]
        credits = s["credits_after"] - row["repair_cost"] - row["replacement_cost"] - row["expansion_cost"]
        returned = reserve | returned
        after = {ship["id"]:ship for ship in row["after"]["fleet"]}
        assert credits >= 0 and credits == row["after"]["credits"]
        assert set(returned) <= set(after)
        assert not ((set(after)-set(returned)) & seen_ships)
        new_hulls = {k:after[k] for k in set(after)-set(returned)}
        new_stock = modules(new_hulls)
        assert not set(new_stock) & seen_modules
        for ship in new_hulls.values():
            assert {point:m["kind"] for point,m in ship["modules"].items()} == stock_layout[ship["archetype"]]
            assert all(m["integrity"] == 100 for m in ship["modules"].values())
        assert modules(after) == modules(returned) | new_stock
        seen_modules.update(new_stock)
        for k in returned:
            assert after[k]["archetype"] == returned[k]["archetype"]
            assert after[k]["hp"] >= returned[k]["hp"]
        assert row["repair_cost"] == 2*sum(after[k]["hp"]-ship["hp"] for k,ship in returned.items())
        assert row["replacement_cost"] + row["expansion_cost"] == sum(hulls[after[k]["archetype"]] for k in set(after)-set(returned))
        assert len(after) <= 6
        peak_fleet = max(peak_fleet,len(after))
        expansion += row["expansion_cost"]
        if len(destroyed)+len(stranded) >= 2 and first_loss is None:
            first_loss = i
            recovery_target = len(deployed)+len(reserve)
        if first_loss is not None and recovery_turn is None and len(after) >= recovery_target: recovery_turn = i-first_loss
        assert row["after"]["asset_value"] == credits+value(after)+sum(map(module_value,stash.values()))
        seen_ships.update(after)
        fleet = after
        cargo += s["extracted_value"]
        repairs += row["repair_cost"] + row["fitting_repair_cost"]
        replacements += row["replacement_cost"]
        spending += row["equipment_cost"]
        lost_equipment += s["equipment_lost_value"]
        losses += len(destroyed)+len(stranded)
    final = report["final_state"]
    assert final["credits"] == credits and not final["active"] and {m["id"]:m for m in final["stash"]} == stash
    assert {s["id"]:s for s in final["fleet"]} == fleet
    assert final["asset_value"] == credits+value(fleet)+sum(map(module_value,stash.values()))
    assert credits == 200+cargo-repairs-replacements-spending-module_repairs-expansion
    assert len(report["rounds"]) <= report["requested_expeditions"]
    assert report["terminal"] == ("bankrupt" if not fleet else "completed")
    if fleet and not shared: assert len(report["rounds"]) == report["requested_expeditions"]
    return (len(report["rounds"]),cargo,repairs,replacements,spending,lost_equipment,credits,final["asset_value"],losses,int(not fleet),recovered_count,recovered_value,module_repairs,len(fleet),peak_fleet,total_deployed,deployed_capital,expansion,reserve_rounds,first_loss,recovery_turn)

if __name__ == '__main__':
    root = pathlib.Path(sys.argv[1])
    groups = defaultdict(list)
    seeds = defaultdict(set)
    for path in sorted(root.glob("*.json")):
        if path.name == "provenance.json":
            continue
        report = json.loads(path.read_text())
        key = (report["agent"],report["fitting"],report["module_salvage"],report["strategy"])
        assert report["seed"] not in seeds[key]
        seeds[key].add(report["seed"])
        groups[key].append(validate(report))
    assert groups
    for agent,fitting,salvage,strategy in groups:
        if salvage and (agent,fitting,False,strategy) in groups:
            assert seeds[agent,fitting,salvage,strategy] == seeds[agent,fitting,False,strategy]
    print("# Persistent campaign comparison")
    print("\nStarting assets: 460 credits (200 cash, 260 stock-equipped ships). Final assets use replacement prices less module repair costs, not resale prices.")
    print("\n| Agent | Strategy | Fitting | Module salvage | Campaigns | Mean cargo | Mean repairs | Mean replacement | Mean equipment spend | Mean equipment lost | Median final cash | Median final assets | Bankruptcy | Mean modules recovered | Mean recovered value | Mean module repair cost |")
    print("|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for (agent,fitting,salvage,strategy),rows in sorted(groups.items()):
        cols=list(zip(*rows))
        print(f"| {agent} | {strategy} | {fitting} | {salvage} | {len(rows)} | "+" | ".join(f"{statistics.mean(cols[i]):.1f}" for i in range(1,6))+f" | {statistics.median(cols[6]):.1f} | {statistics.median(cols[7]):.1f} | {sum(cols[9])}/{len(rows)} | {statistics.mean(cols[10]):.1f} | {statistics.mean(cols[11]):.1f} | {statistics.mean(cols[12]):.1f} |")

    if any(k[3] != "fixed" for k in groups):
        assert all(seeds[k] == seeds[k[:3]+('fixed',)] for k in groups)
        print("\n# Strategic fleet progression")
        print("\n| Agent | Strategy | Median final hulls | Mean peak hulls | Mean deployed hulls | Mean deployed capital | Mean expansion spend | Cash cargo per 100 cr deployed | Mean reserve rounds | Campaigns losing 2+ hulls in a round | Recovered previous fleet count |")
        print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
        for (agent,fitting,salvage,strategy),rows in sorted(groups.items()):
            cols=list(zip(*rows))
            print(f"| {agent} | {strategy} | {statistics.median(cols[13]):.1f} | {statistics.mean(cols[14]):.1f} | {sum(cols[15])/max(1,sum(cols[0])):.2f} | {sum(cols[16])/max(1,sum(cols[0])):.1f} | {statistics.mean(cols[17]):.1f} | {100*sum(cols[1])/max(1,sum(cols[16])):.1f} | {statistics.mean(cols[18]):.1f} | {sum(x is not None for x in cols[19])} | {sum(x is not None for x in cols[20])} |")
