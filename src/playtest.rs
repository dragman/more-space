//! Native, offline baseline runner. Legacy AI can inspect hidden state.
use crate::game::{sim::{CellRef, SimConfig, SimEvent, UnitView}, Game};
use serde::Serialize;
use crate::game::{agent::{Agent, ExtractionFirst, ExpeditionAgent, ExpeditionStyle, SelectiveHunter}, protocol::CommandReply};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Policy { Legacy, ExtractionFirst, Explorer, Opportunist, Cautious, Greedy, Hunter, SelectiveHunter }
impl Policy {
    pub fn name(self) -> &'static str {
        match self { Self::Legacy => "legacy-ai", Self::ExtractionFirst => "extraction-first", Self::Explorer => "explorer", Self::Opportunist => "opportunist", Self::Cautious => "cautious", Self::Greedy => "greedy", Self::Hunter => "hunter", Self::SelectiveHunter => "selective-hunter" }
    }
}
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Population { Mixed, Salvagers, Predators, Cautious }
impl Population {
    pub fn name(self) -> &'static str {
        match self { Self::Mixed => "mixed", Self::Salvagers => "salvagers", Self::Predators => "predators", Self::Cautious => "cautious" }
    }
    fn opponent(self, index: usize, seed: u64) -> Policy {
        let pool: &[Policy] = match self {
            Self::Mixed => &[Policy::Opportunist, Policy::Cautious, Policy::Greedy, Policy::SelectiveHunter, Policy::Explorer],
            Self::Salvagers => &[Policy::Opportunist, Policy::Greedy],
            Self::Predators => &[Policy::Hunter, Policy::SelectiveHunter],
            Self::Cautious => &[Policy::Cautious, Policy::ExtractionFirst],
        };
        pool[(index + (seed % pool.len() as u64) as usize) % pool.len()]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Terminal {
    Extracted,
    Destroyed,
    Mixed,
    TurnCap,
}

#[derive(Debug, Default, Serialize)]
pub struct TeamMetrics {
    pub team_id: u8,
    pub initial_units: u32,
    pub extracted: u32,
    pub destroyed: u32,
    pub remaining: u32,
    pub recovered_value: u64,
    pub extracted_value: u64,
    pub lost_value: u64,
    pub carried_value: u64,
    pub damage_dealt: u64,
    pub damage_taken: u64,
    pub moves: u64,
    pub attacks: u64,
}

#[derive(Debug, Serialize)]
pub struct TurnSummary {
    pub turn: u32,
    pub moves: u32,
    pub attacks: u32,
    pub destroyed: u32,
    pub extracted: u32,
    pub recovered_value: u64,
    pub controlled: ControlledTurn,
}

#[derive(Debug, Default, Serialize)]
pub struct ControlledTurn {
    pub moves: u32,
    pub attacks: u32,
    pub incoming_attacks: u32,
    pub damage_taken: u64,
    pub recovered_value: u64,
    pub destroyed: u32,
    pub extracted: u32,
    pub remaining: u32,
    pub decisions: Vec<DecisionRecord>,
    pub units: Vec<UnitTrace>,
}

#[derive(Debug, Serialize)]
pub struct UnitTrace {
    pub unit_id: u32,
    pub before: UnitView,
    pub after: Option<UnitView>,
    pub path: Vec<CellRef>,
    pub cargo_before: u64,
    pub cargo_after: u64,
    pub extracted_value: u64,
    pub lost_value: u64,
    pub exit_distance_before: Option<u32>,
    pub exit_distance_after: Option<u32>,
    pub target_distance_before: Option<u32>,
    pub target_distance_after: Option<u32>,
    pub damage_taken: u64,
    pub terminal: Option<&'static str>,
}

fn distance(a: &CellRef, b: &CellRef) -> u32 {
    let q = i64::from(a.q) - i64::from(b.q);
    let r = i64::from(a.r) - i64::from(b.r);
    q.abs().max(r.abs()).max((q + r).abs()) as u32
}

// Current combat creates new salvage on death, not a drop of carried items.
// Account for acquired cargo once, until its owner exits or is destroyed.
#[derive(Default)]
struct CargoLedger {
    carried: BTreeMap<u32, u64>,
}
impl CargoLedger {
    fn value(&self, id: u32) -> u64 {
        self.carried.get(&id).copied().unwrap_or_default()
    }
    fn recover(&mut self, id: u32, value: u32) {
        *self.carried.entry(id).or_default() += u64::from(value);
    }
    fn settle(&mut self, id: u32) -> u64 {
        self.carried.remove(&id).unwrap_or_default()
    }
}

#[derive(Debug, Serialize)]
pub struct DecisionRecord {
    pub unit_id: u32,
    pub intent: crate::game::sim::DecisionIntent,
    pub reason: String,
    pub target: Option<crate::game::sim::CellRef>,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub schema_version: u32,
    pub seed: String,
    pub engine_version: &'static str,
    pub agent: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub population: Option<&'static str>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub team_policies: BTreeMap<u8, &'static str>,
    pub information_model: &'static str,
    pub config: SimConfig,
    pub max_turns: u32,
    pub controlled_team: u8,
    pub terminal: Terminal,
    pub turns: u32,
    pub teams: Vec<TeamMetrics>,
    pub extracted_value: Option<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub timeline: Vec<TurnSummary>,
}

/// Run until team 0 has no units left or the harness turn cap is reached.
/// Timeline is opt-in; no complete turn logs or command replies are retained.
pub fn run(seed: u64, max_turns: u32, timeline: bool) -> Report {
    run_with_policy(seed, max_turns, timeline, Policy::Legacy)
}

pub fn run_with_policy(seed: u64, max_turns: u32, timeline: bool, policy: Policy) -> Report {
    run_game(Game::new(seed), seed, max_turns, timeline, policy, None)
}

pub fn run_ecosystem(seed: u64, max_turns: u32, timeline: bool, policy: Policy, population: Population) -> Report {
    assert!(policy != Policy::Legacy, "ecosystem requires observation-based policies");
    run_game(Game::new(seed), seed, max_turns, timeline, policy, Some(population))
}

fn run_game(mut game: Game, seed: u64, max_turns: u32, timeline: bool, policy: Policy, population: Option<Population>) -> Report {
    let mut agent = make_agent(policy);
    let initial = game.snapshot();
    let mut joint_agents: Vec<(u8, Box<dyn Agent>)> = Vec::new();
    let mut team_policies = BTreeMap::new();
    if let Some(pop) = population {
        for (index, team) in initial.teams.iter().enumerate() {
            let p = if team.id == 0 { policy } else { pop.opponent(index.saturating_sub(1), seed) };
            team_policies.insert(team.id, p.name());
            joint_agents.push((team.id, make_agent(p)));
        }
    }
    let owners: BTreeMap<u32, u8> =
        initial.units.iter().map(|u| (u.id, u.team_id)).collect();
    let mut teams: BTreeMap<u8, TeamMetrics> = initial.teams.iter().map(|t| {
        (t.id, TeamMetrics { team_id: t.id, ..Default::default() })
    }).collect();
    for team in owners.values() {
        let m = teams.get_mut(team).expect("initial unit team");
        m.initial_units += 1;
        m.remaining += 1;
    }
    let mut ledger = CargoLedger::default();
    let mut previous = initial.units;
    let exits = initial.exits;
    let mut turns = 0;
    let mut summaries = Vec::new();
    while turns < max_turns && if population.is_some() { teams.values().any(|t| t.remaining > 0) } else { teams[&0].remaining > 0 } {
        let log = if population.is_some() {
            // Collect every decision at the same revision before any mutation.
            let orders = joint_agents.iter_mut().map(|(id, agent)| {
                let obs = game.observation(*id).expect("team exists");
                (*id, agent.decide(&obs))
            }).collect();
            game.step_joint(orders).expect("complete valid joint orders")
        } else { match policy {
            Policy::Legacy => game.step_legacy_ai(),
            Policy::ExtractionFirst | Policy::Explorer | Policy::Opportunist | Policy::Cautious | Policy::Greedy | Policy::Hunter | Policy::SelectiveHunter => {
                let observation = game.observation(0).expect("controlled team exists");
                let intent = agent.decide(&observation);
                match game.step_agent(0, intent) {
                    CommandReply::Accepted(reply) => reply.resolved_turn.expect("resolved turn"),
                    CommandReply::Rejected(reply) => panic!("invalid agent intent: {:?}", reply),
                }
            }
        }};
        turns = log.turn;
        let mut summary = TurnSummary {
            turn: turns, moves: 0, attacks: 0, destroyed: 0, extracted: 0,
            recovered_value: 0, controlled: ControlledTurn::default(),
        };
        if timeline {
            for u in previous.iter().filter(|u| u.team_id == 0) {
                summary.controlled.units.push(UnitTrace {
                    unit_id: u.id, before: u.clone(), after: None, path: Vec::new(),
                    cargo_before: ledger.value(u.id), cargo_after: 0,
                    extracted_value: 0, lost_value: 0,
                    exit_distance_before: exits.iter().map(|e| distance(&u.pos, &e.pos)).min(),
                    exit_distance_after: None, target_distance_before: None,
                    target_distance_after: None, damage_taken: 0, terminal: None,
                });
            }
        }
        for event in log.events {
            match event {
                SimEvent::UnitDecision { unit_id, intent, reason, target } if timeline && owners[&unit_id] == 0 => {
                    summary.controlled.decisions.push(DecisionRecord { unit_id, intent, reason, target });
                }
                SimEvent::UnitMoved { unit_id, to, .. } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().moves += 1;
                    summary.moves += 1;
                    if let Some(u) = summary.controlled.units.iter_mut().find(|u| u.unit_id == unit_id) {
                        u.path.push(to);
                    }
                    if owners[&unit_id] == 0 { summary.controlled.moves += 1; }
                }
                SimEvent::Attack { attacker_id, target_id, damage, .. } => {
                    let damage = damage.max(0) as u64;
                    let attacker = teams.get_mut(&owners[&attacker_id]).unwrap();
                    attacker.attacks += 1;
                    attacker.damage_dealt += damage;
                    teams.get_mut(&owners[&target_id]).unwrap().damage_taken += damage;
                    summary.attacks += 1;
                    if owners[&attacker_id] == 0 { summary.controlled.attacks += 1; }
                    if owners[&target_id] == 0 {
                        summary.controlled.incoming_attacks += 1;
                        summary.controlled.damage_taken += damage;
                        if let Some(u) = summary.controlled.units.iter_mut().find(|u| u.unit_id == target_id) {
                            u.damage_taken += damage;
                        }
                    }
                }
                SimEvent::UnitDestroyed { unit_id } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().destroyed += 1;
                    summary.destroyed += 1;
                    let lost = ledger.settle(unit_id);
                    teams.get_mut(&owners[&unit_id]).unwrap().lost_value += lost;
                    if let Some(u) = summary.controlled.units.iter_mut().find(|u| u.unit_id == unit_id) {
                        u.lost_value = lost;
                        u.terminal = Some("destroyed");
                    }
                    if owners[&unit_id] == 0 { summary.controlled.destroyed += 1; }
                }
                SimEvent::UnitExited { unit_id, .. } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().extracted += 1;
                    summary.extracted += 1;
                    let extracted = ledger.settle(unit_id);
                    teams.get_mut(&owners[&unit_id]).unwrap().extracted_value += extracted;
                    if let Some(u) = summary.controlled.units.iter_mut().find(|u| u.unit_id == unit_id) {
                        u.extracted_value = extracted;
                        u.terminal = Some("extracted");
                    }
                    if owners[&unit_id] == 0 { summary.controlled.extracted += 1; }
                }
                SimEvent::LootRecovered { unit_id, value, .. } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().recovered_value += u64::from(value);
                    summary.recovered_value += u64::from(value);
                    ledger.recover(unit_id, value);
                    if owners[&unit_id] == 0 { summary.controlled.recovered_value += u64::from(value); }
                }
                _ => {}
            }
        }
        for m in teams.values_mut() {
            m.remaining = 0;
        }
        for unit in &log.units {
            teams.get_mut(&unit.team_id).unwrap().remaining += 1;
        }
        for u in &mut summary.controlled.units {
            u.after = log.units.iter().find(|v| v.id == u.unit_id).cloned();
            u.cargo_after = ledger.value(u.unit_id);
            let end = u.after.as_ref().map(|v| &v.pos)
                .or_else(|| u.path.last()).unwrap_or(&u.before.pos);
            u.exit_distance_after = exits.iter().map(|e| distance(end, &e.pos)).min();
            if let Some(target) = summary.controlled.decisions.iter()
                .find(|d| d.unit_id == u.unit_id).and_then(|d| d.target.as_ref()) {
                u.target_distance_before = Some(distance(&u.before.pos, target));
                u.target_distance_after = Some(distance(end, target));
            }
        }
        previous = log.units;
        summary.controlled.remaining = teams[&0].remaining;
        if timeline {
            summaries.push(summary);
        }
    }
    for (id, value) in ledger.carried {
        teams.get_mut(&owners[&id]).unwrap().carried_value += value;
    }
    let player = &teams[&0];
    let extracted_value = player.extracted_value;
    let terminal = if player.remaining > 0 {
        Terminal::TurnCap
    } else if player.destroyed == 0 {
        Terminal::Extracted
    } else if player.extracted == 0 {
        Terminal::Destroyed
    } else {
        Terminal::Mixed
    };
    Report {
        schema_version: 3,
        seed: seed.to_string(),
        engine_version: env!("CARGO_PKG_VERSION"),
        agent: policy.name(),
        population: population.map(Population::name),
        team_policies,
        information_model: if population.is_some() { "all teams use own units, known exits, team beliefs and current visible contacts; simultaneous movement orders" } else { match policy {
            Policy::Legacy => "legacy AI accesses authoritative enemy state; not fair player observations",
            Policy::ExtractionFirst | Policy::Explorer | Policy::Opportunist | Policy::Cautious | Policy::Greedy | Policy::Hunter | Policy::SelectiveHunter => "team 0 uses own units, known exits, team beliefs and current visible contacts; opponents remain legacy AI",
        }},
        config: game.config().clone(),
        max_turns,
        controlled_team: 0,
        terminal,
        turns,
        teams: teams.into_values().collect(),
        extracted_value: Some(extracted_value),
        timeline: summaries,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricted_observation_and_extraction_policy() {
        let mut game = Game::new(42);
        let obs = game.observation(0).unwrap();
        assert!(obs.own_units.iter().all(|u| u.team_id == 0));
        assert!(game.observation(u8::MAX).is_none());
        let json = serde_json::to_value(&obs).unwrap();
        for key in ["units", "loot", "events", "teams"] { assert!(json.get(key).is_none()); }
        let intent = ExtractionFirst::default().decide(&obs);
        assert_eq!(intent.unit_intents.len(), obs.own_units.len());
        assert!(matches!(game.step_agent(0, intent), CommandReply::Accepted(_)));
        assert_eq!(game.revision(), 1);
    }

    #[test]
    fn extraction_policy_is_repeatable() {
        let a = run_with_policy(42, 20, true, Policy::ExtractionFirst);
        let b = run_with_policy(42, 20, true, Policy::ExtractionFirst);
        assert_eq!(serde_json::to_string(&a).unwrap(), serde_json::to_string(&b).unwrap());
        let legacy = run(42, 20, true);
        assert_eq!(serde_json::to_value(&a.config).unwrap(), serde_json::to_value(&legacy.config).unwrap());
        assert!(a.timeline.iter().any(|t| t.controlled.moves > 0));
    }

    #[test]
    fn expedition_policies_are_repeatable() {
        for policy in [Policy::Explorer, Policy::Opportunist, Policy::Cautious, Policy::Greedy, Policy::Hunter, Policy::SelectiveHunter] {
            let a = run_with_policy(42, 60, true, policy);
            let b = run_with_policy(42, 60, true, policy);
            assert_eq!(serde_json::to_string(&a).unwrap(), serde_json::to_string(&b).unwrap());
            assert!(a.timeline.iter().any(|t| t.controlled.moves > 0));
            for team in a.teams {
                assert_eq!(team.recovered_value, team.extracted_value + team.lost_value + team.carried_value);
                assert_eq!(team.initial_units, team.extracted + team.destroyed + team.remaining);
            }
        }
    }

    #[test]
    fn cargo_ledger_settles_once_and_keeps_owners_separate() {
        let mut ledger = CargoLedger::default();
        ledger.recover(1, 10);
        ledger.recover(1, 20);
        ledger.recover(2, 5);
        assert_eq!(ledger.settle(1), 30);
        assert_eq!(ledger.settle(1), 0);
        assert_eq!(ledger.value(2), 5);
    }

    #[test]
    fn seeded_report_is_repeatable() {
        let a = serde_json::to_string(&run(42, 8, true)).unwrap();
        let b = serde_json::to_string(&run(42, 8, true)).unwrap();
        assert_eq!(a, b);
    }

    #[test]
    fn legacy_ai_steps_and_moves() {
        let mut game = Game::new(42);
        let mut moved = false;
        for expected in 1..=5 {
            let log = game.step_legacy_ai();
            assert_eq!(log.turn, expected);
            assert_eq!(game.revision(), u64::from(expected));
            moved |= log.events.iter().any(|e| matches!(e, SimEvent::UnitMoved { .. }));
        }
        assert!(moved, "baseline should not hold all units");
    }

    #[test]
    fn zero_cap_never_steps() {
        let report = run(42, 0, true);
        assert_eq!(report.turns, 0);
        assert_eq!(report.terminal, Terminal::TurnCap);
        assert!(report.timeline.is_empty());
    }

    #[test]
    fn report_conserves_units_and_bounds_turns() {
        let report = run(42, 12, true);
        assert!(report.turns <= 12);
        assert_eq!(report.turns as usize, report.timeline.len());
        let controlled = &report.teams[0];
        assert_eq!(report.timeline.iter().map(|t| t.controlled.recovered_value).sum::<u64>(), controlled.recovered_value);
        assert_eq!(report.timeline.iter().map(|t| u64::from(t.controlled.moves)).sum::<u64>(), controlled.moves);
        assert_eq!(report.timeline.iter().map(|t| u64::from(t.controlled.attacks)).sum::<u64>(), controlled.attacks);
        assert_eq!(report.timeline.iter().map(|t| t.controlled.damage_taken).sum::<u64>(), controlled.damage_taken);
        for team in report.teams {
            assert_eq!(team.initial_units, team.remaining + team.extracted + team.destroyed);
            assert_eq!(team.recovered_value, team.extracted_value + team.lost_value + team.carried_value);
        }
    }
}

