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
pub enum ExpeditionStyle { Explorer, Opportunist }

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
        let exit_orders = self.extraction.decide(obs);
        let mut reserved = std::collections::BTreeSet::new();
        let mut orders = Vec::new();
        for unit in &obs.own_units {
            let plan = self.plans.entry(unit.id).or_insert_with(|| UnitPlan {
                initial_hp: unit.hp, ..Default::default()
            });
            let here = crate::hex::pack_id(unit.pos.q, unit.pos.r);
            plan.visited.insert(here);
            let budget = match self.style { ExpeditionStyle::Explorer => 14, ExpeditionStyle::Opportunist => 24 };
            if obs.turn >= budget || unit.hp * 2 <= plan.initial_hp
                || (self.style == ExpeditionStyle::Opportunist && unit.inventory_used >= unit.inventory_slots) {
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
                        ExpeditionStyle::Opportunist => {
                            if belief.loot < 0.35 { continue; }
                            10.0 * belief.loot - 0.25 * d as f64 - 5.0 * belief.enemy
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
