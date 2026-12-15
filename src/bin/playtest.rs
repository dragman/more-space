//! Offline CLI; intentionally no new dependencies or provider SDKs.
#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    if let Err(error) = native::execute() {
        eprintln!("playtest: {error}");
        std::process::exit(2);
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use more_space::playtest;
    use std::io::{self, Write};

    const USAGE: &str = "playtest run|batch [--seed N | --seed-start N] [--runs N] [--max-turns N] [--agent legacy-ai|extraction-first|explorer|opportunist|cautious|greedy|hunter] [--format json] [--timeline]";

    pub fn execute() -> Result<(), Box<dyn std::error::Error>> {
        let mut args = std::env::args().skip(1);
        let mode = args.next().unwrap_or_else(|| "--help".into());
        if mode == "--help" || mode == "-h" {
            println!("{USAGE}");
            return Ok(());
        }
        if mode != "run" && mode != "batch" {
            return Err(USAGE.into());
        }
        let mut seed: u64 = 42;
        let mut runs: u64 = if mode == "batch" { 10 } else { 1 };
        let mut max_turns: u32 = 60;
        let mut timeline = false;
        let mut policy = playtest::Policy::Legacy;
        while let Some(arg) = args.next() {
            if arg == "--timeline" {
                timeline = true;
                continue;
            }
            let value = args.next().ok_or_else(|| format!("missing value for {arg}"))?;
            match arg.as_str() {
                "--seed" if mode == "run" => seed = value.parse()?,
                "--seed-start" if mode == "batch" => seed = value.parse()?,
                "--runs" if mode == "batch" => runs = value.parse()?,
                "--max-turns" => max_turns = value.parse()?,
                "--agent" if value == "legacy-ai" => policy = playtest::Policy::Legacy,
                "--agent" if value == "extraction-first" => policy = playtest::Policy::ExtractionFirst,
                "--agent" if value == "explorer" => policy = playtest::Policy::Explorer,
                "--agent" if value == "opportunist" => policy = playtest::Policy::Opportunist,
                "--agent" if value == "cautious" => policy = playtest::Policy::Cautious,
                "--agent" if value == "greedy" => policy = playtest::Policy::Greedy,
                "--agent" if value == "hunter" => policy = playtest::Policy::Hunter,
                "--format" if value == "json" => {},
                _ => return Err(format!("unsupported argument {arg} {value}").into()),
            }
        }
        if runs == 0 || max_turns == 0 {
            return Err("runs and max-turns must be positive".into());
        }
        if mode == "batch" && timeline {
            return Err("use run --timeline for selected seeds; batch is summary-only".into());
        }
        seed.checked_add(runs - 1).ok_or("seed range overflows u64")?;
        let stdout = io::stdout();
        let mut out = stdout.lock();
        // One JSON object per line; stream rather than retaining an entire batch.
        for offset in 0..runs {
            let report = playtest::run_with_policy(seed + offset, max_turns, timeline, policy);
            serde_json::to_writer(&mut out, &report)?;
            writeln!(out)?;
        }
        Ok(())
    }
}
