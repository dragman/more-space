#!/usr/bin/env python3
"""Run independent canonical native simulations, retaining each completed job."""
import argparse
import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess

PROFILES = ("fleet-ai", "extraction-first", "explorer", "opportunist", "cautious", "greedy", "hunter", "selective-hunter")


def write_json(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=2) + "\n")
    tmp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("run", "campaign", "ecosystem"))
    parser.add_argument("--binary", type=Path, default=Path("target/release/playtest"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seed-start", type=int, default=0)
    parser.add_argument("--seeds", type=int, default=10)
    parser.add_argument("--profiles", nargs="+", choices=PROFILES, default=["fleet-ai"])
    parser.add_argument("--max-turns", type=int, default=60)
    parser.add_argument("--expeditions", type=int, default=10)
    parser.add_argument("--fitting", choices=("budget", "combat", "salvage", "survival"), default="budget")
    parser.add_argument("--strategy", choices=("fixed", "conservative", "expansionist", "quality", "balanced"), default="fixed")
    parser.add_argument("--cash-only", action="store_true")
    parser.add_argument("--population", choices=("mixed", "salvagers", "predators", "cautious"), default="mixed")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    if not (args.seeds > 0 and 0 <= args.seed_start <= 2**64 - args.seeds
            and args.max_turns > 0 and args.workers > 0 and 1 <= args.expeditions <= 100):
        parser.error("invalid seed range, turns, workers or expedition count")
    if len(set(args.profiles)) != len(args.profiles):
        parser.error("profiles must be unique")
    if args.mode == "campaign" and args.seed_start + args.seeds + args.expeditions - 2 >= 2**64:
        parser.error("campaign seed range overflows")
    binary = args.binary.resolve(strict=True)
    args.out.mkdir(parents=True, exist_ok=True)
    config = {k: v for k, v in vars(args).items() if k not in ("binary", "out", "workers")}
    manifest = {
        "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(),
        "binary_sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
        "config": config,
    }
    provenance = args.out / "provenance.json"
    if provenance.exists():
        if json.loads(provenance.read_text()) != manifest:
            parser.error("output provenance differs; use a new output directory")
    else:
        if any(args.out.iterdir()):
            parser.error("output directory is not empty and lacks provenance")
        write_json(provenance, manifest)

    def run_job(job):
        seed, profile = job
        dest = args.out / f"{profile}-{seed}.json"
        if dest.exists():
            report = json.loads(dest.read_text())
            if report["seed"] != str(seed) or report["agent"] != profile:
                raise ValueError(f"invalid saved report: {dest}")
            return dest
        mode = "campaign" if args.mode == "campaign" else "run"
        cmd = [str(binary), mode, "--seed", str(seed), "--profile", profile, "--max-turns", str(args.max_turns)]
        if args.mode == "campaign":
            cmd += ["--expeditions", str(args.expeditions), "--fitting", args.fitting, "--strategy", args.strategy]
            if args.cash_only:
                cmd += ["--cash-only"]
        elif args.mode == "ecosystem":
            cmd += ["--population", args.population]
        result = subprocess.run(cmd, check=True, stdout=subprocess.PIPE, text=True)
        report = json.loads(result.stdout)
        if report["seed"] != str(seed) or report["agent"] != profile:
            raise ValueError(f"unexpected report: {dest}")
        write_json(dest, report)
        return dest

    jobs = [(seed, profile) for seed in range(args.seed_start, args.seed_start + args.seeds)
            for profile in args.profiles]
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(run_job, job) for job in jobs]
        for future in concurrent.futures.as_completed(futures):
            print(future.result(), flush=True)


if __name__ == "__main__":
    main()
