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

    const USAGE: &str = "playtest run|batch|campaign|rivals|economy [--seed N | --seed-start N] [--runs N] [--expeditions N] [--fitting budget|combat|salvage|survival] [--module-salvage] [--formed] [--strategy fixed|conservative|expansionist|quality|balanced] [--max-turns N] [--agent legacy-ai|extraction-first|explorer|opportunist|cautious|greedy|hunter|selective-hunter] [--population mixed|salvagers|predators|cautious] [--rival-slots 0..4] [--scenario equal|wealthy|heavy|underdog|predation|wealthy-scavenger|heavy-scavenger] [--rule baseline|pressure|linear|progressive] [--format json] [--timeline]";

    pub fn execute() -> Result<(), Box<dyn std::error::Error>> {
        let mut args = std::env::args().skip(1);
        let mode = args.next().unwrap_or_else(|| "--help".into());
        if mode == "--help" || mode == "-h" {
            println!("{USAGE}");
            return Ok(());
        }
        if mode != "run" && mode != "batch" && mode != "campaign" && mode != "rivals" && mode != "economy" {
            return Err(USAGE.into());
        }
        let mut seed: u64 = 42;
        let mut runs: u64 = if mode == "batch" { 10 } else { 1 };
        let mut max_turns: u32 = 60;
        let mut timeline = false;
        let mut policy = if mode == "campaign" { playtest::Policy::Opportunist } else { playtest::Policy::Legacy };
        let mut expeditions: u32 = 10;
        let mut fitting = playtest::Fitting::Budget;
        let mut module_salvage = false;
        let mut formed = false;
        let mut population = None;
        let mut rival_slots = 2;
        let mut strategy = playtest::Strategy::Fixed;
        let mut scenario=playtest::EconomyScenario::Equal;
        let mut economy_rule=playtest::EconomyRule::Baseline;
        while let Some(arg) = args.next() {
            if arg == "--formed" && mode == "campaign" { formed=true; continue; }
            if arg == "--module-salvage" && mode == "campaign" { module_salvage = true; continue; }
            if arg == "--timeline" {
                timeline = true;
                continue;
            }
            let value = args.next().ok_or_else(|| format!("missing value for {arg}"))?;
            match arg.as_str() {
                "--seed" if mode == "run" || mode == "campaign" || mode == "rivals" || mode=="economy" => seed = value.parse()?,
                "--seed-start" if mode == "batch" => seed = value.parse()?,
                "--runs" if mode == "batch" => runs = value.parse()?,
                "--expeditions" if mode == "campaign" || mode == "rivals" || mode=="economy" => expeditions = value.parse()?,
                "--fitting" if mode == "campaign" => fitting = match value.as_str() {
                    "budget" => playtest::Fitting::Budget,
                    "combat" => playtest::Fitting::Combat,
                    "salvage" => playtest::Fitting::Salvage,
                    "survival" => playtest::Fitting::Survival,
                    _ => return Err("unknown fitting strategy".into()),
                },
                "--strategy" if mode == "campaign" => strategy = match value.as_str() {
                    "fixed" => playtest::Strategy::Fixed,
                    "conservative" => playtest::Strategy::Conservative,
                    "expansionist" => playtest::Strategy::Expansionist,
                    "quality" => playtest::Strategy::Quality,
                    "balanced" => playtest::Strategy::Balanced,
                    _ => return Err("unknown strategic policy".into()),
                },
                "--population" if mode != "campaign" => population = Some(match value.as_str() {
                    "mixed" => playtest::Population::Mixed,
                    "salvagers" => playtest::Population::Salvagers,
                    "predators" => playtest::Population::Predators,
                    "cautious" => playtest::Population::Cautious,
                    _ => return Err("unknown population".into()),
                }),
                "--rival-slots" if mode == "rivals" => rival_slots = value.parse()?,
                "--scenario" if mode=="economy" => scenario=match value.as_str(){
                    "equal"=>playtest::EconomyScenario::Equal,"wealthy"=>playtest::EconomyScenario::Wealthy,"heavy"=>playtest::EconomyScenario::Heavy,"wealthy-scavenger"=>playtest::EconomyScenario::WealthyScavenger,"heavy-scavenger"=>playtest::EconomyScenario::HeavyScavenger,"underdog"=>playtest::EconomyScenario::Underdog,"predation"=>playtest::EconomyScenario::Predation,_=>return Err("unknown economy scenario".into())
                },
                "--rule" if mode=="economy" => economy_rule=match value.as_str(){
                    "baseline"=>playtest::EconomyRule::Baseline,"pressure"=>playtest::EconomyRule::Pressure,"linear"=>playtest::EconomyRule::Linear,"progressive"=>playtest::EconomyRule::Progressive,_=>return Err("unknown economy rule".into())
                },
                "--max-turns" => max_turns = value.parse()?,
                "--agent" if value == "legacy-ai" => policy = playtest::Policy::Legacy,
                "--agent" if value == "extraction-first" => policy = playtest::Policy::ExtractionFirst,
                "--agent" if value == "explorer" => policy = playtest::Policy::Explorer,
                "--agent" if value == "opportunist" => policy = playtest::Policy::Opportunist,
                "--agent" if value == "cautious" => policy = playtest::Policy::Cautious,
                "--agent" if value == "greedy" => policy = playtest::Policy::Greedy,
                "--agent" if value == "hunter" => policy = playtest::Policy::Hunter,
                "--agent" if value == "selective-hunter" => policy = playtest::Policy::SelectiveHunter,
                "--format" if value == "json" => {},
                _ => return Err(format!("unsupported argument {arg} {value}").into()),
            }
        }
        if runs == 0 || max_turns == 0 {
            return Err("runs and max-turns must be positive".into());
        }
        if mode=="economy" {
            if timeline {return Err("economy experiments are summary-only".into());}
            let report=playtest::run_rival_economy(seed,expeditions,max_turns,scenario,economy_rule)?;
            println!("{}",serde_json::to_string(&report)?);
            return Ok(());
        }
        if mode == "rivals" {
            if timeline || expeditions == 0 || expeditions > 100 || rival_slots > 4 { return Err("invalid rival experiment bounds".into()); }
            let report = playtest::run_rival_ecosystem(seed, expeditions, max_turns, rival_slots)?;
            println!("{}", serde_json::to_string(&report)?);
            return Ok(());
        }
        if mode == "campaign" {
            if timeline || expeditions == 0 || expeditions > 100 { return Err("campaign requires 1–100 expeditions and no timeline".into()); }
            let report = if formed { playtest::run_formed_campaign(seed, expeditions, max_turns, policy, fitting, module_salvage, strategy)? } else { playtest::run_strategic_campaign(seed, expeditions, max_turns, policy, fitting, module_salvage, strategy)? };
            println!("{}", serde_json::to_string(&report)?);
            return Ok(());
        }
        if mode == "batch" && timeline {
            return Err("use run --timeline for selected seeds; batch is summary-only".into());
        }
        if population.is_some() && policy == playtest::Policy::Legacy { return Err("population requires an observation-based agent".into()); }
        seed.checked_add(runs - 1).ok_or("seed range overflows u64")?;
        let stdout = io::stdout();
        let mut out = stdout.lock();
        // One JSON object per line; stream rather than retaining an entire batch.
        for offset in 0..runs {
            let report = match population {
                Some(pop) => playtest::run_ecosystem(seed + offset, max_turns, timeline, policy, pop),
                None => playtest::run_with_policy(seed + offset, max_turns, timeline, policy),
            };
            serde_json::to_writer(&mut out, &report)?;
            writeln!(out)?;
        }
        Ok(())
    }
}