fn make_agent(policy: Policy) -> Box<dyn Agent> {
    match policy {
        Policy::Legacy | Policy::ExtractionFirst => Box::new(ExtractionFirst::default()),
        Policy::Explorer => Box::new(ExpeditionAgent::new(ExpeditionStyle::Explorer)),
        Policy::Opportunist => Box::new(ExpeditionAgent::new(ExpeditionStyle::Opportunist)),
        Policy::Cautious => Box::new(ExpeditionAgent::new(ExpeditionStyle::Cautious)),
        Policy::Greedy => Box::new(ExpeditionAgent::new(ExpeditionStyle::Greedy)),
        Policy::Hunter => Box::new(ExpeditionAgent::new(ExpeditionStyle::Hunter)),
        Policy::SelectiveHunter => Box::new(SelectiveHunter::default()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fitting { Budget, Combat, Salvage, Survival }

pub use crate::game::strategy::Strategy;
impl Fitting {
    pub fn name(self) -> &'static str {
        match self { Self::Budget => "budget", Self::Combat => "combat", Self::Salvage => "salvage", Self::Survival => "survival" }
    }
    fn modules(self) -> &'static [crate::game::equipment::ModuleKind] {
        use crate::game::equipment::ModuleKind::*;
        match self {
            Self::Budget => &[],
            Self::Combat => &[ImprovedWeapon, ReinforcedArmour],
            Self::Salvage => &[AdvancedSensors, CargoExpansion],
            Self::Survival => &[ImprovedPropulsion, ReinforcedArmour],
        }
    }
}

#[derive(Debug, Serialize)]
pub struct CampaignRound {
    pub settlement: crate::game::campaign::Settlement,
    pub before: crate::game::campaign::CampaignView,
    pub equipment_cost: u64,
    pub module_repair_cost: u64,
    pub fitting_repair_cost: u64,
    pub repair_cost: u64,
    pub replacement_cost: u64,
    pub expansion_cost: u64,
    pub after: crate::game::campaign::CampaignView,
}

#[derive(Debug, Serialize)]
pub struct CampaignReport {
    pub schema_version: u32,
    pub seed: String,
    pub agent: &'static str,
    pub fitting: &'static str,
    pub strategy: &'static str,
    pub module_salvage: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extraction_mode: Option<&'static str>,
    pub requested_expeditions: u32,
    pub max_turns: u32,
    pub rounds: Vec<CampaignRound>,
    pub final_state: crate::game::campaign::CampaignView,
    pub terminal: &'static str,
}

/// Run a persistent campaign with a simple, fixed hangar policy: repair affordable
/// damage and replace lost ships up to the original two-hull roster size.
pub fn run_campaign(seed: u64, expeditions: u32, max_turns: u32, policy: Policy) -> Result<CampaignReport, &'static str> {
    run_fitted_campaign(seed, expeditions, max_turns, policy, Fitting::Budget)
}

