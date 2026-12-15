//! Native, offline baseline runner. Legacy AI can inspect hidden state.
use crate::game::{sim::{SimConfig, SimEvent}, Game};
use serde::Serialize;
use std::collections::BTreeMap;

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
    run_game(Game::new(seed), seed, max_turns, timeline)
}

fn run_game(mut game: Game, seed: u64, max_turns: u32, timeline: bool) -> Report {
    let initial = game.snapshot();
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
    let mut turns = 0;
    let mut summaries = Vec::new();
    while turns < max_turns && teams[&0].remaining > 0 {
        let log = game.step_legacy_ai();
        turns = log.turn;
        let mut summary = TurnSummary {
            turn: turns, moves: 0, attacks: 0, destroyed: 0, extracted: 0,
            recovered_value: 0, controlled: ControlledTurn::default(),
        };
        for event in log.events {
            match event {
                SimEvent::UnitDecision { unit_id, intent, reason, target } if timeline && owners[&unit_id] == 0 => {
                    summary.controlled.decisions.push(DecisionRecord { unit_id, intent, reason, target });
                }
                SimEvent::UnitMoved { unit_id, .. } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().moves += 1;
                    summary.moves += 1;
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
                    }
                }
                SimEvent::UnitDestroyed { unit_id } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().destroyed += 1;
                    summary.destroyed += 1;
                    if owners[&unit_id] == 0 { summary.controlled.destroyed += 1; }
                }
                SimEvent::UnitExited { unit_id, .. } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().extracted += 1;
                    summary.extracted += 1;
                    if owners[&unit_id] == 0 { summary.controlled.extracted += 1; }
                }
                SimEvent::LootRecovered { unit_id, value, .. } => {
                    teams.get_mut(&owners[&unit_id]).unwrap().recovered_value += u64::from(value);
                    summary.recovered_value += u64::from(value);
                    if owners[&unit_id] == 0 { summary.controlled.recovered_value += u64::from(value); }
                }
                _ => {}
            }
        }
        for m in teams.values_mut() {
            m.remaining = 0;
        }
        for unit in log.units {
            teams.get_mut(&unit.team_id).unwrap().remaining += 1;
        }
        summary.controlled.remaining = teams[&0].remaining;
        if timeline {
            summaries.push(summary);
        }
    }
    let player = &teams[&0];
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
        schema_version: 2,
        seed: seed.to_string(),
        engine_version: env!("CARGO_PKG_VERSION"),
        agent: "legacy-ai",
        information_model: "legacy AI accesses authoritative enemy state; not fair player observations",
        config: game.config().clone(),
        max_turns,
        controlled_team: 0,
        terminal,
        turns,
        teams: teams.into_values().collect(),
        extracted_value: None,
        timeline: summaries,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        }
    }
}
