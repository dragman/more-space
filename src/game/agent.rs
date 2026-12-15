use super::protocol::{TeamId, TeamTurnIntent, UnitIntent};
use super::sim::{CellRef, ExitPointView, TeamBeliefCell, UnitView};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize)]
pub struct TeamObservation {
    pub turn: u32,
    pub revision: u64,
    pub team_id: TeamId,
    pub grid_radius: u32,
    pub own_units: Vec<UnitView>,
    pub carried_modules: BTreeMap<u32, Vec<super::equipment::ModuleCargo>>,
    pub known_exits: Vec<ExitPointView>,
    pub beliefs: Vec<TeamBeliefCell>,
}

pub trait Agent {
    fn decide(&mut self, observation: &TeamObservation) -> TeamTurnIntent;
}

#[derive(Default)]
pub struct ExtractionFirst {
    destinations: BTreeMap<u32, u32>,
}

fn distance(a: &CellRef, b: &CellRef) -> u32 {
    let q = i64::from(a.q) - i64::from(b.q);
    let r = i64::from(a.r) - i64::from(b.r);
    q.abs().max(r.abs()).max((q+r).abs()) as u32
}

impl Agent for ExtractionFirst {
    fn decide(&mut self, observation: &TeamObservation) -> TeamTurnIntent {
        self.destinations.retain(|id, _| observation.own_units.iter().any(|u| u.id == *id));
        let unit_intents = observation.own_units.iter().map(|unit| {
            let existing = self.destinations.get(&unit.id).copied();
            let exit = existing.and_then(|id| observation.known_exits.iter().find(|e| e.id == id))
                .or_else(|| observation.known_exits.iter().min_by_key(|e| (distance(&unit.pos, &e.pos), e.id)));
            if let Some(exit) = exit {
                self.destinations.insert(unit.id, exit.id);
                UnitIntent::Move { unit_id: unit.id, to_cell_id: crate::hex::pack_id(exit.pos.q, exit.pos.r) }
            } else {
                UnitIntent::Hold { unit_id: unit.id }
            }
        }).collect();
        TeamTurnIntent { unit_intents }
    }
}

// Initial heuristic budgets; not game rules. Keep objectives until reached,
// invalidated, or no progress for four consecutive observations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExpeditionStyle { Explorer, Opportunist, Cautious, Greedy, Hunter }

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Personality {
    pub search_turns: u32,
    pub extract_health_percent: i32,
    pub extract_inventory_percent: u32,
    pub minimum_signal: f64,
    pub loot_weight: f64,
    pub enemy_weight: f64,
    pub distance_weight: f64,
}

impl ExpeditionStyle {
    pub fn personality(self) -> Personality {
        match self {
            Self::Explorer => Personality { search_turns: 14, extract_health_percent: 50, extract_inventory_percent: 101, minimum_signal: 0.0, loot_weight: 0.0, enemy_weight: -4.0, distance_weight: 1.0 },
            Self::Opportunist => Personality { search_turns: 24, extract_health_percent: 50, extract_inventory_percent: 100, minimum_signal: 0.35, loot_weight: 10.0, enemy_weight: -5.0, distance_weight: 0.25 },
            Self::Cautious => Personality { search_turns: 14, extract_health_percent: 75, extract_inventory_percent: 50, minimum_signal: 0.5, loot_weight: 10.0, enemy_weight: -10.0, distance_weight: 0.5 },
            Self::Greedy => Personality { search_turns: 32, extract_health_percent: 30, extract_inventory_percent: 100, minimum_signal: 0.25, loot_weight: 10.0, enemy_weight: -2.0, distance_weight: 0.15 },
            Self::Hunter => Personality { search_turns: 24, extract_health_percent: 40, extract_inventory_percent: 100, minimum_signal: 0.5, loot_weight: 2.0, enemy_weight: 10.0, distance_weight: 0.25 },
        }
    }
}

#[derive(Default)]
struct UnitPlan {
    initial_hp: i32,
    target: Option<u64>,
    last_distance: Option<u32>,
    stalled: u32,
    extracting: bool,
    visited: std::collections::BTreeSet<u64>,
}