pub fn run_fitted_campaign(seed: u64, expeditions: u32, max_turns: u32, policy: Policy, fitting: Fitting) -> Result<CampaignReport, &'static str> {
    run_salvage_campaign(seed, expeditions, max_turns, policy, fitting, false)
}

pub fn run_salvage_campaign(seed: u64, expeditions: u32, max_turns: u32, policy: Policy, fitting: Fitting, module_salvage: bool) -> Result<CampaignReport, &'static str> {
    run_strategic_campaign(seed, expeditions, max_turns, policy, fitting, module_salvage, Strategy::Fixed)
}

pub fn run_strategic_campaign(seed: u64, expeditions: u32, max_turns: u32, policy: Policy, fitting: Fitting, module_salvage: bool, strategy: Strategy) -> Result<CampaignReport, &'static str> {
    run_campaign_mode(seed, expeditions, max_turns, policy, fitting, module_salvage, strategy, false)
}

/// Opt into canonical zones and charging; preserve the legacy benchmark.
pub fn run_formed_campaign(seed: u64, expeditions:u32, max_turns:u32, policy:Policy, fitting:Fitting,
    module_salvage:bool, strategy:Strategy) -> Result<CampaignReport, &'static str> {
    run_campaign_mode(seed, expeditions, max_turns, policy, fitting, module_salvage, strategy, true)
}

