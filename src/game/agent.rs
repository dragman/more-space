use super::protocol::{TeamId, TeamTurnIntent, UnitIntent};
use super::sim::{AiArchetype, CellRef, ExitPointView, TeamBeliefCell, UnitView};
use serde::Serialize;
use std::collections::BTreeMap;

/// Current visual contact only; no exact enemy HP, inventory or hidden fittings.
#[derive(Debug, Clone, Serialize)]
pub struct VisibleContact {
    pub id: u32,
    pub team_id: TeamId,
    pub pos: CellRef,
    pub archetype: AiArchetype,
    // Upper bound of observed health quartile (25, 50, 75, 100).
    pub health_band: u32,
    pub attack_range: u32,
    pub attack_damage: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct TeamObservation {
    pub turn: u32,
    pub revision: u64,
    pub team_id: TeamId,
    pub grid_radius: u32,
    pub own_units: Vec<UnitView>,
    pub visible_contacts: Vec<VisibleContact>,
    pub carried_modules: BTreeMap<u32, Vec<super::equipment::ModuleCargo>>,
    pub known_exits: Vec<ExitPointView>,
    pub extraction_targets: BTreeMap<u32, Vec<CellRef>>,
    pub extraction_status: Vec<super::sim::ExtractionStatus>,
    pub beliefs: Vec<TeamBeliefCell>,
}

pub trait Agent {
    fn decide(&mut self, observation: &TeamObservation) -> TeamTurnIntent;
}

#[derive(Default)]
pub struct ExtractionFirst {
    destinations: BTreeMap<u32, u32>,
    navigation: BTreeMap<u32,(super::sim::DestinationMemory,Option<crate::hex::CubeCoord>)>,
}

fn distance(a: &CellRef, b: &CellRef) -> u32 {
    let q = i64::from(a.q) - i64::from(b.q);
    let r = i64::from(a.r) - i64::from(b.r);
    q.abs().max(r.abs()).max((q+r).abs()) as u32
}

// Observation positions are still cell coordinates; published attack ranges
// are reference distances. Keep the agent's ranking metric unchanged.
fn within_attack_range(a: &CellRef, b: &CellRef, range: u32) -> bool {
    crate::hex::cell_steps_to_ticks(distance(a, b)) <= crate::hex::reference_ticks(range)
}

impl ExtractionFirst {
    fn retain_live(&mut self,obs:&TeamObservation) {
        self.destinations.retain(|id,_|obs.own_units.iter().any(|u|u.id==*id));
        self.navigation.retain(|id,_|obs.own_units.iter().any(|u|u.id==*id));
    }
    fn order_for(&mut self,observation:&TeamObservation,unit:&UnitView)->UnitIntent {
        let charge=observation.extraction_status.iter().find(|c|c.unit_id==unit.id);
        if charge.is_some_and(|c|c.zone_id.is_some()){return UnitIntent::Hold{unit_id:unit.id};}
        if let Some(targets)=observation.extraction_targets.get(&unit.id) {
            let coord=|p:&CellRef|crate::hex::CubeCoord::new(p.q,-p.q-p.r,p.r);
            let here=coord(&unit.pos);
            let (memory,last)=self.navigation.entry(unit.id).or_default();
            memory.observe(here,*last,observation.turn,true);
            let target=targets.iter().map(coord).find(|&p|p==here||memory.not_rejected(p,observation.turn));
            *last=target;
            return match target {
                Some(p) if p!=here=>UnitIntent::Move{unit_id:unit.id,to_cell_id:crate::hex::pack_id(p.x,p.z)},
                _=>UnitIntent::Hold{unit_id:unit.id},
            };
        }
        // Preserve the legacy point-exit behaviour on non-campaign maps.
            let existing = self.destinations.get(&unit.id).copied();
            let exit = existing.and_then(|id| observation.known_exits.iter().find(|e| e.id == id))
                .or_else(|| observation.known_exits.iter().min_by_key(|e| {
                    let risk=charge.map_or(0,|c|{
                        let enemy=observation.beliefs.iter().find(|b|b.cell_id==e.pos.id).map_or(0.0,|b|b.enemy);
                        (enemy * f64::from(c.required) * 4.0).round() as u32
                    });
                    (distance(&unit.pos,&e.pos)+risk,e.id)
                }));
            if let Some(exit) = exit {
                self.destinations.insert(unit.id, exit.id);
                UnitIntent::Move { unit_id: unit.id, to_cell_id: crate::hex::pack_id(exit.pos.q, exit.pos.r) }
            } else {
                UnitIntent::Hold { unit_id: unit.id }
            }

    }
}
impl Agent for ExtractionFirst {
    fn decide(&mut self,observation:&TeamObservation)->TeamTurnIntent {
        self.retain_live(observation);
        TeamTurnIntent{unit_intents:observation.own_units.iter().map(|u|self.order_for(observation,u)).collect()}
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
        self.extraction.retain_live(obs);
        let exit_orders = obs.extraction_targets.is_empty().then(||self.extraction.decide(obs));
        let mut reserved = std::collections::BTreeSet::new();
        let mut orders = Vec::new();
        for unit in &obs.own_units {
            let plan = self.plans.entry(unit.id).or_insert_with(|| UnitPlan {
                initial_hp: unit.hp, ..Default::default()
            });
            if obs.extraction_status.iter().any(|c|c.unit_id==unit.id&&c.zone_id.is_some()) {
                plan.extracting=true;
                orders.push(UnitIntent::Hold{unit_id:unit.id});
                continue;
            }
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
            let order=if let Some(exits)=&exit_orders {
                exits.unit_intents.iter().find(|order|match order {
                    UnitIntent::Move{unit_id,..}|UnitIntent::Hold{unit_id}=>*unit_id==unit.id,
                }).expect("exit policy covers own units").clone()
            }else{self.extraction.order_for(obs,unit)};
            orders.push(order);
        }
        TeamTurnIntent { unit_intents: orders }
    }
}


/// Experimental hunter: assess local threats each turn rather than chasing
/// every enemy signal. Uses the same movement-only orders and automatic combat
/// as other policies. No hidden contacts or persistent enemy tracks.
#[derive(Default)]
pub struct SelectiveHunter {
    initial_hp: BTreeMap<u32, i32>,
    extracting: std::collections::BTreeSet<u32>,
    extraction: ExtractionFirst,
    visited: BTreeMap<u32, std::collections::BTreeSet<u64>>,
}

fn contact_power(c: &VisibleContact) -> f64 {
    let hull_hp = match c.archetype { AiArchetype::Scout => 24.0, AiArchetype::Dreadnaught => 32.0 };
    // Upper health band and observed firepower are conservative estimates.
    hull_hp * f64::from(c.health_band) / 100.0 * f64::from(c.attack_damage.max(1)) * f64::from(c.attack_range.max(1))
}
fn own_power(u: &UnitView) -> f64 {
    f64::from(u.hp.max(0)) * f64::from(u.attack_damage.max(1)) * f64::from(u.attack_range.max(1))
}

fn engagement_score(unit: &UnitView, target: &VisibleContact, contacts: &[VisibleContact]) -> Option<f64> {
    let d = distance(&unit.pos, &target.pos);
    // All visible nearby enemies are potential threats, regardless of team.
    // Do not count friendly ships as support: they may have other objectives.
    let opposition: f64 = contacts.iter().filter(|c| c.id == target.id ||
        within_attack_range(&c.pos, &target.pos, c.attack_range.saturating_add(2)) ||
        within_attack_range(&c.pos, &unit.pos, c.attack_range.saturating_add(1)))
        .map(contact_power).sum();
    let ratio = own_power(unit) / opposition.max(1.0);
    if ratio < 1.5 { return None; }
    // Prefer expensive hulls and observed weapon upgrades, but only after
    // the safety gate. Value is a proxy, not a claim about actual cargo.
    let hull_value = match target.archetype { AiArchetype::Scout => 100.0, AiArchetype::Dreadnaught => 160.0 };
    let base_damage = match target.archetype { AiArchetype::Scout => 4, AiArchetype::Dreadnaught => 5 };
    let value = hull_value + if target.attack_damage > base_damage { 80.0 } else { 0.0 };
    Some(value * ratio.min(3.0) / (1.0 + f64::from(d)))
}

impl Agent for SelectiveHunter {
    fn decide(&mut self, obs: &TeamObservation) -> TeamTurnIntent {
        self.extraction.retain_live(obs);
        let exits=obs.extraction_targets.is_empty().then(||self.extraction.decide(obs));
        let mut reserved = std::collections::BTreeSet::new();
        let mut orders = Vec::new();
        for unit in &obs.own_units {
            if obs.extraction_status.iter().any(|c|c.unit_id==unit.id&&c.zone_id.is_some()) {
                self.extracting.insert(unit.id);
                orders.push(UnitIntent::Hold{unit_id:unit.id});
                continue;
            }
            let initial = *self.initial_hp.entry(unit.id).or_insert(unit.hp);
            let here = crate::hex::pack_id(unit.pos.q, unit.pos.r);
            let visited = self.visited.entry(unit.id).or_default();
            visited.insert(here);
            let valuable_cargo = obs.carried_modules.get(&unit.id).is_some_and(|m| m.iter().any(|m| m.value() >= 40));
            if obs.turn >= 24 || i64::from(unit.hp)*100 <= i64::from(initial)*60 ||
                unit.inventory_used >= unit.inventory_slots || valuable_cargo {
                self.extracting.insert(unit.id);
            }
            if !self.extracting.contains(&unit.id) {
                let target = obs.visible_contacts.iter()
                    .filter(|c| !reserved.contains(&c.id))
                    .filter_map(|c| engagement_score(unit,c,&obs.visible_contacts).map(|score| (c,score)))
                    .max_by(|(a,x),(b,y)| x.total_cmp(y).then_with(|| b.id.cmp(&a.id)));
                if let Some((contact,_)) = target {
                    reserved.insert(contact.id);
                    // Hold within weapon range; automatic combat chooses actual target.
                    orders.push(if within_attack_range(&unit.pos,&contact.pos,unit.attack_range) {
                        UnitIntent::Hold { unit_id: unit.id }
                    } else {
                        UnitIntent::Move { unit_id: unit.id, to_cell_id: crate::hex::pack_id(contact.pos.q,contact.pos.r) }
                    });
                    continue;
                }
                // Avoid searching while a dangerous contact is visible. With
                // no visible enemies, investigate signals from outside visual
                // range, or pick up loot. Reassess at the next observation.
                if obs.visible_contacts.is_empty() {
                    let target = obs.beliefs.iter().filter_map(|b| {
                        let id = b.cell_id.parse::<u64>().ok()?;
                        if visited.contains(&id) || obs.known_exits.iter().any(|e| e.pos.id == b.cell_id) { return None; }
                        let d = distance(&unit.pos,&cell(id));
                        if b.loot < 0.35 && (b.enemy < 0.5 || d <= unit.visible_radius) { return None; }
                        Some((id, 8.0*b.loot + 4.0*b.enemy - 0.35*f64::from(d)))
                    }).max_by(|(a,x),(b,y)| x.total_cmp(y).then_with(|| b.cmp(a)));
                    if let Some((id,_)) = target {
                        orders.push(UnitIntent::Move { unit_id: unit.id, to_cell_id: id });
                        continue;
                    }
                }
                self.extracting.insert(unit.id);
            }
            orders.push(if let Some(exits)=&exits {
                exits.unit_intents.iter().find(|o|match o {
                    UnitIntent::Move{unit_id,..}|UnitIntent::Hold{unit_id}=>*unit_id==unit.id,
                }).expect("exit policy covers own unit").clone()
            }else{self.extraction.order_for(obs,unit)});
        }
        TeamTurnIntent { unit_intents: orders }
    }
}

#[cfg(test)]
mod selective_tests {
    use super::*;
    #[test]
    fn weak_contact_is_preferred_and_escorts_veto_attack() {
        let unit = UnitView { id: 1, team_id: 0, archetype: AiArchetype::Dreadnaught, hull_dimensions: AiArchetype::Dreadnaught.hull_dimensions(), hp: 32, hp_max: 32,
            pos: cell(crate::hex::pack_id(0,0)), occupied_cells: None, heading: super::super::sim::HexHeading::East, attack_range: 3, attack_damage: 5, movement_range: 1,
            weapon_type: super::super::sim::WeaponType::Railgun, inventory_slots: 4,
            inventory_used: 0, cargo:Vec::new(), visible_radius: 4, has_active_scan: true };
        let weak = VisibleContact { id: 2, team_id: 1, pos: cell(crate::hex::pack_id(2,0)),
            archetype: AiArchetype::Scout, health_band: 25, attack_range: 2, attack_damage: 4 };
        let strong = VisibleContact { id: 3, team_id: 1, pos: cell(crate::hex::pack_id(2,1)),
            archetype: AiArchetype::Dreadnaught, health_band: 100, attack_range: 3, attack_damage: 7 };
        assert!(engagement_score(&unit,&weak,&[weak.clone()]).is_some());
        assert!(engagement_score(&unit,&strong,&[strong.clone()]).is_none());
        assert!(engagement_score(&unit,&weak,&[weak.clone(),strong]).is_none());
    }
}
