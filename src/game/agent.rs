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
