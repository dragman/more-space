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
        assert run["schema_version"] == 1
        assert 0 <= run["turns"] <= provenance["max_turns"]
        for team in run["teams"]:
            assert team["initial_units"] == team["extracted"] + team["destroyed"] + team["remaining"]
        p = player(run)
        expected = ("turn_cap" if p["remaining"] else "extracted" if not p["destroyed"]
                    else "destroyed" if not p["extracted"] else "mixed")
        assert run["terminal"] == expected
        assert run["extracted_value"] is None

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
        "Legacy AI uses hidden state. Recovered value is NOT extracted value.",
        "Timelines count events across all teams, not player-visible decisions.",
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
        "",
        "## Selected runs",
        "",
        "| Seed | Selection | Outcome | Turns | Recovered | Exited | Destroyed |",
        "|---|---|---|---:|---:|---:|---:|",
    ]
    for seed, reasons in chosen.items():
        data = subprocess.check_output([executable, "run", "--seed", seed, "--max-turns",
                                        str(provenance["max_turns"]), "--timeline"], text=True)
        report = json.loads(data)
        original = next(r for r in runs if r["seed"] == seed)
        assert {k: v for k, v in report.items() if k != "timeline"} == original
        (root / f"selected-{seed}.json").write_text(data)
        p = player(report)
        lines.append(f"| {seed} | {', '.join(reasons)} | {report['terminal']} | {report['turns']} | "
                     f"{p['recovered_value']} | {p['extracted']} | {p['destroyed']} |")
    for seed in chosen:
        report = json.loads((root / f"selected-{seed}.json").read_text())
        lines += ["", f"### Seed {seed}: non-movement event turns", "",
                  "| Turn | Attacks | Destroyed | Exited | Recovered value |",
                  "|---:|---:|---:|---:|---:|"]
        events = [t for t in report.get("timeline", []) if any(t[k] for k in
                  ("attacks", "destroyed", "extracted", "recovered_value"))]
        for t in events:
            lines.append(f"| {t['turn']} | {t['attacks']} | {t['destroyed']} | {t['extracted']} | {t['recovered_value']} |")
        lines.append(f"Other turns omitted from this table: {report['turns'] - len(events)}.")
    lines += ["", "## Review instructions", "",
              "Identify notable patterns and candidate lulls, cite seeds and turns, distinguish observations",
              "from hypotheses, and propose up to three paired-seed experiments. Do not infer agency,",
              "fairness, enjoyment or player knowledge from aggregate events alone."]
    (root / "review.md").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
