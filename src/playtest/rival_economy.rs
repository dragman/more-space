//! Matched-seed economy sweep using playable rival ownership and policies.
//! Each owner persists through settlement, with identical seeds per policy arm.
use super::*;
use crate::game::{
    campaign::{price, Campaign, MAX_FLEET},
    sim::AiArchetype,
};
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EconomyScenario {
    Equal,
    Wealthy,
    Heavy,
    WealthyScavenger,
    HeavyScavenger,
    Underdog,
    Predation,
}
pub use crate::game::rival_economy::EconomyRule;
use crate::game::rival_economy::{mass,launch_fee,pick_deployment,reinvest_rival,fit_rival};

#[derive(Debug, Clone, Serialize)]
pub struct EconomyPortfolio {
    pub credits: u64,
    pub assets: u64,
    pub hulls: usize,
    pub fitted_modules: usize,
    pub stash_modules: usize,
    pub can_launch: bool,
    pub viable: bool,
}
fn portfolio(c: &Campaign, rule: EconomyRule) -> EconomyPortfolio {
    let v = c.view();
    let can_launch = !pick_deployment(c, rule).is_empty();
    let viable = can_launch
        || (v.fleet.len() < MAX_FLEET && v.credits >= price(AiArchetype::Scout) + rule.fee(1));
    EconomyPortfolio {
        credits: v.credits,
        assets: v.asset_value,
        hulls: v.fleet.len(),
        fitted_modules: v.fleet.iter().map(|s| s.modules.len()).sum(),
        stash_modules: v.stash.len(),
        can_launch,
        viable,
    }
}
#[derive(Debug, Default, Serialize)]
pub struct StrandedDiagnostics {
    pub charging: usize,
    pub charged_waiting: usize,
    pub recently_moved: usize,
    pub stationary: usize,
    // Subset of recently moved: final distance to nearest exit did not improve over the last ten turns.
    pub recently_moved_without_exit_progress: usize,
}
#[derive(Debug, Serialize)]
pub struct EconomyOwnerRound {
    pub owner: usize,
    pub before: EconomyPortfolio,
    pub after: EconomyPortfolio,
    pub deployed: usize,
    pub returned: usize,
    pub destroyed: usize,
    pub stranded: usize,
    pub stranded_diagnostics: StrandedDiagnostics,
    pub launch_mass: u64,
    pub launch_fee: u64,
    pub pressure: f64,
    pub income: u64,
    pub recovered_modules: usize,
    pub repair_cost: u64,
    pub purchase_cost: u64,
    pub fitting_cost: u64,
}
#[derive(Debug, Serialize)]
pub struct EconomyRound {
    pub expedition: u32,
    pub seed: String,
    pub turns: u32,
    pub combat_turns: u32,
    pub attacks: u32,
    pub hunter_decisions: u32,
    pub loot_recoveries: u32,
    pub participants: Vec<usize>,
    pub owners: Vec<EconomyOwnerRound>,
    pub portfolios: Vec<EconomyPortfolio>,
    pub wealth_leader: usize,
    pub top_wealth_share: f64,
    pub hhi: f64,
}
#[derive(Debug, Serialize)]
pub struct EconomyExperiment {
    pub schema_version: u32,
    pub seed: String,
    pub scenario: EconomyScenario,
    pub rule: EconomyRule,
    pub requested_expeditions: u32,
    pub max_turns: u32,
    pub initial: Vec<EconomyPortfolio>,
    pub hunters: Vec<bool>,
    pub rounds: Vec<EconomyRound>,
    pub final_state: Vec<EconomyPortfolio>,
    pub leader_changes: u32,
    pub combat_turns: u32,
    pub turns: u32,
    pub attacks: u32,
    pub ending: &'static str,
}

fn initialise(scenario: EconomyScenario) -> (Vec<Campaign>, Vec<bool>) {
    use AiArchetype::{Dreadnaught, Scout};
    let mut hunters = vec![true, false, true, false, false];
    let owners = (0..5)
        .map(|id| {
            let (cash, hulls, fitted) = match (scenario, id) {
                (EconomyScenario::Wealthy | EconomyScenario::WealthyScavenger, 0) => {
                    (1000, vec![Scout, Dreadnaught], false)
                }
                (EconomyScenario::Heavy | EconomyScenario::HeavyScavenger, 0) => {
                    (200, vec![Dreadnaught; 6], true)
                }
                (EconomyScenario::Underdog, 0) => (40, vec![Scout], false),
                _ => (200, vec![Scout, Dreadnaught], false),
            };
            Campaign::owner_with_portfolio(id as u8, cash, &hulls, fitted)
        })
        .collect();
    if matches!(
        scenario,
        EconomyScenario::WealthyScavenger | EconomyScenario::HeavyScavenger
    ) {
        // Swap roles instead of adding/removing hunters, to test whether an
        // apparently weak wealthy hunter masks a dominant wealthy salvager.
        hunters.swap(0, 1);
    }
    if scenario == EconomyScenario::Predation {
        hunters = vec![true, false, false, false, false];
    }
    (owners, hunters)
}