pub struct ExpeditionAgent {
    style: ExpeditionStyle,
    plans: BTreeMap<u32, UnitPlan>,
    extraction: ExtractionFirst,
}

impl ExpeditionAgent {
    pub fn new(style: ExpeditionStyle) -> Self {
        Self { style, plans: BTreeMap::new(), extraction: ExtractionFirst::default() }
    }
}

fn cell(id: u64) -> CellRef {
    let (q, r) = crate::hex::unpack_id(id);
    CellRef { id: id.to_string(), q, r }
}

impl Agent for ExpeditionAgent {
    fn decide(&mut self, obs: &TeamObservation) -> TeamTurnIntent {
        self.plans.retain(|id, _| obs.own_units.iter().any(|u| u.id == *id));
        let profile = self.style.personality();
        let exit_orders = self.extraction.decide(obs);
        let mut reserved = std::collections::BTreeSet::new();
        let mut orders = Vec::new();
        for unit in &obs.own_units {
            let plan = self.plans.entry(unit.id).or_insert_with(|| UnitPlan {
                initial_hp: unit.hp, ..Default::default()
            });
            let here = crate::hex::pack_id(unit.pos.q, unit.pos.r);
            plan.visited.insert(here);
            if obs.turn >= profile.search_turns || i64::from(unit.hp) * 100 <= i64::from(plan.initial_hp) * i64::from(profile.extract_health_percent)
                || (self.style != ExpeditionStyle::Explorer && unit.inventory_used.saturating_mul(100) >= unit.inventory_slots.saturating_mul(profile.extract_inventory_percent)) {
                plan.extracting = true;
            }
            if let Some(target) = plan.target {
                let d = distance(&unit.pos, &cell(target));
                if plan.last_distance.is_some_and(|last| d >= last) { plan.stalled += 1; }
                else { plan.stalled = 0; }
                if d == 0 || plan.stalled >= 4 {
                    plan.visited.insert(target);
                    plan.target = None;
                    plan.stalled = 0;
                    plan.last_distance = None;
                } else { plan.last_distance = Some(d); }
            }
            if !plan.extracting && plan.target.is_none() {
                let mut best: Option<(f64, u64)> = None;
                for belief in &obs.beliefs {
                    let Ok(id) = belief.cell_id.parse::<u64>() else { continue };
                    if plan.visited.contains(&id) || reserved.contains(&id)
                        || obs.known_exits.iter().any(|e| e.pos.id == belief.cell_id) { continue; }
                    let d = distance(&unit.pos, &cell(id));
                    if d == 0 { continue; }
                    let score = match self.style {
                        ExpeditionStyle::Explorer => {
                            // Prefer uncertain cells outside current visual radius.
                            if d <= unit.visible_radius { continue; }
                            -((d as f64 - (unit.visible_radius + 2) as f64).abs())
                                - 4.0 * belief.enemy
                        }
                        ExpeditionStyle::Opportunist | ExpeditionStyle::Cautious | ExpeditionStyle::Greedy | ExpeditionStyle::Hunter => {
                            let signal = if self.style == ExpeditionStyle::Hunter { belief.enemy } else { belief.loot };
                            if signal < profile.minimum_signal { continue; }
                            profile.loot_weight * belief.loot - profile.distance_weight * d as f64 + profile.enemy_weight * belief.enemy
                        }
                    };
                    if best.is_none_or(|(old, old_id)| score > old || (score == old && id < old_id)) {
                        best = Some((score, id));
                    }
                }
                if let Some((_, target)) = best {
                    plan.target = Some(target);
                    plan.last_distance = Some(distance(&unit.pos, &cell(target)));
                } else {
                    plan.extracting = true;
                }
            }
            if !plan.extracting {
                if let Some(target) = plan.target {
                    reserved.insert(target);
                    orders.push(UnitIntent::Move { unit_id: unit.id, to_cell_id: target });
                    continue;
                }
            }
            let order = exit_orders.unit_intents.iter().find(|order| match order {
                UnitIntent::Move { unit_id, .. } | UnitIntent::Hold { unit_id } => *unit_id == unit.id,
            }).expect("exit policy covers own units");
            orders.push(order.clone());
        }
        TeamTurnIntent { unit_intents: orders }
    }
}