fn run_campaign_mode(seed:u64, expeditions:u32, max_turns:u32, policy:Policy, fitting:Fitting,
    module_salvage:bool, strategy:Strategy, formed:bool) -> Result<CampaignReport, &'static str> {
    use crate::game::campaign::Campaign;
    if policy == Policy::Legacy { return Err("campaign requires an observation-based policy"); }
    if expeditions == 0 || max_turns == 0 { return Err("positive expedition and turn limits required"); }
    seed.checked_add(u64::from(expeditions - 1)).ok_or("seed range overflows")?;
    let mut campaign = if module_salvage { Campaign::default() } else { Campaign::cash_only() };
    let mut rounds = Vec::new();
    for offset in 0..expeditions {
        let ids = strategy.select(&campaign.view());
        if ids.is_empty() { break; }
        let (equipment_cost, module_repair_cost, fitting_repair_cost) = prepare_fleet(&mut campaign, &ids, fitting, strategy)?;
        let before = campaign.view();
        if formed {campaign.deploy_formed(seed + u64::from(offset), &ids)?;} else {campaign.deploy(seed + u64::from(offset), &ids)?;}
        let mut agent = make_agent(policy);
        for _ in 0..max_turns {
            if campaign.ready_to_settle() { break; }
            let obs = campaign.observation().ok_or("missing observation")?;
            if !matches!(campaign.step_agent(agent.decide(&obs))?, CommandReply::Accepted(_)) {
                return Err("agent command rejected");
            }
        }
        let settlement = campaign.settle(true)?;
        let (repair_cost, replacement_cost, expansion_cost) = reinvest(&mut campaign, strategy)?;
        rounds.push(CampaignRound { settlement, before, equipment_cost, module_repair_cost, fitting_repair_cost, repair_cost, replacement_cost, expansion_cost, after: campaign.view() });
    }
    let final_state = campaign.view();
    let terminal = if final_state.fleet.is_empty() { "bankrupt" } else { "completed" };
    Ok(CampaignReport { schema_version: 4, seed: seed.to_string(), agent: policy.name(), fitting: fitting.name(), strategy: strategy.name(), module_salvage,
        extraction_mode: formed.then_some("gravity_charge"), requested_expeditions: expeditions, max_turns, rounds, final_state, terminal })
}

