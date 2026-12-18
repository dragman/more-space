#!/usr/bin/env python3
"""Matched-seed, offline fleet economy experiments; no network or dependencies.

Build with cargo build --release --bin playtest first. Not a per-PR browser gate.
"""
import argparse
import concurrent.futures
import itertools
import json
import pathlib
import statistics
import subprocess

BASE_SCENARIOS = ("equal", "wealthy", "heavy", "underdog", "predation")
SCENARIOS = (*BASE_SCENARIOS, "wealthy-scavenger", "heavy-scavenger")
RULES = ("baseline", "pressure", "linear", "progressive")


def run(task):
    binary, seed, scenario, rule, expeditions, max_turns = task
    result = subprocess.run(
        [binary, "economy", "--seed", str(seed), "--scenario", scenario,
         "--rule", rule, "--expeditions", str(expeditions), "--max-turns", str(max_turns)],
        text=True, capture_output=True, check=True,
    )
    return json.loads(result.stdout)


def summarise(results):
    rows = []
    for scenario in SCENARIOS:
        for rule in RULES:
            reports = [r for r in results if r["scenario"] == scenario.replace("-", "_") and r["rule"] == rule]
            if not reports:
                continue
            rounds = [v for r in reports for v in r["rounds"]]
            owners = [v for r in rounds for v in r["owners"]]
            focal = [v for v in owners if v["owner"] == 0]
            final = [r["final_state"] for r in reports]
            wealth_share = lambda portfolios, i: portfolios[i]["assets"] / max(1, sum(p["assets"] for p in portfolios))
            mean = statistics.mean
            rows.append({
                "scenario": scenario, "rule": rule, "campaigns": len(reports),
                "expeditions": len(rounds), "completed_campaigns": sum(r["ending"] == "completed" for r in reports),
                "initial_focal_share": mean(wealth_share(r["initial"], 0) for r in reports),
                "final_focal_share": mean(wealth_share(p, 0) for p in final),
                "focal_still_leads": sum(p[0]["assets"] == max(v["assets"] for v in p) for p in final),
                "final_top_share": mean(max(wealth_share(p, i) for i in range(len(p))) for p in final),
                "viable_owners": mean(sum(p["viable"] for p in portfolios) for portfolios in final),
                "focal_viable": sum(p[0]["viable"] for p in final),
                "leader_changes": mean(r["leader_changes"] for r in reports),
                "combat_turn_pct": 100 * sum(r["combat_turns"] for r in reports) / max(1, sum(r["turns"] for r in reports)),
                "focal_mean_deployment": mean(o["deployed"] for o in focal) if focal else 0,
                "focal_max_deployment": max((o["deployed"] for o in focal), default=0),
                "destroyed": sum(o["destroyed"] for o in owners),
                "stranded": sum(o["stranded"] for o in owners),
                "deployed": sum(o["deployed"] for o in owners),
                "loot_recoveries": sum(r["loot_recoveries"] for r in rounds),
                "fees": sum(o["launch_fee"] for o in owners),
            })
    return rows


def report(rows):
    lines = [
        "# Campaign economy experiment",
        "",
        "| Start | Rule | Runs | Expeditions | Focal wealth share (start → end) | Focal leads at end | Viable owners / 5 | Combat turns | Stranded / deployed |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in rows:
        lines.append(
            f"| {r['scenario']} | {r['rule']} | {r['campaigns']} | {r['expeditions']} | "
            f"{r['initial_focal_share']:.0%} → {r['final_focal_share']:.0%} | "
            f"{r['focal_still_leads']}/{r['campaigns']} | {r['viable_owners']:.1f} | "
            f"{r['combat_turn_pct']:.1f}% | {r['stranded']}/{r['deployed']} |"
        )
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default="target/release/playtest")
    parser.add_argument("--seed-start", type=int, default=42)
    parser.add_argument("--seeds", type=int, default=10)
    parser.add_argument("--expeditions", type=int, default=50)
    parser.add_argument("--max-turns", type=int, default=90)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--scenarios", nargs="+", choices=SCENARIOS, default=BASE_SCENARIOS)
    parser.add_argument("--rules", nargs="+", choices=RULES, default=RULES)
    parser.add_argument("--out", type=pathlib.Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.seeds <= 100 or not 1 <= args.expeditions <= 100 or not 1 <= args.max_turns <= 120 or args.workers < 1:
        parser.error("invalid experiment bounds")
    args.out.mkdir(parents=True, exist_ok=True)
    tasks = [
        (args.binary, seed, scenario, rule, args.expeditions, args.max_turns)
        for seed, scenario, rule in itertools.product(
            range(args.seed_start, args.seed_start + args.seeds), args.scenarios, args.rules
        )
    ]
    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        # Write each report as soon as it finishes, including in partial runs.
        with (args.out / "runs.jsonl").open("w") as output:
            pending = {pool.submit(run, task): task for task in tasks}
            for future in concurrent.futures.as_completed(pending):
                task = pending[future]
                try:
                    result = future.result()
                except subprocess.CalledProcessError as error:
                    raise RuntimeError(f"failed {task}: {error.stderr}") from error
                results.append(result)
                output.write(json.dumps(result, separators=(",", ":")) + "\n")
                output.flush()
                if len(results) % 20 == 0 or len(results) == len(tasks):
                    print(f"{len(results)}/{len(tasks)} campaigns completed", flush=True)
    rows = summarise(results)
    (args.out / "summary.json").write_text(json.dumps(rows, indent=2) + "\n")
    (args.out / "summary.md").write_text(report(rows) + "\n")
    print(report(rows))


if __name__ == "__main__":
    main()
