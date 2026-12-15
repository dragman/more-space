"""Validate batch results and select a bounded sample for supervised review."""
import collections
import json
import pathlib
import statistics
import subprocess
import sys


def player(run):
    return next(t for t in run["teams"] if t["team_id"] == run["controlled_team"])


def main():
    root = pathlib.Path(sys.argv[1])
    executable = sys.argv[2]
    provenance = json.loads((root / "provenance.json").read_text())
    runs = [json.loads(line) for line in (root / "runs.jsonl").read_text().splitlines()]
    assert len(runs) == provenance["runs"]
    assert [int(r["seed"]) for r in runs] == list(
        range(int(provenance["seed_start"]), int(provenance["seed_start"]) + len(runs))
    )
    for run in runs:
        assert run["schema_version"] == 3
        assert 0 <= run["turns"] <= provenance["max_turns"]
        for team in run["teams"]:
            assert team["initial_units"] == team["extracted"] + team["destroyed"] + team["remaining"]
        p = player(run)
        expected = ("turn_cap" if p["remaining"] else "extracted" if not p["destroyed"]
                    else "destroyed" if not p["extracted"] else "mixed")
        assert run["terminal"] == expected
        assert run["extracted_value"] == p["extracted_value"]
        for team in run["teams"]:
            assert team["recovered_value"] == team["extracted_value"] + team["lost_value"] + team["carried_value"]

    agent = runs[0]["agent"]
    assert all(r["agent"] == agent for r in runs)
    ordered = sorted(runs, key=lambda r: (player(r)["recovered_value"], int(r["seed"])))
    selections = [
        ("low recovered value", ordered[0]),
        ("median recovered value", ordered[len(ordered)//2]),
        ("high recovered value", ordered[-1]),
        ("longest expedition", max(runs, key=lambda r: r["turns"])),
        ("most team-0 attacks", max(runs, key=lambda r: player(r)["attacks"])),
    ]
    chosen = {}
    for reason, run in selections:
        chosen.setdefault(run["seed"], []).append(reason)

    counts = collections.Counter(r["terminal"] for r in runs)
    lines = [
        "# Headless playtest review",
        "",
        f"Commit: `{provenance['commit']}`",
        f"Runs: {len(runs)}; first seed: {provenance['seed_start']}; cap: {provenance['max_turns']} turns.",
        f"Toolchain: {provenance['rustc']}",
        "",
        f"Controlled policy: {agent}. {runs[0]['information_model']}",
        "Cargo ledger: recovered = extracted + lost + still carried.",
        "Controlled-team events and legacy AI decision reasons are separate from global events.",
        "Reasons may contain hidden information; this is reviewer-only telemetry.",
        "Movement counts individual movement steps. No inferred human enjoyment.",
        "",
        "## Batch outcomes (controlled team 0)",
        "",
        "| Outcome | Count |",
        "|---|---:|",
    ]
    lines += [f"| {key} | {counts[key]} |" for key in ("extracted", "destroyed", "mixed", "turn_cap")]
    lines += [
        "",
        f"Median turns: {statistics.median(r['turns'] for r in runs)}.",
        f"Median recovered value: {statistics.median(player(r)['recovered_value'] for r in runs)}.",
        f"Median extracted value: {statistics.median(player(r)['extracted_value'] for r in runs)}.",
        "",
        "## Selected runs",
        "",
        "| Seed | Selection | Outcome | Turns | Recovered | Extracted cargo | Exited | Destroyed |",
        "|---|---|---|---:|---:|---:|---:|---:|",
    ]
    for seed, reasons in chosen.items():
        data = subprocess.check_output([executable, "run", "--seed", seed, "--max-turns",
                                        str(provenance["max_turns"]), "--agent", agent, "--timeline"], text=True)
        report = json.loads(data)
        original = next(r for r in runs if r["seed"] == seed)
        assert {k: v for k, v in report.items() if k != "timeline"} == original
        timeline = report.get("timeline", [])
        assert [t["turn"] for t in timeline] == list(range(1, report["turns"] + 1))
        p = player(report)
        for key in ("moves", "attacks", "damage_taken", "recovered_value", "destroyed", "extracted"):
            assert sum(t["controlled"][key] for t in timeline) == p[key], (seed, key)
        for t in timeline:
            c = t["controlled"]
            assert sum(len(u["path"]) for u in c["units"]) == c["moves"]
            assert sum(u["damage_taken"] for u in c["units"]) == c["damage_taken"]
            assert sum(u["cargo_before"] for u in c["units"]) + c["recovered_value"] == sum(
                u["cargo_after"] + u["lost_value"] + u["extracted_value"] for u in c["units"])
        for key in ("lost_value", "extracted_value"):
            assert sum(u[key] for t in timeline for u in t["controlled"]["units"]) == p[key]
        (root / f"selected-{seed}.json").write_text(data)
        p = player(report)
        lines.append(f"| {seed} | {', '.join(reasons)} | {report['terminal']} | {report['turns']} | "
                     f"{p['recovered_value']} | {p['extracted_value']} | {p['extracted']} | {p['destroyed']} |")
    for seed in chosen:
        report = json.loads((root / f"selected-{seed}.json").read_text())
        lines += ["", f"### Seed {seed}: controlled-team timeline", "",
                  "| Turn | Moves | Attacks out/in | Damage | Loot | Lost/exited | Remaining |",
                  "|---:|---:|---:|---:|---:|---:|---:|"]
        timeline = report.get("timeline", [])
        for t in timeline:
            c = t["controlled"]
            lines.append(f"| {t['turn']} | {c['moves']} | {c['attacks']}/{c['incoming_attacks']} | "
                         f"{c['damage_taken']} | {c['recovered_value']} | "
                         f"{c['destroyed']}/{c['extracted']} | {c['remaining']} |")
        # Keep the decision sample bounded and preserve the full records in JSON.
        selected_turns = sorted(set([1, report["turns"]] +
            [t["turn"] for t in timeline if t["controlled"]["destroyed"] or t["controlled"]["extracted"]]))
        lines += ["", "Decision metadata at selected turns (reviewer-only):"]
        for t in timeline:
            if t["turn"] in selected_turns:
                for d in t["controlled"]["decisions"]:
                    target = d["target"]
                    dest = f" ({target['q']},{target['r']})" if target else ""
                    reason = d["reason"].replace("\n", " ")[:160]
                    lines.append(f"- T{t['turn']} unit {d['unit_id']}: {d['intent']}{dest}: {reason}")
        lines.append("Other decision records and unit trajectories are available in the selected seed JSON.")
        lines += ["", "Diagnostic candidates (not failures):"]
        streaks = {}
        for t in timeline:
            for u in t["controlled"]["units"]:
                uid = u["unit_id"]
                idle = not u["path"] and not u["damage_taken"] and not u["terminal"] and u["cargo_before"] == u["cargo_after"]
                if idle:
                    streaks.setdefault(uid, []).append(t["turn"])
                else:
                    span = streaks.pop(uid, [])
                    if len(span) >= 5:
                        lines.append(f"- Unit {uid}: stationary without damage or cargo change T{span[0]}–{span[-1]}.")
        for uid, span in streaks.items():
            if len(span) >= 5:
                lines.append(f"- Unit {uid}: stationary without damage or cargo change T{span[0]}–{span[-1]}.")
        blocked = [(t["turn"], u["unit_id"]) for t in timeline for u in t["controlled"]["units"]
                   if u["target_distance_before"] is not None and u["target_distance_before"] > 0
                   and u["target_distance_after"] >= u["target_distance_before"] and not u["terminal"]]
        lines.append(f"- No progress towards logged target: {len(blocked)} unit-turns (target may be a threat, not a destination).")
    lines += ["", "## Review instructions", "",
              "Identify notable patterns and candidate lulls, cite seeds and turns, distinguish observations",
              "from hypotheses, and propose up to three paired-seed experiments. Do not infer agency,",
              "fairness, enjoyment or player knowledge from aggregate events alone."]
    (root / "review.md").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