#[cfg(test)]
mod strategic_tests {
    use super::*;
    #[test]
    fn formed_campaign_exercises_charging() {
        let a=run_formed_campaign(42,1,12,Policy::ExtractionFirst,Fitting::Budget,false,Strategy::Fixed).unwrap();
        let b=run_formed_campaign(42,1,12,Policy::ExtractionFirst,Fitting::Budget,false,Strategy::Fixed).unwrap();
        assert_eq!(serde_json::to_string(&a).unwrap(),serde_json::to_string(&b).unwrap());
        assert_eq!(a.rounds.len(),1);
    }

    #[test]
    fn strategic_campaign_is_repeatable_and_reserves_survive() {
        let a = run_strategic_campaign(42, 3, 10, Policy::Opportunist, Fitting::Salvage, true, Strategy::Balanced).unwrap();
        let b = run_strategic_campaign(42, 3, 10, Policy::Opportunist, Fitting::Salvage, true, Strategy::Balanced).unwrap();
        assert_eq!(serde_json::to_string(&a).unwrap(), serde_json::to_string(&b).unwrap());
        assert_eq!(a.rounds[0].settlement.deployed.len(), 1);
        for round in &a.rounds {
            for ship in &round.before.fleet {
                if !round.settlement.deployed.contains(&ship.id) {
                    let after = round.after.fleet.iter().find(|s| s.id == ship.id).expect("reserve hull survives");
                    assert_eq!(after.modules, ship.modules);
                    assert!(after.hp >= ship.hp);
                }
            }
        }
    }
}