pub fn run_rival_economy(
    seed: u64,
    expeditions: u32,
    max_turns: u32,
    scenario: EconomyScenario,
    rule: EconomyRule,
) -> Result<EconomyExperiment, &'static str> {
    if expeditions == 0 || expeditions > 100 || max_turns == 0 || max_turns > 120 {
        return Err("invalid economy experiment bounds");
    }
    seed.checked_add(u64::from(expeditions - 1))
        .ok_or("seed range overflows")?;
    let (mut owners, hunters) = initialise(scenario);
    let initial = owners
        .iter()
        .map(|c| portfolio(c, rule))
        .collect::<Vec<_>>();
    let mut rounds = Vec::new();
    let mut leader_changes = 0;
    let leader = |p: &[EconomyPortfolio]| {
        p.iter()
            .enumerate()
            .max_by_key(|(i, p)| (p.assets, std::cmp::Reverse(*i)))
            .unwrap()
            .0
    };
    let mut previous_leader = leader(&initial);
    let mut ending = "completed";
    for offset in 0..expeditions {
        let encounter_seed = seed + u64::from(offset);
        let mut reinvestments = Vec::new();
        for (i, c) in owners.iter_mut().enumerate() {
            reinvestments.push(reinvest_rival(c, rule, hunters[i])?);
        }
        // Rotate team assignment every expedition so move ordering, colour
        // and spawn index do not permanently favour any starting owner.
        let participants: Vec<_> = (0..owners.len())
            .map(|i| (i + offset as usize) % owners.len())
            .filter(|&i| !pick_deployment(&owners[i], rule).is_empty())
            .collect();
        if participants.len() < 2 {
            ending = "fewer_than_two_launchable_fleets";
            break;
        }
        let mut rosters = BTreeMap::new();
        let mut doctrines = BTreeMap::new();
        let mut orders = Vec::new();
        for (team, &id) in participants.iter().enumerate() {
            let c = &mut owners[id];
            let before = portfolio(c, rule);
            let proposed = pick_deployment(c, rule);
            // Fitting honours existing hull budgets, salvage and purchase rules.
            // Recompute affordability and fee using the actual fitted hulls.
            let fitting_cost = fit_rival(
                c,
                &proposed,
                rule,
                if hunters[id] {
                    Fitting::Combat
                } else {
                    Fitting::Salvage
                },
            )?;
            let ids = pick_deployment(c, rule);
            if ids.is_empty() {
                return Err("fitting left no affordable launch");
            }
            let ships: Vec<_> = c
                .view()
                .fleet
                .into_iter()
                .filter(|s| ids.contains(&s.id))
                .collect();
            let fee = launch_fee(rule, &ships);
            c.charge_launch(fee)?;
            let pressure = rule.pressure(c.view().credits);
            rosters.insert(team as u8, c.shared_roster(&ids)?);
            doctrines.insert(team as u8, (hunters[id], pressure));
            orders.push((
                id,
                ids,
                before,
                ships.iter().map(mass).sum::<u64>(),
                fee,
                pressure,
                fitting_cost,
            ));
        }
        let mut game = Game::new_formed(encounter_seed, seed, &rosters, None, true, &doctrines, Some(rosters.len()));
        for (team,&owner) in participants.iter().enumerate(){game.identify_faction(team as u8,owner);}
        let snapshot = game.snapshot();
        for (team, (id, ids, ..)) in orders.iter().enumerate() {
            owners[*id].begin_shared(encounter_seed, team as u8, ids, &snapshot)?;
        }
        let (mut turns, mut combat_turns, mut attacks, mut hunter_decisions, mut loot_recoveries) =
            (0, 0, 0, 0, 0);
        let mut last_move = BTreeMap::new();
        let mut checkpoint = BTreeMap::new();
        let exit_distance = |u: &UnitView, log: &crate::game::sim::TurnLog| {
            log.exits
                .iter()
                .map(|e| {
                    let q = u.pos.q - e.pos.q;
                    let r = u.pos.r - e.pos.r;
                    q.abs().max(r.abs()).max((q + r).abs())
                })
                .min()
                .unwrap_or(i32::MAX)
        };
        let trace = std::env::var("MORE_SPACE_TRACE_EXPEDITION").ok()
            .and_then(|v| v.parse::<u32>().ok()) == Some(offset + 1);
        for _ in 0..max_turns {
            if participants.iter().all(|&i| owners[i].ready_to_settle()) {
                break;
            }
            let log = game.step_fleet_ai();
            turns = log.turn;
            if trace {
                // Keep the replay compact: positions, decisions, weapons and warp
                // progress, without repeating thousands of sensor belief cells.
                eprintln!("{}", serde_json::json!({
                    "turn": log.turn, "units": log.units, "events": log.events,
                    "extraction_zones": log.extraction_zones,
                    "extraction_status": log.extraction_status,
                }));
            }
            if turns == max_turns.saturating_sub(10).max(1) {
                checkpoint = log
                    .units
                    .iter()
                    .map(|u| (u.id, exit_distance(u, &log)))
                    .collect();
            }
            for event in &log.events {
                if let SimEvent::UnitMoved { unit_id, .. } = event {
                    last_move.insert(*unit_id, turns);
                }
            }
            let shots = log
                .events
                .iter()
                .filter(|e| matches!(e, SimEvent::Attack { .. }))
                .count() as u32;
            attacks += shots;
            combat_turns += u32::from(shots > 0);
            hunter_decisions+=log.events.iter().filter(|e|matches!(e,SimEvent::UnitDecision{reason,..} if reason=="hunter exploiting favourable contact")).count() as u32;
            loot_recoveries += log
                .events
                .iter()
                .filter(|e| {
                    matches!(
                        e,
                        SimEvent::LootRecovered { .. } | SimEvent::ModuleRecovered { .. }
                    )
                })
                .count() as u32;
            for &id in &participants {
                owners[id].record_shared(&log);
            }
        }
        let mut results = Vec::new();
        let final_log = game.snapshot();
        for (team, (id, ids, before, launch_mass, fee, pressure, fitting_cost)) in
            orders.into_iter().enumerate()
        {
            let mut diagnostics = StrandedDiagnostics::default();
            for u in final_log
                .units
                .iter()
                .filter(|u| u.team_id as usize == team)
            {
                match final_log
                    .extraction_status
                    .iter()
                    .find(|s| s.unit_id == u.id && s.zone_id.is_some())
                {
                    Some(s) if s.progress >= s.required => diagnostics.charged_waiting += 1,
                    Some(_) => diagnostics.charging += 1,
                    None if last_move
                        .get(&u.id)
                        .is_some_and(|&t| turns.saturating_sub(t) < 5) =>
                    {
                        diagnostics.recently_moved += 1;
                        if checkpoint
                            .get(&u.id)
                            .is_some_and(|&d| exit_distance(u, &final_log) >= d)
                        {
                            diagnostics.recently_moved_without_exit_progress += 1;
                        }
                    }
                    None => diagnostics.stationary += 1,
                }
            }
            let settlement = owners[id].settle(true)?;
            assert_eq!(
                ids.len(),
                settlement.returned.len() + settlement.destroyed.len() + settlement.stranded.len()
            );
            assert_eq!(
                before.credits - fee - fitting_cost + settlement.extracted_value,
                owners[id].view().credits,
                "launch/fitting/cargo cash ledger"
            );
            assert_eq!(
                settlement.stranded.len(),
                diagnostics.charging
                    + diagnostics.charged_waiting
                    + diagnostics.recently_moved
                    + diagnostics.stationary
            );
            results.push(EconomyOwnerRound {
                owner: id,
                before,
                after: portfolio(&owners[id], rule),
                deployed: ids.len(),
                returned: settlement.returned.len(),
                destroyed: settlement.destroyed.len(),
                stranded: settlement.stranded.len(),
                stranded_diagnostics: diagnostics,
                launch_mass,
                launch_fee: fee,
                pressure,
                income: settlement.extracted_value,
                recovered_modules: settlement.recovered_modules.len(),
                repair_cost: reinvestments[id].0,
                purchase_cost: reinvestments[id].1,
                fitting_cost,
            });
        }
        let portfolios = owners
            .iter()
            .map(|c| portfolio(c, rule))
            .collect::<Vec<_>>();
        let wealth_leader = leader(&portfolios);
        if wealth_leader != previous_leader {
            leader_changes += 1;
            previous_leader = wealth_leader;
        }
        let total = portfolios.iter().map(|p| p.assets).sum::<u64>().max(1) as f64;
        let top_wealth_share = portfolios[wealth_leader].assets as f64 / total;
        let hhi = portfolios
            .iter()
            .map(|p| (p.assets as f64 / total).powi(2))
            .sum();
        // Ownership IDs remain globally unique even after recovering enemy fittings.
        let mut modules = std::collections::BTreeSet::new();
        for c in &owners {
            let v = c.view();
            for m in v
                .stash
                .iter()
                .chain(v.fleet.iter().flat_map(|s| s.modules.values()))
            {
                assert!(modules.insert(m.id), "duplicated module");
            }
        }
        rounds.push(EconomyRound {
            expedition: offset + 1,
            seed: encounter_seed.to_string(),
            turns,
            combat_turns,
            attacks,
            hunter_decisions,
            loot_recoveries,
            participants,
            owners: results,
            portfolios,
            wealth_leader,
            top_wealth_share,
            hhi,
        });
    }
    let final_state = owners.iter().map(|c| portfolio(c, rule)).collect();
    Ok(EconomyExperiment {
        schema_version: 2,
        seed: seed.to_string(),
        scenario,
        rule,
        requested_expeditions: expeditions,
        max_turns,
        initial,
        hunters,
        leader_changes,
        combat_turns: rounds.iter().map(|r| r.combat_turns).sum(),
        turns: rounds.iter().map(|r| r.turns).sum(),
        attacks: rounds.iter().map(|r| r.attacks).sum(),
        rounds,
        final_state,
        ending,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn asymmetric_portfolios_and_progressive_mass_fee() {
        let (owners, _) = initialise(EconomyScenario::Heavy);
        let v = owners[0].view();
        assert_eq!(v.fleet.len(), 6);
        assert_eq!(v.credits, 200);
        assert!(v
            .fleet
            .iter()
            .all(|s| s.archetype == AiArchetype::Dreadnaught
                && s.modules.len() == 5
                && s.hp == s.max_hp()));
        assert_eq!(launch_fee(EconomyRule::Baseline, &v.fleet), 0);
        assert_eq!(launch_fee(EconomyRule::Linear, &v.fleet), 54);
        assert_eq!(launch_fee(EconomyRule::Progressive, &v.fleet), 207);
        assert_eq!(
            pick_deployment(&owners[0], EconomyRule::Progressive).len(),
            5
        );
        let (owners, _) = initialise(EconomyScenario::Wealthy);
        assert_eq!(owners[0].view().credits, 5 * owners[1].view().credits);
        let (owners, _) = initialise(EconomyScenario::Underdog);
        assert_eq!(owners[0].view().fleet.len(), 1);
    }

    #[test]
    fn formed_economy_is_deterministic_and_conserves_cash_and_hulls() {
        let a =
            run_rival_economy(42, 3, 45, EconomyScenario::Heavy, EconomyRule::Progressive).unwrap();
        let b =
            run_rival_economy(42, 3, 45, EconomyScenario::Heavy, EconomyRule::Progressive).unwrap();
        assert_eq!(
            serde_json::to_string(&a).unwrap(),
            serde_json::to_string(&b).unwrap()
        );
        assert!(a.rounds.len() >= 2 && a.rounds[0].owners.iter().any(|o| o.returned > 0));
        for r in &a.rounds {
            for o in &r.owners {
                assert_eq!(o.deployed, o.returned + o.destroyed + o.stranded);
                assert_eq!(
                    o.before.credits + o.income,
                    o.after.credits + o.launch_fee + o.fitting_cost
                );
                assert_eq!(o.launch_fee, EconomyRule::Progressive.fee(o.launch_mass));
            }
        }
    }

    #[test]
    fn no_free_replacement_or_launch() {
        let mut c = Campaign::owner_with_portfolio(0, 0, &[], false);
        assert_eq!(
            reinvest_rival(&mut c, EconomyRule::Progressive, false).unwrap(),
            (0, 0)
        );
        assert!(!portfolio(&c, EconomyRule::Progressive).viable);
        assert!(c.charge_launch(1).is_err());
        let c = Campaign::owner_with_portfolio(0, 0, &[AiArchetype::Scout], false);
        assert_eq!(pick_deployment(&c, EconomyRule::Progressive).len(), 0);
        assert_eq!(pick_deployment(&c, EconomyRule::Baseline).len(), 1);
    }
}