#[cfg(test)]
mod ecosystem_tests {
    use super::*;
    #[test]
    fn all_team_experiment_is_repeatable_and_conserves_cargo() {
        for pop in [Population::Mixed, Population::Salvagers, Population::Predators, Population::Cautious] {
            let a = run_ecosystem(42, 60, true, Policy::Opportunist, pop);
            let b = run_ecosystem(42, 60, true, Policy::Opportunist, pop);
            assert_eq!(serde_json::to_string(&a).unwrap(), serde_json::to_string(&b).unwrap());
            assert_eq!(a.team_policies.len(), a.teams.len());
            assert!(a.team_policies.values().all(|p| *p != "legacy-ai"));
            assert!(a.turns == 60 || a.teams.iter().all(|t| t.remaining == 0));
            for t in a.teams {
                assert_eq!(t.initial_units, t.extracted+t.destroyed+t.remaining);
                assert_eq!(t.recovered_value, t.extracted_value+t.lost_value+t.carried_value);
            }
        }
    }
}

fn prepare_fleet(campaign: &mut crate::game::campaign::Campaign, ids: &[u32], fitting: Fitting, strategy: Strategy) -> Result<(u64,u64,u64), &'static str> {
    use crate::game::equipment::{capacity,supports_slot};
    let profile = strategy.profile();
        let mut equipment_cost = 0;
        let mut module_repair_cost = 0;
        let mut fitting_repair_cost = 0;
        for ship in campaign.view().fleet.into_iter().filter(|s| ids.contains(&s.id)) {
            let mut used: u32 = ship.modules.values().map(|m| m.kind.definition().fitting_cost).sum();
            for &kind in fitting.modules() {
                let def = kind.definition();
                if !supports_slot(ship.archetype,def.slot) || ship.modules.contains_key(&def.slot) || used + def.fitting_cost > capacity(ship.archetype) { continue; }
                // Prefer reclaimed modules of the desired kind; restore before fitting.
                let stash = campaign.view().stash;
                let module = if let Some(module) = stash.iter().filter(|m| m.kind == kind).max_by_key(|m| (m.integrity, std::cmp::Reverse(m.id))) {
                    if campaign.view().credits < module.repair_cost() + profile.cash_reserve { continue; }
                    module_repair_cost += campaign.repair_module(module.id)?;
                    module.id
                } else {
                    if !profile.buy_modules || campaign.view().credits < def.price + profile.cash_reserve { continue; }
                    equipment_cost += def.price;
                    campaign.buy_module(kind)?
                };
                campaign.fit(ship.id, module)?;
                used += def.fitting_cost;
            }
            if fitting != Fitting::Budget {
                if let Ok(cost) = campaign.repair(ship.id) { fitting_repair_cost += cost; }
            }
        }

    Ok((equipment_cost,module_repair_cost,fitting_repair_cost))
}
fn reinvest(campaign: &mut crate::game::campaign::Campaign, strategy: Strategy) -> Result<(u64,u64,u64), &'static str> {
    use crate::game::{campaign::price, sim::AiArchetype};
    let profile = strategy.profile();
        let mut repair_cost = 0;
        for ship in campaign.view().fleet {
            if let Ok(cost) = campaign.repair(ship.id) { repair_cost += cost; }
        }
        let mut replacement_cost = 0;
        // Emergency purchases can draw down reserves to restore a minimum fleet.
        while campaign.view().fleet.len() < 2 {
            let kind = if campaign.view().fleet.iter().any(|s| s.archetype == AiArchetype::Scout) {
                AiArchetype::Dreadnaught
            } else { AiArchetype::Scout };
            if campaign.buy(kind).is_err() { break; }
            replacement_cost += price(kind);
        }
        let mut expansion_cost = 0;
        while strategy != Strategy::Fixed && campaign.view().fleet.len() < profile.fleet_limit {
            let view = campaign.view();
            let kind = strategy.next_hull(&view);
            if view.credits < price(kind) + profile.expansion_reserve { break; }
            campaign.buy(kind)?;
            expansion_cost += price(kind);
        }

    Ok((repair_cost,replacement_cost,expansion_cost))
}

#[derive(Debug, Serialize)]
pub struct RivalReport {
    pub owner: u8,
    pub agent: &'static str,
    pub strategy: &'static str,
    pub fitting: &'static str,
    pub rounds: Vec<CampaignRound>,
    pub final_state: crate::game::campaign::CampaignView,
}

#[derive(Debug, Serialize)]
pub struct SharedRound {
    pub seed: String,
    pub turns: u32,
    pub participants: BTreeMap<u8,u8>, // encounter team -> persistent owner
    pub barbarian_teams: usize,
}

#[derive(Debug, Serialize)]
pub struct RivalEcosystemReport {
    pub schema_version: u32,
    pub seed: String,
    pub rival_slots: usize,
    pub requested_expeditions: u32,
    pub max_turns: u32,
    pub encounters: Vec<SharedRound>,
    pub owners: Vec<RivalReport>,
}

pub fn run_rival_ecosystem(seed: u64, expeditions: u32, max_turns: u32, rival_slots: usize) -> Result<RivalEcosystemReport, &'static str> {
    use crate::game::campaign::Campaign;
    if expeditions == 0 || max_turns == 0 || rival_slots > 4 { return Err("invalid ecosystem bounds"); }
    seed.checked_add(u64::from(expeditions-1)).ok_or("seed range overflows")?;
    let profiles = [
        (Policy::Opportunist, Strategy::Conservative, Fitting::Salvage),
        (Policy::Opportunist, Strategy::Expansionist, Fitting::Salvage),
        (Policy::SelectiveHunter, Strategy::Quality, Fitting::Combat),
        (Policy::Cautious, Strategy::Conservative, Fitting::Survival),
        (Policy::Greedy, Strategy::Balanced, Fitting::Salvage),
    ];
    let mut owners: Vec<_> = (0..profiles.len()).map(|id| Campaign::rival_owner(id as u8)).collect();
    let mut histories: Vec<Vec<CampaignRound>> = (0..profiles.len()).map(|_| Vec::new()).collect();
    let mut encounters = Vec::new();
    for offset in 0..expeditions {
        if owners[0].view().fleet.is_empty() { break; }
        let encounter_seed = seed + u64::from(offset);
        let mut participants = vec![0usize];
        // Rotate available rivals without consuming tactical RNG. Nonparticipants remain dormant.
        for index in 0..4 {
            let id = 1 + ((offset as usize + index) % 4);
            if participants.len() > rival_slots { break; }
            if !owners[id].view().fleet.is_empty() { participants.push(id); }
        }
        let mut prepared = Vec::new();
        let mut rosters = BTreeMap::new();
        let mut mapping = BTreeMap::new();
        for (team,&id) in participants.iter().enumerate() {
            let (_,strategy,fitting) = profiles[id];
            let ids = strategy.select(&owners[id].view());
            let costs = prepare_fleet(&mut owners[id], &ids, fitting, strategy)?;
            let before = owners[id].view();
            rosters.insert(team as u8, owners[id].shared_roster(&ids)?);
            mapping.insert(team as u8,id as u8);
            prepared.push((id, ids, costs, before));
        }
        // Fixed encounter team count isolates nominal population composition.
        let mut game = Game::new_shared(encounter_seed,&rosters,5);
        let initial = game.snapshot();
        for (team,(id,ids,_,_)) in prepared.iter().enumerate() {
            owners[*id].begin_shared(encounter_seed,team as u8,ids,&initial)?;
        }
        let mut agents: Vec<_> = initial.teams.iter().map(|t| {
            let policy = participants.get(t.id as usize).map(|&id| profiles[id].0).unwrap_or(Policy::Hunter);
            (t.id,make_agent(policy))
        }).collect();
        let mut turns = 0;
        for _ in 0..max_turns {
            if participants.iter().all(|&id| owners[id].ready_to_settle()) { break; }
            let orders = agents.iter_mut().map(|(team,agent)| {
                let obs = game.observation(*team).expect("encounter team");
                (*team,agent.decide(&obs))
            }).collect();
            let log = game.step_joint(orders)?;
            turns = log.turn;
            for &id in &participants { owners[id].record_shared(&log); }
        }
        for (id,_,(equipment_cost,module_repair_cost,fitting_repair_cost),before) in prepared {
            let settlement = owners[id].settle(true)?;
            let (repair_cost,replacement_cost,expansion_cost) = reinvest(&mut owners[id],profiles[id].1)?;
            histories[id].push(CampaignRound { settlement,before,equipment_cost,module_repair_cost,fitting_repair_cost,repair_cost,replacement_cost,expansion_cost,after:owners[id].view() });
        }
        // Every module is globally unique across fitted equipment and stashes.
        let mut module_ids = std::collections::BTreeSet::new();
        for owner in &owners {
            let view = owner.view();
            for module in view.stash.iter().chain(view.fleet.iter().flat_map(|s| s.modules.values())) {
                assert!(module_ids.insert(module.id), "module duplicated across owners");
            }
        }
        encounters.push(SharedRound { seed: encounter_seed.to_string(), turns, participants:mapping, barbarian_teams:5-participants.len() });
    }
    let owners = owners.iter().zip(histories).enumerate().map(|(id,(owner,rounds))| {
        let (agent,strategy,fitting) = profiles[id];
        RivalReport { owner:id as u8, agent:agent.name(), strategy:strategy.name(), fitting:fitting.name(), rounds, final_state:owner.view() }
    }).collect();
    Ok(RivalEcosystemReport { schema_version:1,seed:seed.to_string(),rival_slots,requested_expeditions:expeditions,max_turns,encounters,owners })
}

#[cfg(test)]
mod rival_tests {
    use super::*;
    #[test]
    fn shared_campaign_is_repeatable_and_dormant_owners_unchanged() {
        let a = run_rival_ecosystem(42,3,10,2).unwrap();
        let b = run_rival_ecosystem(42,3,10,2).unwrap();
        assert_eq!(serde_json::to_string(&a).unwrap(),serde_json::to_string(&b).unwrap());
        assert!(a.encounters.iter().all(|e| e.participants.len()+e.barbarian_teams==5));
        let c = run_rival_ecosystem(42,3,10,0).unwrap();
        for owner in &c.owners[1..] {
            assert!(owner.rounds.is_empty());
            assert_eq!(owner.final_state.asset_value,460);
        }
    }
}

#[cfg(not(target_arch="wasm32"))]
mod rival_economy;
#[cfg(not(target_arch="wasm32"))]
pub use rival_economy::*;
