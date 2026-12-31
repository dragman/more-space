//! Canonical fleet controller. One objective and one rigid formation per faction.
//! Planning uses own hull/cargo state, direct observations, and own sensor
//! beliefs; actual hidden occupancy is checked only by the shared movement resolver.
use super::*;
#[cfg(test)]
use super::formation_body::FormationBody;
use std::collections::{HashMap, HashSet};
use rustc_hash::FxHashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FleetProfile { Fleet, ExtractionFirst, Explorer, Opportunist, Cautious, Greedy, Hunter, SelectiveHunter }
impl FleetProfile {
    pub fn name(self) -> &'static str {
        match self { Self::Fleet => "fleet-ai", Self::ExtractionFirst => "extraction-first", Self::Explorer => "explorer", Self::Opportunist => "opportunist", Self::Cautious => "cautious", Self::Greedy => "greedy", Self::Hunter => "hunter", Self::SelectiveHunter => "selective-hunter" }
    }
}

#[derive(Debug, Clone, Copy)]
struct Preferences {
    search_turns: u32,
    extract_health: f64,
    cargo_percent: u32,
    cargo_value: u32,
    loaded_after: Option<u32>,
    loot_signal: f64,
    search_radius: u32,
    hunt_ratio: f64,
    // Penalty per point of potential incoming damage when choosing a firing pose.
    // Zero ignores exposure; one weighs worst-case incoming and outgoing equally.
    // Does not control whether to initiate combat (hunt_ratio).
    potential_incoming_damage_weight: f64,
}

impl FleetProfile {
    fn preferences(self, role: Role) -> Preferences {
        // The Fleet profile is the existing live doctrine, including its
        // role-specific cargo deadline. Other profiles change preferences only.
        let mut p = Preferences {
            search_turns: 30, extract_health: 0.65, cargo_percent: 50,
            cargo_value: 70, loaded_after: (role == Role::Scavenger).then_some(16),
            loot_signal: 0.45, search_radius: 12, hunt_ratio: 1.45,
            potential_incoming_damage_weight: 0.5,
        };
        match self {
            Self::Fleet => {},
            Self::ExtractionFirst => { p.search_turns = 0; },
            Self::Explorer => { p.search_turns = 14; p.cargo_percent = 101; p.cargo_value = 150; p.loaded_after = None; p.loot_signal = 0.65; p.search_radius = 16; },
            Self::Opportunist => { p.search_turns = 24; p.extract_health = 0.50; p.cargo_percent = 100; p.cargo_value = 120; p.loaded_after = None; p.loot_signal = 0.35; },
            Self::Cautious => { p.search_turns = 14; p.extract_health = 0.75; p.cargo_value = 50; p.loot_signal = 0.50; },
            Self::Greedy => { p.search_turns = 32; p.extract_health = 0.30; p.cargo_percent = 100; p.cargo_value = 200; p.loaded_after = None; p.loot_signal = 0.25; },
            Self::Hunter => { p.search_turns = 24; p.extract_health = 0.40; p.hunt_ratio = 1.25; },
            Self::SelectiveHunter => { p.hunt_ratio = 1.65; },
        }
        p
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    Scavenger,
    Hunter,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Goal {
    Search,
    Salvage,
    Investigate,
    Engage,
    Evade,
    Extract,
}
#[derive(Debug, Clone, Copy)]
struct Objective {
    kind: Goal,
    target: CubeCoord,
    since: u32,
}
#[derive(Debug, Clone)]
pub(super) struct FleetBrain {
    role: Role,
    profile: FleetProfile,
    pressure: f64,
    goal: Option<Objective>,
    navigation: DestinationMemory,
    last_scan: Option<u32>,
    pub(super) has_kill: bool,
}

// A strategic reference is not a rigid movement pivot. Dispersed fleets
// still have a stable reference ship even without a legal common body.
fn fleet_reference(members:&[&Unit],body:Option<&super::formation_body::FormationBody>)->CubeCoord {
    body.map(|b|b.pose().anchor()).unwrap_or_else(||
        members.iter().min_by_key(|u|u.id).expect("nonempty fleet").pos)
}

fn translated(p: CubeCoord, from: CubeCoord, to: CubeCoord) -> CubeCoord {
    CubeCoord::new(
        p.x + to.x - from.x,
        p.y + to.y - from.y,
        p.z + to.z - from.z,
    )
}
fn offensive_damage(u:&Unit,origin:&CubeCoord,heading:HexHeading,contacts:&[(u32,CubeCoord)])->f64 {
    equipment::fitted_weapons(u.archetype,u.fitted_modules.iter().map(|(key,module)|(key.as_str(),module.kind)))
        .filter_map(|mount| {
            let (_,target)=combat_targeting::acquire(contacts.iter().copied(),
                |pos|mount.target_accuracy(origin,heading,pos),None)?;
            Some(mount.expected_damage(origin,heading,&target))
        }).sum()
}

// Keep each reachable enemy position and heading together for response prediction.
fn reachable_enemy_poses(grid:&Grid,enemy:&Unit,blocked:&HashSet<CubeCoord>)->Vec<(CubeCoord,HexHeading)> {
    let mut poses=vec![(enemy.pos,enemy.heading)];
    if let Ok(body)=super::formation_body::FormationBody::join(grid,&[enemy],blocked) {
        for ((p,h),_) in body.reachable_poses(grid,blocked,movement_steps(enemy.stats.movement_range) as u32) {
            let heading=HexHeading::ALL[h];
            for (_,origin,_) in body.member_cells(super::formation_body::BodyPose::at(p,heading)) {
                poses.push((origin,heading));
            }
        }
    }
    poses
}

// Blend immediate directional exposure with worst-case reachable exposure.
// Equal weights are an experimental baseline, not a movement incentive.
fn threat_envelope(grid:&Grid,enemy:&Unit,blocked:&HashSet<CubeCoord>)->FxHashMap<CubeCoord,f64> {
    let mut threat=FxHashMap::<CubeCoord,f64>::default();
    let mounts:Vec<_>=equipment::fitted_weapons(enemy.archetype,enemy.fitted_modules.iter()
        .map(|(key,module)|(key.as_str(),module.kind))).collect();
    let radius=mounts.iter().map(|m|m.statistics.maximum_range.ceil() as i32).max().unwrap_or(0);
    if radius==0 {return threat;}
    let poses=reachable_enemy_poses(grid,enemy,blocked);
    let mut current=FxHashMap::<CubeCoord,f64>::default();
    for (index,(origin,heading)) in poses.into_iter().enumerate() {
        for q in -radius..=radius {
            for r in -radius..=radius {
                if (q+r).abs()>radius {continue;}
                let target=CubeCoord::new(origin.x+q,origin.y-q-r,origin.z+r);
                let damage:f64=mounts.iter().map(|m|m.expected_damage(&origin,heading,&target)).sum();
                if damage>0.0 {
                    if index==0 {current.insert(target,damage);}
                    let value=threat.entry(target).or_default();
                    *value=value.max(damage);
                }
            }
        }
    }
    for (cell,damage) in &mut threat {
        *damage=0.5*(*damage+current.get(cell).copied().unwrap_or(0.0));
    }
    threat
}

fn firing_pose_score(outgoing:f64,potential_incoming:f64,preferences:Preferences)->f64 {
    outgoing-preferences.potential_incoming_damage_weight*potential_incoming
}

// Evaluate a coherent set of ship poses without changing simulation state.
fn pose_damage<'a>(
    poses:impl Iterator<Item=(&'a Unit,CubeCoord,HexHeading)>,
    contacts:&[(u32,CubeCoord)], threats:&[FxHashMap<CubeCoord,f64>],
)->(f64,f64) {
    let mut outgoing=0.0;
    let mut exposure=vec![0.0_f64;threats.len()];
    for (unit,at,heading) in poses {
        outgoing+=offensive_damage(unit,&at,heading,contacts);
        for (maximum,threat) in exposure.iter_mut().zip(threats) {
            *maximum=maximum.max(threat.get(&at).copied().unwrap_or(0.0));
        }
    }
    (outgoing,exposure.into_iter().sum())
}

// Shared evaluator for a rigid body of any size, including a single ship.
fn firing_pose_candidates(
    grid:&Grid, body:&super::formation_body::FormationBody, members:&[&Unit],
    blocked:&HashSet<CubeCoord>, range:u32, contacts:&[(u32,CubeCoord)],
    threats:&[FxHashMap<CubeCoord,f64>], preferences:Preferences,
    not_rejected:impl Fn(CubeCoord)->bool,
)->Vec<PoseCandidate> {
    let anchor=body.pose().anchor();
    body.reachable_poses(grid,blocked,movement_steps(range) as u32)
        .into_iter().filter_map(|((p,h),cost)|{
            if cost>0 && (p==anchor || !grid.orderable(&p) || !not_rejected(p)) {return None;}
            let heading=HexHeading::ALL[h];
            let cells=body.member_cells(super::formation_body::BodyPose::at(p,heading));
            let (damage,risk)=pose_damage(
                cells.iter().filter_map(|(id,at,_)|members.iter().find(|u|u.id==*id)
                    .map(|u|(*u,*at,heading))),contacts,threats);
            Some((p,h,cost,firing_pose_score(damage,risk,preferences),damage))
        }).collect()
}

type PoseCandidate=(CubeCoord,usize,u32,f64,f64);

// Keep only the best width candidates, preserving the original tie-break order.
fn ranked_pose_beam(candidates:impl Iterator<Item=PoseCandidate>,width:usize)->Vec<PoseCandidate> {
    let mut beam=Vec::<PoseCandidate>::new();
    for candidate in candidates {
        let compare=|(a,ha,ca,da,_):&PoseCandidate,(b,hb,cb,db,_):&PoseCandidate|
            da.total_cmp(db).then_with(||(cb,b.x,b.z,hb).cmp(&(ca,a.x,a.z,ha)));
        let index=beam.partition_point(|existing|compare(existing,&candidate).is_gt());
        if index<width {
            beam.insert(index,candidate);
            if beam.len()>width {beam.pop();}
        }
    }
    beam
}

fn best_firing_pose(
    grid:&Grid, body:&super::formation_body::FormationBody, members:&[&Unit],
    blocked:&HashSet<CubeCoord>, range:u32, contacts:&[(u32,CubeCoord)],
    threats:&[FxHashMap<CubeCoord,f64>], preferences:Preferences,
    not_rejected:impl Fn(CubeCoord)->bool,
)->Option<(CubeCoord,usize,u32,f64)> {
    let candidates=firing_pose_candidates(grid,body,members,blocked,range,contacts,threats,preferences,not_rejected);
    ranked_pose_beam(candidates.into_iter().filter(|(_,_,_,_,damage)|*damage>0.0),1)
        .into_iter().next().map(|(p,h,cost,score,_)|(p,h,cost,score))
}

// Reserve other ships' current footprints and earlier destinations.
fn independent_firing_candidates(
    grid:&Grid,members:&[&Unit],blocked:&HashSet<CubeCoord>,contacts:&[(u32,CubeCoord)],
    threats:&[FxHashMap<CubeCoord,f64>],preferences:Preferences,width:usize,
)->Vec<(Vec<(u32,CubeCoord,HexHeading)>,f64)> {
    if width==0 {return Vec::new();}
    let mut reserved=blocked.clone();
    let mut bodies=Vec::new();
    for &u in members {
        let Ok(body)=super::formation_body::FormationBody::join(grid,&[u],blocked) else {return Vec::new();};
        for (_,_,footprint) in body.member_cells(body.pose()) {reserved.extend(footprint);}
        bodies.push((u,body));
    }
    bodies.sort_by_key(|(u,_)|u.id);
    let mut beam=vec![(reserved,Vec::new(),Vec::new(),0.0_f64,0.0_f64)];
    for (u,body) in &bodies {
        let mut next=Vec::new();
        for (mut reserved,orders,poses,_,_) in beam {
            for (_,_,footprint) in body.member_cells(body.pose()) {
                for cell in footprint {if !blocked.contains(&cell){reserved.remove(&cell);}}
            }
            let candidates=firing_pose_candidates(grid,body,&[*u],&reserved,u.stats.movement_range,
                contacts,threats,preferences,|_|true);
            let mut ranked=ranked_pose_beam(candidates.into_iter(),width);
            if ranked.is_empty() {
                ranked.push((body.pose().anchor(),HexHeading::ALL.iter().position(|h|*h==u.heading).unwrap(),0,0.0,0.0));
            }
            for (p,h,_,_,_) in ranked {
                let heading=HexHeading::ALL[h];
                let mut occupied=reserved.clone();
                let mut predicted=poses.clone();
                let cells=body.member_cells(super::formation_body::BodyPose::at(p,heading));
                if cells.iter().any(|(_,_,footprint)|footprint.iter().any(|cell|occupied.contains(cell))) {continue;}
                for (_,at,footprint) in cells {
                    occupied.extend(footprint);
                    predicted.push((*u,at,heading));
                }
                let mut assigned=orders.clone();
                assigned.push((u.id,p,heading));
                let (outgoing,risk)=pose_damage(predicted.iter().copied(),contacts,threats);
                let score=firing_pose_score(outgoing,risk,preferences);
                let index=next.partition_point(|entry:&(_,_,_,f64,f64)|entry.3>=score);
                if index<width {
                    next.insert(index,(occupied,assigned,predicted,score,outgoing));
                    if next.len()>width {next.pop();}
                }
            }
        }
        beam=next;
    }
    beam.into_iter().map(|(_,orders,_,score,_)|(orders,score)).collect()
}

fn independent_firing_plan(
    grid:&Grid,members:&[&Unit],blocked:&HashSet<CubeCoord>,contacts:&[(u32,CubeCoord)],
    threats:&[FxHashMap<CubeCoord,f64>],preferences:Preferences,
)->Option<(Vec<(u32,CubeCoord,HexHeading)>,f64)> {
    independent_firing_candidates(grid,members,blocked,contacts,threats,preferences,1).into_iter().next()
}

// Prefer cohesion on ties. A missing firing plan is not a viable alternative.
fn prefer_independent_firing_plan(rigid:Option<f64>,independent:Option<f64>)->bool {
    match (rigid,independent) {
        (_,None)=>false,
        (None,Some(score))=>score>0.0,
        (Some(rigid),Some(independent))=>independent>rigid,
    }
}

// Evaluate both sides of one coherent exchange using canonical weapon acquisition.
// Contact order follows the supplied observation order.
fn exchange_score(own:&[&Unit],enemy:&[&Unit],preferences:Preferences)->f64 {
    let targets:Vec<_>=enemy.iter().map(|u|(u.id,u.pos)).collect();
    let friendly:Vec<_>=own.iter().map(|u|(u.id,u.pos)).collect();
    let outgoing=own.iter().map(|u|offensive_damage(u,&u.pos,u.heading,&targets)).sum();
    let incoming=enemy.iter().map(|u|offensive_damage(u,&u.pos,u.heading,&friendly)).sum();
    firing_pose_score(outgoing,incoming,preferences)
}

// Predict an observed fleet's response to current friendly positions, not
// to an order it cannot yet know. Reuse independent reservations and geometry.
fn predicted_response(grid:&Grid,enemy:&[&Unit],own:&[&Unit],
    blocked:&HashSet<CubeCoord>,preferences:Preferences,width:usize,threats:&[FxHashMap<CubeCoord,f64>])->Vec<Unit> {
    let targets:Vec<_>=own.iter().map(|u|(u.id,u.pos)).collect();
    let mut best:Vec<Unit>=enemy.iter().map(|u|(**u).clone()).collect();
    let mut score=exchange_score(enemy,own,preferences);
    for (orders,_) in independent_firing_candidates(grid,enemy,blocked,&targets,threats,preferences,width) {
        let mut predicted:Vec<Unit>=enemy.iter().map(|u|(**u).clone()).collect();
        for (id,p,heading) in orders {
            if let Some(u)=predicted.iter_mut().find(|u|u.id==id) {
                u.pos=p;
                u.heading=heading;
            }
        }
        let refs:Vec<_>=predicted.iter().collect();
        let value=exchange_score(&refs,own,preferences);
        if value>score {score=value;best=predicted;}
    }
    if let Ok(body)=super::formation_body::FormationBody::join(grid,enemy,blocked) {
        let range=enemy.iter().map(|u|u.stats.movement_range).min().unwrap_or(0);
        let candidates=firing_pose_candidates(grid,&body,enemy,blocked,range,&targets,threats,preferences,|_|true);
        for (p,h,_,_,_) in ranked_pose_beam(candidates.into_iter(),width) {
            let heading=HexHeading::ALL[h];
            let mut predicted:Vec<Unit>=enemy.iter().map(|u|(**u).clone()).collect();
            for (id,at,_) in body.member_cells(super::formation_body::BodyPose::at(p,heading)) {
                if let Some(u)=predicted.iter_mut().find(|u|u.id==id) {
                    u.pos=at;
                    u.heading=heading;
                }
            }
            let refs:Vec<_>=predicted.iter().collect();
            let value=exchange_score(&refs,own,preferences);
            if value>=score {score=value;best=predicted;}
        }
    }
    best
}

// Evaluate a second simultaneous exchange from the first predicted positions.
fn continuation_score(grid:&Grid,own:&[&Unit],enemy:&[&Unit],preferences:Preferences,width:usize,enemy_threats:&[FxHashMap<CubeCoord,f64>])->f64 {
    let blocked=HashSet::new();
    let own_threats:Vec<_>=own.iter().map(|u|threat_envelope(grid,u,&blocked)).collect();
    let response=predicted_response(grid,enemy,own,&blocked,preferences,width,&own_threats);
    let response_refs:Vec<_>=response.iter().collect();
    let next=predicted_response(grid,own,enemy,&blocked,preferences,width,enemy_threats);
    let next_refs:Vec<_>=next.iter().collect();
    exchange_score(&next_refs,&response_refs,preferences)
}

fn strength(u: &Unit) -> f64 {
    let damage: f64 = equipment::fitted_weapons(u.archetype,u.fitted_modules.iter().map(|(key,module)|(key.as_str(),module.kind)))
        .map(|mount| f64::from(mount.damage) * f64::from(mount.statistics.shots_per_turn) * mount.statistics.optimal_accuracy).sum();
    (u.hp.max(0) as f64 / u.stats.hp_max.max(1) as f64) * damage
}

impl SimState {
    pub(super) fn initialise_rival_fleets(&mut self, seed: u64) {
        // Alternate roles by encounter seed so team colours do not imply a fixed role.
        for team in self.teams.iter().filter(|t| t.view.id != 0) {
            let role = if seed.wrapping_add(u64::from(team.view.id)) % 2 == 0 {
                Role::Scavenger
            } else {
                Role::Hunter
            };
            self.rival_fleets.insert(
                team.view.id,
                FleetBrain {
                    role,
                    profile: FleetProfile::Fleet,
                    pressure: 0.0,
                    goal: None,
                    navigation: DestinationMemory::default(),
                    last_scan: None,
                    has_kill: false,
                },
            );
        }
    }

    pub(super) fn set_fleet_doctrines(
        &mut self,
        doctrines: &std::collections::BTreeMap<TeamId, (bool, f64)>,
    ) {
        for (&team, &(hunter, pressure)) in doctrines {
            self.rival_fleets.insert(
                team,
                FleetBrain {
                    role: if hunter {
                        Role::Hunter
                    } else {
                        Role::Scavenger
                    },
                    profile: FleetProfile::Fleet,
                    pressure: pressure.clamp(0.0, 1.0),
                    goal: None,
                    navigation: DestinationMemory::default(),
                    last_scan: None,
                    has_kill: false,
                },
            );
        }
    }
    pub(super) fn ensure_fleet_brain(&mut self, team:TeamId) {
        if !self.rival_fleets.contains_key(&team) {
            self.set_fleet_doctrines(&std::collections::BTreeMap::from([(team,(false,0.0))]));
        }
    }
    pub(crate) fn set_fleet_profile(&mut self, team: TeamId, profile: FleetProfile) {
        self.ensure_fleet_brain(team);
        let brain = self.rival_fleets.get_mut(&team).expect("fleet brain");
        if profile != FleetProfile::Fleet {
            brain.role = match profile {
                FleetProfile::Hunter | FleetProfile::SelectiveHunter => Role::Hunter,
                _ => Role::Scavenger,
            };
        }
        brain.profile = profile;
    }

    pub(super) fn rival_scan_ready(&self, unit: &Unit) -> bool {
        let brain = &self.rival_fleets[&unit.team_id];
        let cooldown =
            self.config.active_cooldown.max(1) * if brain.role == Role::Scavenger { 2 } else { 1 };
        if !brain
            .goal
            .is_some_and(|g| matches!(g.kind, Goal::Search | Goal::Investigate))
            || brain.last_scan.map_or(self.turn < 2, |turn| {
                self.turn.saturating_sub(turn) < cooldown
            })
        {
            return false;
        }
        self.units
            .iter()
            .filter(|u| {
                u.team_id == unit.team_id
                    && u.hp > 0
                    && u.active_scan_cd == 0
                    && u.stats.has_active_scan
            })
            .max_by_key(|u| (u.stats.scan_range, std::cmp::Reverse(u.id)))
            .is_some_and(|u| u.id == unit.id)
    }
    pub(super) fn record_rival_scan(&mut self, team: TeamId) {
        if let Some(brain) = self.rival_fleets.get_mut(&team) {
            brain.last_scan = Some(self.turn);
        }
    }

    pub(super) fn plan_rival_turn<R: Rng>(
        &mut self,
        rng: &mut R,
        team: TeamId,
    ) -> (TeamTurnIntent, HashMap<u32, IntentMeta>) {
        let mut brain = self.rival_fleets[&team].clone();
        if self.combat_only {brain.role=Role::Hunter;}
        let preferences = brain.profile.preferences(brain.role);
        let members: Vec<_> = self
            .units
            .iter()
            .filter(|u| u.team_id == team && u.hp > 0)
            .collect();
        let ids: Vec<_> = members.iter().map(|u| u.id).collect();
        let holds = TeamTurnIntent {
            unit_intents: ids
                .iter()
                .map(|&unit_id| UnitIntent::Hold { unit_id })
                .collect(),
        };
        if ids.is_empty() {
            return (holds, HashMap::new());
        }
        let slot = |u: &Unit, l: &LootNode| {
            if l.progress < l.required {
                // For a sealed container, allow opening if room or a credit
                // stack exists (contents are not yet known).
                return (u.inventory_used < u.stats.inventory_slots
                    || u.cargo.iter().any(|i| i.module.is_none()))
                .then_some(0);
            }
            Self::rival_cargo_slot(u, l)
        };
        if members.iter().any(|u|u.stats.movement_range==0) {
            // Keep local interactions and sensors available without creating
            // unreachable search, evade or extraction waypoints.
            let occupied=self.movement_blockers(&ids,BlockerKnowledge::FleetAi(team));
            let body=self.body_for_members(&members,&occupied).ok();
            let anchor=fleet_reference(&members,body.as_ref());
            let charge=self.environment.is_some()&&self.group_zone(&ids).is_some();
            let loot_order=if charge {None} else {
                self.loot.iter()
                    .filter(|l|!l.claimed&&self.is_directly_visible(team,l.pos)
                        &&members.iter().any(|u|cube_distance(&u.pos,&l.pos)<=1))
                    .filter_map(|l|members.iter().find_map(|u|slot(u,l).map(|cell|(l,u.id,cell))))
                    .min_by_key(|(l,_,_)|(l.container_id,l.id))
                    .map(|(l,unit_id,cell)|formation::LootOrder{unit_id,loot_id:l.id,
                        cargo_cell:(l.progress>=l.required).then_some(cell)})
            };
            let (kind,intent_kind,reason)=if charge {
                (Goal::Extract,DecisionIntent::Retreat,"fleet charging extraction")
            } else if loot_order.is_some() {
                (Goal::Salvage,DecisionIntent::SeekLoot,"fleet salvaging")
            } else {
                (Goal::Search,DecisionIntent::Wander,"fleet immobile")
            };
            brain.goal=Some(Objective{kind,target:anchor,since:self.turn});
            brain.navigation=DestinationMemory::default();
            let meta=ids.iter().map(|&id|(id,IntentMeta{intent_kind,reason:reason.into(),target:None})).collect();
            self.rival_fleets.insert(team,brain);
            if let Some(order)=loot_order {self.loot_orders.push(order);}
            let old_groups=self.extraction_groups.clone();
            self.pending_extraction.get_or_insert_with(||(old_groups,Vec::new())).1
                .push(formation::ExtractionOrder{unit_ids:ids,start:charge});
            return (holds,meta);
        }
        let positions: Vec<_> = members.iter().map(|u| u.pos).collect();
        let visible = |p| self.is_directly_visible(team, p);
        let contacts: Vec<_> = self.detected_hostiles(team).collect();
        let occupied = self.movement_blockers(&ids, BlockerKnowledge::FleetAi(team));
        let body=self.body_for_members(&members,&occupied).ok();
        let anchor=fleet_reference(&members,body.as_ref());
        let fits = |p| body.as_ref().is_some_and(|b|b.fits_any(&self.grid,p,&occupied));
        let range = members
            .iter()
            .map(|u| u.stats.movement_range)
            .min()
            .unwrap_or(1);
        let separation = |p: CubeCoord| {
            contacts
                .iter()
                .flat_map(|e| {
                    positions
                        .iter()
                        .map(move |&v| cube_distance(&translated(v, anchor, p), &e.pos))
                })
                .min()
                .unwrap_or(u32::MAX)
        };
        let mass_score = |b: &CellBelief| b.mass.as_ref().map_or(0.0, |m| m.magnitude * m.observation.confidence);
        let energy_score = |b: &CellBelief| b.energy.as_ref().map_or(0.0, |e| e.intensity * e.observation.confidence);
        let typed_sensors = self.environment.is_some();
        let hostile_signals: Vec<_> = self
            .grid
            .cells
            .iter()
            .zip(&self.knowledge[team as usize].beliefs)
            .filter(|(c, b)| !visible(c.coord) && if typed_sensors { energy_score(b) >= 0.5 || mass_score(b) >= 18.0 } else { b.enemy >= 0.65 })
            .map(|(c, _)| c.coord)
            .collect();
        let safe = |p: CubeCoord| {
            separation(p) > 3
                && (brain.role != Role::Scavenger
                    || hostile_signals.iter().all(|s| {
                        positions
                            .iter()
                            .all(|&v| cube_distance(&translated(v, anchor, p), s) > 2)
                    }))
        };
        let current_danger = contacts.iter().any(|e| {
            if e.attack_range()==0 {return false;}
            positions.iter().any(|p| {
                within_travel_range(p, &e.pos, e.attack_range() + e.stats.movement_range)
            })
        });
        let own_power: f64 = members.iter().map(|u| strength(u)).sum();
        let enemy_power: f64 = contacts.iter().map(|u| strength(u)).sum();
        let health = members.iter().map(|u| u.hp).sum::<i32>() as f64
            / members.iter().map(|u| u.stats.hp_max).sum::<i32>().max(1) as f64;
        let used: u32 = members.iter().map(|u| u.inventory_used).sum();
        let capacity: u32 = members.iter().map(|u| u.stats.inventory_slots).sum();
        let recovered: u32 = members
            .iter()
            .flat_map(|u| u.cargo.iter())
            .map(|c| if c.module.is_some() { 40 } else { c.value })
            .sum();
        // Cargo is valuable only after extraction. Hunters do not fight equally
        // matched fleets; even an advantage is not sufficient when loaded.
        let loaded = used > 0
            && (used * 100 >= capacity * preferences.cargo_percent
                || recovered >= preferences.cargo_value
                || preferences.loaded_after.is_some_and(|turn| self.turn >= turn));
        let persistent_hunter = brain.role == Role::Hunter && brain.profile == FleetProfile::Fleet;
        let objective_complete = if persistent_hunter {
            brain.has_kill || (used > 0 && used >= capacity) || self.turn >= 60
        } else {
            loaded || self.turn >= preferences.search_turns
        };
        let extracting = !self.combat_only && (brain.goal.is_some_and(|g| g.kind == Goal::Extract)
            || objective_complete
            || health < preferences.extract_health);
        // A cash-strapped captain takes greater risks, but never attacks a
        // visibly superior force purely because of economic pressure.
        let can_hunt = (self.combat_only && !contacts.is_empty() && own_power > 0.0) || ((brain.role == Role::Hunter || brain.pressure >= 0.75)
            && !extracting
            && health >= 0.8 - brain.pressure * 0.1
            && !contacts.is_empty()
            && own_power > 0.0
            && own_power >= enemy_power * (preferences.hunt_ratio - brain.pressure * 0.40));
        // Once committed to extraction, make progress towards a viable exit.
        // Repeatedly fleeing merely potential weapon range can otherwise cancel
        // every charging attempt, even when neither fleet is firing.
        let avoid = current_danger && !can_hunt && !extracting;

        if body.is_none() && !can_hunt {
            // Recover cohesion through ordinary singleton movement orders.
            // Keep the reference ship stationary and retain the shared objective.
            let reference=members.iter().min_by_key(|u|u.id).unwrap();
            let mut orders=Vec::new();
            for &u in &members {
                if u.id==reference.id {continue;}
                let blocked=self.movement_blockers(&[u.id],BlockerKnowledge::FleetAi(team));
                let Ok(single)=self.body_for_members(&[u],&blocked) else {continue;};
                let origin=single.pose().anchor();
                let destination=navigation::approach(&self.grid,&[u],Some(&single),&blocked,
                    reference.pos,1,|p|self.grid.orderable(&p)&&single.fits_any(&self.grid,p,&blocked))
                    .map(|(_,p)|p);
                if let Some(p)=destination.filter(|&p|p!=origin) {
                    orders.push(FormationMove{arrival_heading:None,unit_ids:vec![u.id],
                        to_cell_id:pack_id(p.x,p.z)});
                }
            }
            let meta=ids.iter().map(|&id|(id,IntentMeta{
                intent_kind:DecisionIntent::Wander,reason:"fleet regrouping".into(),target:Some(anchor)
            })).collect();
            self.formation_moves.extend(orders);
            return (holds,meta);
        }


        // Only moving objectives can stall. Holding to unlock or charge is intentional.
        if brain.navigation.observe(anchor,brain.goal.map(|g|g.target),self.turn,!avoid) {
            if let Some(g)=brain.goal.take() {
                if g.kind==Goal::Extract {brain.goal=Some(g);}
            }
        }
        let not_rejected=|p:CubeCoord|brain.navigation.not_rejected(p,self.turn);
        let valid = |p: CubeCoord| self.grid.orderable(&p) && fits(p) && not_rejected(p);
        let goal_at = |kind, target| Objective {
            kind,
            target,
            since: self.turn,
        };
        let prev = brain.goal;
        let mut loot_order = None;
        let mut charge = false;
        let mut arrival_heading = None;
        let mut independent_orders=None;

        // Nearest usable anchor for a visible container, known zone or signal.
        let approach = |target:CubeCoord,reach:u32,require_safe:bool| {
            navigation::approach(&self.grid,&members,body.as_ref(),&occupied,target,reach,
                |p|valid(p)&&(!require_safe||safe(p))).map(|(_,p)|p)
        };
        let own_zone = members.iter().find_map(|u| self.unit_zone_at(u,u.pos));
        let goal = if avoid {
            // Evaluate actual reachable poses against the same directional
            // threat envelopes used for offensive manoeuvres.
            let no_blockers=HashSet::new();
            let threats:Vec<_>=contacts.iter().map(|enemy|threat_envelope(&self.grid,enemy,&no_blockers)).collect();
            let b=body.as_ref().expect("cohesive evading fleet");
            let best=b.reachable_poses(&self.grid,&occupied,movement_steps(range) as u32)
                .into_iter().filter_map(|((p,h),cost)|{
                    if cost>0 && (p==anchor || !self.grid.orderable(&p) || !not_rejected(p)) {return None;}
                    let cells=b.member_cells(super::formation_body::BodyPose::at(p,HexHeading::ALL[h]));
                    let risk:f64=threats.iter().map(|threat|cells.iter()
                        .map(|(_,at,_)|threat.get(at).copied().unwrap_or(0.0))
                        .fold(0.0_f64,f64::max)).sum();
                    Some((p,h,cost,risk))
                }).min_by(|(a,ha,ca,ra),(b,hb,cb,rb)|ra.total_cmp(rb)
                    .then_with(||separation(*b).cmp(&separation(*a)))
                    .then_with(||(ca,a.x,a.z,ha).cmp(&(cb,b.x,b.z,hb))));
            let defensive=if best.as_ref().is_some_and(|p|p.3>0.0) && own_power>0.0 {
                let targets:Vec<_>=contacts.iter().map(|u|(u.id,u.pos)).collect();
                best_firing_pose(&self.grid,b,&members,&occupied,range,&targets,&threats,preferences,not_rejected)
            } else {None};
            if let Some((p,h,cost,_))=defensive {
                if cost>0 {arrival_heading=Some(HexHeading::ALL[h]);}
                goal_at(Goal::Engage,p)
            } else if let Some((p,h,cost,_))=best {
                if cost>0 {arrival_heading=Some(HexHeading::ALL[h]);}
                goal_at(Goal::Evade,p)
            } else {
                goal_at(Goal::Evade,anchor)
            }
        } else if extracting {
            let zone = self
                .extraction_zones
                .iter()
                .find(|z| Some(z.id) == own_zone);
            if self.environment.is_none() {
                let target=self.exits.iter().copied().filter(|&p|fits(p)).min_by_key(|p|(cube_distance(p,&anchor),p.x,p.z)).unwrap_or(anchor);
                goal_at(Goal::Extract,target)
            } else if zone.is_some()
                && members
                    .iter()
                    .filter_map(|u| self.unit_zone_at(u,u.pos))
                    .all(|z| Some(z) == own_zone)
            {
                charge = true;
                goal_at(Goal::Extract, anchor)
            } else {
                let reachable=if let Some(b)=&body {
                    self.rigid_extraction_targets(b,&members,&occupied,&valid,&safe)
                } else {Vec::new()};
                let target=reachable.into_iter().next().unwrap_or(anchor);
                goal_at(Goal::Extract, target)
            }
        } else if can_hunt {
            // Prefer an isolated, weaker contact, and stop at weapons range.
            let enemy = contacts
                .iter()
                .min_by_key(|u| {
                    (
                        contacts
                            .iter()
                            .filter(|e| {
                                e.team_id == u.team_id && cube_distance(&u.pos, &e.pos) <= 3
                            })
                            .count(),
                        u.hp,
                        cube_distance(&u.pos, &anchor),
                        u.id,
                    )
                })
                .unwrap();
            // Use only directly observed enemies. Ignore ship occupancy in their
            // hypothetical manoeuvres: simultaneous movement may vacate those cells.
            let no_blockers=HashSet::new();
            let threats:Vec<_>=contacts.iter().map(|enemy|threat_envelope(&self.grid,enemy,&no_blockers)).collect();
            // Score every canonical pose reachable within this turn, including holding.
            let targets:Vec<_>=contacts.iter().map(|u|(u.id,u.pos)).collect();
            const WIDTH:usize=3;
            let member_threats:Vec<_>=members.iter().map(|u|threat_envelope(&self.grid,u,&no_blockers)).collect();
            let response=predicted_response(&self.grid,&contacts,&members,&no_blockers,preferences,WIDTH,&member_threats);
            let response_threats:Vec<_>=response.iter().map(|u|threat_envelope(&self.grid,u,&no_blockers)).collect();
            let response_refs:Vec<_>=response.iter().collect();
            let evaluate=|predicted:&[Unit]| {
                let refs:Vec<_>=predicted.iter().collect();
                exchange_score(&refs,&response_refs,preferences)
                    +continuation_score(&self.grid,&refs,&response_refs,preferences,WIDTH,&response_threats)
            };
            let best=body.as_ref().and_then(|b| {
                let candidates=firing_pose_candidates(&self.grid,b,&members,&occupied,range,&targets,&threats,preferences,not_rejected);
                ranked_pose_beam(candidates.into_iter(),WIDTH).into_iter().map(|(p,h,cost,_,_)| {
                    let mut predicted:Vec<Unit>=members.iter().map(|u|(**u).clone()).collect();
                    for (id,at,_) in b.member_cells(super::formation_body::BodyPose::at(p,HexHeading::ALL[h])) {
                        if let Some(u)=predicted.iter_mut().find(|u|u.id==id) {u.pos=at;u.heading=HexHeading::ALL[h];}
                    }
                    (p,h,cost,evaluate(&predicted))
                }).max_by(|a,b|a.3.total_cmp(&b.3).then_with(||(b.2,b.0.x,b.0.z,b.1).cmp(&(a.2,a.0.x,a.0.z,a.1))))
            });
            let independent=if members.len()>1 || body.is_none() {
                independent_firing_candidates(&self.grid,&members,&occupied,&targets,&threats,preferences,WIDTH)
                    .into_iter().map(|(orders,_)| {
                        let mut predicted:Vec<Unit>=members.iter().map(|u|(**u).clone()).collect();
                        for &(id,p,heading) in &orders {
                            if let Some(u)=predicted.iter_mut().find(|u|u.id==id) {u.pos=p;u.heading=heading;}
                        }
                        let score=evaluate(&predicted);
                        (orders,score)
                    }).max_by(|a,b|a.1.total_cmp(&b.1))
            } else {None};
            if prefer_independent_firing_plan(best.as_ref().map(|p|p.3),independent.as_ref().map(|p|p.1)) || (body.is_none() && independent.is_some()) {
                independent_orders=independent.map(|(orders,_)|orders.into_iter()
                    .filter_map(|(id,p,heading)|{
                        let u=members.iter().find(|u|u.id==id)?;
                        let single=self.body_for_members(&[*u],&occupied).ok()?;
                        (p!=single.pose().anchor()).then_some(FormationMove{
                            arrival_heading:Some(heading),unit_ids:vec![id],to_cell_id:pack_id(p.x,p.z)
                        })
                    }).collect::<Vec<_>>());
            }
            // A dispersed fleet outside firing range still needs to close on
            // its observed contact using each ship's own navigation geometry.
            if body.is_none() && independent_orders.is_none() {
                let mut orders=Vec::new();
                for &u in &members {
                    if u.attack_range()==0 {continue;}
                    let blocked=self.movement_blockers(&[u.id],BlockerKnowledge::FleetAi(team));
                    let Ok(single)=self.body_for_members(&[u],&blocked) else {continue;};
                    let origin=single.pose().anchor();
                    // Choose a reachable pose that actually closes distance,
                    // including when already inside nominal range but facing away.
                    let distance=cube_distance(&u.pos,&enemy.pos);
                    let best=single.reachable_poses(&self.grid,&blocked,movement_steps(u.stats.movement_range) as u32)
                        .into_iter().filter_map(|((p,h),cost)|{
                            if cost==0 || p==origin || !self.grid.orderable(&p) {return None;}
                            let heading=HexHeading::ALL[h];
                            let cells=single.member_cells(super::formation_body::BodyPose::at(p,heading));
                            let at=cells.first()?.1;
                            let d=cube_distance(&at,&enemy.pos);
                            (d<distance).then_some((d,cost,p.x,p.z,h,p))
                        }).min_by_key(|&(d,cost,x,z,h,_)|(d,cost,x,z,h));
                    if let Some((_,_,_,_,h,p))=best {
                        orders.push(FormationMove{arrival_heading:Some(HexHeading::ALL[h]),
                            unit_ids:vec![u.id],to_cell_id:pack_id(p.x,p.z)});
                    }
                }
                independent_orders=Some(orders);
            }
            let target=if independent_orders.is_some() {anchor} else if let Some((p,h,cost,_))=best {
                if cost>0 {arrival_heading=Some(HexHeading::ALL[h]);}
                p
            } else if body.is_none() {anchor} else {approach(enemy.pos,2,false).unwrap_or(anchor)};
            goal_at(Goal::Engage, target)
        } else {
            // No hidden inventory contents influence navigation. Only opened
            // containers expose item size/stackability to the rival.
            let visible_loot: Vec<_> = self
                .loot
                .iter()
                .filter(|l| !self.combat_only && !l.claimed && visible(l.pos) && not_rejected(l.pos))
                .collect();
            let candidates: Vec<_> = visible_loot
                .into_iter()
                .filter(|l| members.iter().any(|u| slot(u, l).is_some()))
                .collect();
            let targets:Vec<_>=candidates.iter().map(|l|l.pos).collect();
            let approaches=navigation::approaches(&self.grid,&members,body.as_ref(),&occupied,
                &targets,1,|p|valid(p)&&safe(p));
            let chosen = candidates
                .into_iter()
                .zip(approaches)
                .filter_map(|(l, result)| result.map(|(_,p)| (l, p)))
                .min_by_key(|(l, p)| (cube_distance(p, &anchor), l.container_id, l.id));
            if let Some((l, destination)) = chosen {
                if let Some((u, cell)) = members
                    .iter()
                    .filter(|_|members.iter().any(|m|cube_distance(&m.pos,&l.pos)<=1))
                    .find_map(|u| slot(u, l).map(|c| (*u, c)))
                {
                    loot_order = Some(formation::LootOrder {
                        unit_id: u.id,
                        loot_id: l.id,
                        cargo_cell: (l.progress >= l.required).then_some(cell),
                    });
                    goal_at(Goal::Salvage, anchor)
                } else {
                    goal_at(Goal::Salvage, destination)
                }
            } else {
                let signals = &self.knowledge[team as usize].beliefs;
                // Campaign contacts are unclassified: hunters favour energy and
                // larger masses, scavengers favour quiet, smaller masses.
                let interest = |b: &CellBelief| {
                    if !typed_sensors {
                        return b.loot.max(if brain.role == Role::Hunter { b.enemy * 0.65 } else { 0.0 });
                    }
                    let mass = mass_score(b);
                    let energy = energy_score(b);
                    if brain.role == Role::Hunter {
                        energy * 2.0 + (mass / 18.0).ln_1p()
                    } else if mass < 18.0 && energy < 0.5 {
                        mass / (1.0 + energy * 4.0)
                    } else { 0.0 }
                };
                let signal = self
                    .grid
                    .cells
                    .iter()
                    .zip(signals)
                    .filter(|(c, b)| {
                        !visible(c.coord)
                            && not_rejected(c.coord)
                            && safe(c.coord)
                            && (if typed_sensors { interest(b) >= 0.1 } else { b.loot >= preferences.loot_signal || (brain.role == Role::Hunter && b.enemy >= 0.8) })
                    })
                    .max_by(|(a, ab), (b, bb)| {
                        let score = |c: &GridCell, v: &CellBelief| {
                            interest(v) / (1.0 + cube_distance(&anchor, &c.coord) as f64 * 0.12)
                        };
                        score(a, ab)
                            .total_cmp(&score(b, bb))
                            .then_with(|| b.id.cmp(&a.id))
                    })
                    .map(|(c, _)| c.coord);
                if let Some(g) = prev.filter(|g| {
                    matches!(g.kind, Goal::Search | Goal::Investigate)
                        && g.target != anchor
                        && self.turn - g.since < 12
                        && valid(g.target)
                        && safe(g.target)
                        && (g.kind == Goal::Investigate || signal.is_none())
                }) {
                    g
                } else if let Some(p) = signal
                    .and_then(|p| approach(p, 2, true))
                    .filter(|&p| p != anchor)
                {
                    goal_at(Goal::Investigate, p)
                } else {
                    // Long-lived search waypoint; no destination chosen from
                    // the actual (unobserved) contents of the map.
                    let options: Vec<_> = self
                        .grid
                        .cells
                        .iter()
                        .map(|c| c.coord)
                        .filter(|&p| {
                            valid(p) && safe(p) && !visible(p) && cube_distance(&p, &anchor) <= preferences.search_radius
                        })
                        .collect();
                    let target = if options.is_empty() {
                        anchor
                    } else {
                        options[rng.gen_range(0..options.len())]
                    };
                    goal_at(Goal::Search, target)
                }
            }
        };

        let reason = match (brain.role, goal.kind) {
            (_, Goal::Extract) if charge => "fleet charging extraction",
            (_, Goal::Extract) => "fleet extracting",
            (_, Goal::Evade) => "fleet avoiding contact",
            (_, Goal::Salvage) => "fleet salvaging",
            (_, Goal::Investigate) => "fleet investigating sensor signal",
            (_, Goal::Engage) if avoid => "fleet fighting when escape is unsafe",
            (_, Goal::Engage) => "hunter exploiting favourable contact",
            (Role::Hunter, Goal::Search) => "hunter searching sector",
            (Role::Scavenger, Goal::Search) => "scavenger surveying sector",
        };
        let intent_kind = match goal.kind {
            Goal::Extract | Goal::Evade => DecisionIntent::Retreat,
            Goal::Salvage => DecisionIntent::SeekLoot,
            Goal::Engage | Goal::Investigate => DecisionIntent::Advance,
            Goal::Search => DecisionIntent::Wander,
        };
        let meta = ids
            .iter()
            .map(|&id| {
                (
                    id,
                    IntentMeta {
                        intent_kind,
                        reason: reason.into(),
                        target: Some(goal.target),
                    },
                )
            })
            .collect();
        brain.goal = Some(goal);
        let target = goal.target;
        let extraction_order = formation::ExtractionOrder {
            unit_ids: ids.clone(),
            start: charge,
        };
        self.rival_fleets.insert(team, brain);
        if let Some(order) = loot_order {
            self.loot_orders.push(order);
        }
        if let Some(orders)=independent_orders {
            self.formation_moves.extend(orders);
        } else if !charge && target != anchor {
            self.formation_moves.push(FormationMove{arrival_heading,unit_ids: ids.clone(),
                to_cell_id: pack_id(target.x, target.z),
            });
        }
        // Orders merge with player extraction commands, never replacing them.
        let old_groups = self.extraction_groups.clone();
        self.pending_extraction
            .get_or_insert_with(|| (old_groups, Vec::new()))
            .1
            .push(extraction_order);
        (holds, meta)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;
    fn c(x: i32, z: i32) -> CubeCoord {
        CubeCoord::new(x, -x - z, z)
    }
    fn fixture(role: Role) -> (SimState, ChaCha8Rng) {
        let mut rng = ChaCha8Rng::seed_from_u64(87);
        let mut sim = SimState::new(
            &mut rng,
            SimConfig {
                grid_radius: 14,
                visible_radius: 4,
                team_count: 2,
                min_units_per_team: 1,
                max_units_per_team: 1,
                max_loot: 0,
                ..SimConfig::default()
            },
        );
        sim.units.clear();
        sim.loot.clear();
        sim.next_unit_id = 1;
        sim.environment = Some(DeploymentEnvironment::for_encounter(42, 42));
        sim.extraction_zones = vec![ExtractionZone {
            id: 1,
            cells: [c(8, 0), c(8, 1), c(9, 0)]
                .iter()
                .map(CellRef::from_coord)
                .collect(),
        }];
        sim.spawn_unit(
            0,
            AiArchetype::Scout,
            c(-10, 0),
            unit_stats_for(AiArchetype::Scout, 4),
        );
        sim.spawn_unit(
            1,
            AiArchetype::Scout,
            c(0, 0),
            unit_stats_for(AiArchetype::Scout, 4),
        );
        sim.spawn_unit(
            1,
            AiArchetype::Scout,
            c(0, 1),
            unit_stats_for(AiArchetype::Scout, 4),
        );
        for unit in &mut sim.units {
            unit.fitted_modules = equipment::hardpoints(unit.archetype).iter()
                .filter_map(|point|point.stock_kind().map(|kind|(point.key.to_string(),
                    ModuleCargo{kind,integrity:100,owned_id:None}))).collect();
        }
        for knowledge in &mut sim.knowledge {
            for b in &mut knowledge.beliefs {
                *b = CellBelief {
                    enemy: BASE_ENEMY_PRIOR,
                    loot: BASE_LOOT_PRIOR,
                    mass: None,
                    energy: None,
                };
            }
        }
        sim.initialise_rival_fleets(42);
        sim.rival_fleets.get_mut(&1).unwrap().role = role;
        (sim, rng)
    }
    fn step(sim: &mut SimState, rng: &mut ChaCha8Rng) -> TurnLog {
        let rev = sim.revision();
        let reply = sim.submit_formed(
            rng,
            CommandEnvelope {
                command_id: rev + 1,
                expected_revision: rev,
                command: SimCommand::SubmitTeamIntent {
                    team_id: 0,
                    intent: TeamTurnIntent {
                        unit_intents: vec![UnitIntent::Hold { unit_id: 1 }],
                    },
                },
            },
            vec![],
            vec![vec![1]],
            vec![],
            vec![],
        );
        match reply {
            CommandReply::Accepted(r) => r.resolved_turn.unwrap(),
            _ => panic!("turn rejected"),
        }
    }

    fn armed_threat_scout(sim:&SimState)->Unit {
        let mut u=sim.units[1].clone();
        u.pos=c(0,0);
        u.heading=HexHeading::East;
        u.stats.movement_range=0;
        u.fitted_modules=equipment::hardpoints(AiArchetype::Scout).iter()
            .filter_map(|point|point.stock_kind().map(|kind|(point.key.to_string(),
                ModuleCargo{kind,integrity:100,owned_id:None}))).collect();
        u
    }

    #[test]
    fn pose_beam_is_bounded_and_deterministic() {
        let candidates=vec![(c(1,0),0,2,4.0,4.0),(c(0,0),0,0,4.0,4.0),
            (c(-1,0),0,1,5.0,0.0),(c(2,0),0,1,1.0,1.0)];
        let beam=ranked_pose_beam(candidates.iter().copied(),2);
        assert_eq!(beam,vec![candidates[2],candidates[1]]);
        assert_eq!(ranked_pose_beam(candidates.iter().rev().copied(),2),beam);
        assert!(ranked_pose_beam(candidates.into_iter(),0).is_empty());
    }

    #[test]
    fn fleet_strength_uses_fitted_weapons() {
        let (sim,_)=fixture(Role::Hunter);
        let mut u=armed_threat_scout(&sim);
        let expected=2.0*4.0*0.8;
        assert!((strength(&u)-expected).abs()<1e-9);
        u.fitted_modules.clear();
        assert_eq!(strength(&u),0.0);
    }

    #[test]
    fn armed_hunter_without_contacts_does_not_engage() {
        let (mut sim,mut rng)=fixture(Role::Hunter);
        sim.plan_rival_turn(&mut rng,1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind,Goal::Search);
    }

    #[test]
    fn hunters_require_offensive_power_but_targets_do_not() {
        for (armed_hunter, armed_target) in [(true,false),(false,true),(false,false)] {
            let (mut sim,mut rng)=fixture(Role::Hunter);
            sim.units[0].pos=c(3,0);
            if !armed_target {
                sim.units[0].fitted_modules.clear();
                sim.units[0].stats.movement_range=0;
            }
            if !armed_hunter {
                for unit in sim.units.iter_mut().filter(|u|u.team_id==1) {
                    unit.fitted_modules.clear();
                    
                }
            }
            sim.plan_rival_turn(&mut rng,1);
            assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind==Goal::Engage,armed_hunter);
        }
    }

    #[test]
    fn enemy_response_candidates_preserve_current_pose_and_reachability() {
        let (sim,_)=fixture(Role::Hunter);
        let mut u=armed_threat_scout(&sim);
        let blocked=HashSet::new();
        let stationary=reachable_enemy_poses(&sim.grid,&u,&blocked);
        assert!(stationary.iter().all(|pose|*pose==(u.pos,u.heading)));
        u.stats.movement_range=2;
        let mobile=reachable_enemy_poses(&sim.grid,&u,&blocked);
        assert_eq!(mobile[0],(u.pos,u.heading));
        assert!(mobile.iter().any(|(p,_)|*p!=u.pos));
    }

    #[test]
    fn stationary_threat_respects_weapon_arcs_and_range() {
        let (sim,_)=fixture(Role::Hunter);
        let mut u=armed_threat_scout(&sim);
        let blocked=HashSet::new();
        let threat=threat_envelope(&sim.grid,&u,&blocked);
        assert!((threat[&c(1,0)]-6.4).abs()<1e-9);
        assert!(!threat.contains_key(&c(-1,0)));
        assert!(!threat.contains_key(&c(7,0)));
        u.heading=HexHeading::West;
        let reversed=threat_envelope(&sim.grid,&u,&blocked);
        assert!(!reversed.contains_key(&c(1,0)));
        assert!((reversed[&c(-1,0)]-6.4).abs()<1e-9);
    }

    #[test]
    fn mobile_threat_extends_stationary_coverage_and_unarmed_has_none() {
        let (sim,_)=fixture(Role::Hunter);
        let mut u=armed_threat_scout(&sim);
        let blocked=HashSet::new();
        let stationary=threat_envelope(&sim.grid,&u,&blocked);
        u.stats.movement_range=2;
        let mobile=threat_envelope(&sim.grid,&u,&blocked);
        assert!(stationary.iter().all(|(p,d)|mobile.get(p).is_some_and(|v|v>=d)));
        assert!(mobile.contains_key(&c(7,0)));
        assert!(mobile.len()>stationary.len());
        u.fitted_modules.clear();
        assert!(threat_envelope(&sim.grid,&u,&blocked).is_empty());
        assert!(threat_envelope(&sim.grid,&u,&blocked).is_empty());
    }

    #[test]
    fn mobile_threat_preserves_directional_advantage() {
        let (sim,_)=fixture(Role::Hunter);
        let mut u=armed_threat_scout(&sim);
        u.stats.movement_range=2;
        let threat=threat_envelope(&sim.grid,&u,&HashSet::new());
        assert!((threat[&c(1,0)]-6.4).abs()<1e-9);
        let rear=threat.get(&c(-1,0)).copied().unwrap_or(0.0);
        assert!(rear<=3.2+1e-9);
        assert!(rear<threat[&c(1,0)]);
    }

    #[test]
    fn individual_firing_pose_can_hold_or_reorient_by_moving() {
        let (sim,_)=fixture(Role::Hunter);
        let mut u=armed_threat_scout(&sim);
        u.stats.movement_range=2;
        let blocked=HashSet::new();
        let p=FleetProfile::Fleet.preferences(Role::Hunter);
        let body=FormationBody::join(&sim.grid,&[&u],&blocked).unwrap();
        let hold=best_firing_pose(&sim.grid,&body,&[&u],&blocked,2,&[(99,c(1,0))],&[],p,|_|true).unwrap();
        assert_eq!(hold.2,0);
        let manoeuvre=best_firing_pose(&sim.grid,&body,&[&u],&blocked,2,&[(99,c(-2,0))],&[],p,|_|true).unwrap();
        assert!(manoeuvre.2>0);
        assert!(manoeuvre.3>0.0);
    }

    #[test]
    fn stationary_response_preserves_observed_pose() {
        let (sim,_)=fixture(Role::Hunter);
        let a=armed_threat_scout(&sim);
        let mut b=a.clone();
        b.id+=1;
        b.pos=c(2,0);
        let p=FleetProfile::Fleet.preferences(Role::Hunter);
        let threats=vec![threat_envelope(&sim.grid,&a,&HashSet::new())];
        let result=predicted_response(&sim.grid,&[&b],&[&a],&HashSet::new(),p,3,&threats);
        assert_eq!(result.len(),1);
        assert_eq!((result[0].pos,result[0].heading),(b.pos,b.heading));
    }

    #[test]
    fn coherent_exchange_respects_both_sides_weapon_arcs() {
        let (sim,_)=fixture(Role::Hunter);
        let a=armed_threat_scout(&sim);
        let mut b=a.clone();
        b.id+=1;
        b.pos=c(2,0);
        let p=FleetProfile::Fleet.preferences(Role::Hunter);
        let exposed=exchange_score(&[&a],&[&b],p);
        b.heading=HexHeading::West;
        let contested=exchange_score(&[&a],&[&b],p);
        assert!(exposed>contested);
        assert!((exposed-6.4).abs()<1e-9);
        assert!((contested-3.2).abs()<1e-9);
    }

    #[test]
    fn expected_damage_skips_ineligible_contacts() {
        let (sim,_)=fixture(Role::Hunter);
        let u=armed_threat_scout(&sim);
        let front=c(1,0);
        let rear=c(-1,0);
        let expected=offensive_damage(&u,&u.pos,u.heading,&[(99,front)]);
        assert!(expected>0.0);
        assert_eq!(offensive_damage(&u,&u.pos,u.heading,&[(98,rear),(99,front)]),expected);
        assert_eq!(offensive_damage(&u,&u.pos,u.heading,&[(98,rear)]),0.0);
    }

    #[test]
    fn independent_candidates_are_bounded_and_deterministic() {
        let (sim,_)=fixture(Role::Hunter);
        let mut a=armed_threat_scout(&sim);
        a.stats.movement_range=2;
        let mut b=a.clone();
        b.id+=1;
        b.pos=c(0,1);
        let p=FleetProfile::Fleet.preferences(Role::Hunter);
        let targets=[(99,c(2,0))];
        let blocked=HashSet::new();
        let plans=independent_firing_candidates(&sim.grid,&[&a,&b],&blocked,&targets,&[],p,3);
        assert!(plans.len()>1 && plans.len()<=3);
        assert!(plans.iter().all(|(orders,_)|orders.len()==2));
        assert_eq!(plans,independent_firing_candidates(&sim.grid,&[&b,&a],&blocked,&targets,&[],p,3));
        assert!(independent_firing_candidates(&sim.grid,&[&a,&b],&blocked,&targets,&[],p,0).is_empty());
    }

    #[test]
    fn independent_candidates_retain_non_firing_poses() {
        let (sim,_)=fixture(Role::Hunter);
        let mut a=armed_threat_scout(&sim);
        a.fitted_modules.clear();
        let p=FleetProfile::Fleet.preferences(Role::Hunter);
        let plans=independent_firing_candidates(&sim.grid,&[&a],&HashSet::new(),
            &[(99,c(2,0))],&[],p,3);
        assert!(!plans.is_empty());
        assert!(plans.iter().all(|(_,score)|*score==0.0));
    }

    #[test]
    fn independent_plan_scores_shared_threat_once() {
        let (sim,_)=fixture(Role::Hunter);
        let a=armed_threat_scout(&sim);
        let mut b=a.clone();
        b.id+=1;
        b.pos=c(0,1);
        let threat:FxHashMap<_,_>=[(a.pos,2.0),(b.pos,2.0)].into_iter().collect();
        let p=FleetProfile::Fleet.preferences(Role::Hunter);
        let target=c(1,0);
        let (orders,score)=independent_firing_plan(&sim.grid,&[&a,&b],&HashSet::new(),
            &[(99,target)],&[threat],p).unwrap();
        assert_eq!(orders.len(),2);
        let outgoing=offensive_damage(&a,&a.pos,a.heading,&[(99,target)])
            +offensive_damage(&b,&b.pos,b.heading,&[(99,target)]);
        assert!((score-firing_pose_score(outgoing,2.0,p)).abs()<1e-9);
    }

    #[test]
    fn hunter_manoeuvres_and_retains_membership() {
        let (mut sim,mut rng)=fixture(Role::Hunter);
        let mut a=armed_threat_scout(&sim);
        a.pos=c(-2,0);
        a.heading=HexHeading::West;
        a.stats.movement_range=2;
        let mut b=a.clone();
        b.id=sim.units[2].id;
        b.pos=c(2,0);
        sim.units[1]=a;
        sim.units[2]=b;
        sim.units[0].pos=c(0,0);
        sim.units[0].fitted_modules.clear();
        sim.plan_rival_turn(&mut rng,1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind,Goal::Engage);
        assert!(!sim.formation_moves.is_empty(),"hunter should manoeuvre");
        assert!(!prefer_independent_firing_plan(Some(19.2),Some(19.2)));
        assert!(prefer_independent_firing_plan(Some(19.2),Some(20.0)));
        let mut events=Vec::new();
        sim.move_formations(&mut events);
        assert!(events.iter().any(|e|matches!(e,SimEvent::UnitMoved{unit_id:2|3,..})));
        assert_eq!(sim.units.iter().filter(|u|u.team_id==1&&u.hp>0).count(),2);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind,Goal::Engage);
    }

    #[test]
    fn dispersed_fleet_reference_is_independent_of_member_order() {
        let (sim,_)=fixture(Role::Hunter);
        let a=&sim.units[1];
        let b=&sim.units[2];
        assert_eq!(fleet_reference(&[a,b],None),a.pos);
        assert_eq!(fleet_reference(&[b,a],None),a.pos);
        let body=FormationBody::join(&sim.grid,&[a,b],&HashSet::new()).unwrap();
        assert_eq!(fleet_reference(&[a,b],Some(&body)),body.pose().anchor());
    }

    #[test]
    fn dispersal_requires_a_better_firing_plan() {
        assert!(!prefer_independent_firing_plan(Some(3.0),Some(3.0)));
        assert!(!prefer_independent_firing_plan(Some(3.0),Some(2.0)));
        assert!(prefer_independent_firing_plan(Some(3.0),Some(4.0)));
        assert!(!prefer_independent_firing_plan(Some(3.0),None));
        assert!(!prefer_independent_firing_plan(None,None));
        assert!(prefer_independent_firing_plan(None,Some(1.0)));
        assert!(!prefer_independent_firing_plan(None,Some(0.0)));
        assert!(!prefer_independent_firing_plan(None,Some(-1.0)));
    }

    #[test]
    fn tactical_exposure_weight_changes_pose_preference() {
        let mut p=FleetProfile::Fleet.preferences(Role::Hunter);
        p.potential_incoming_damage_weight=0.0;
        assert!(firing_pose_score(4.0,6.0,p)>firing_pose_score(3.0,1.0,p));
        p.potential_incoming_damage_weight=0.5;
        assert!(firing_pose_score(4.0,6.0,p)<firing_pose_score(3.0,1.0,p));
    }

    #[test]
    fn batched_approaches_match_independent_searches() {
        let (sim, _)=fixture(Role::Scavenger);
        let members:Vec<_>=sim.units.iter().filter(|u|u.team_id==1).collect();
        let ids:Vec<_>=members.iter().map(|u|u.id).collect();
        let mut blocked=sim.movement_blockers(&ids,BlockerKnowledge::FleetAi(1));
        blocked.insert(c(3,0));
        let body=FormationBody::join(&sim.grid,&members,&blocked).expect("legal fleet");
        let targets=[c(0,0),c(5,0),c(-4,2),c(100,0),c(5,0)];
        let valid=|p|p!=c(2,0);
        let independent:Vec<_>=targets.iter().map(|&target|
            navigation::approach(&sim.grid,&members,Some(&body),&blocked,target,1,valid)).collect();
        assert!(independent[0].is_some());
        assert!(independent[1].is_some());
        assert!(independent[3].is_none());
        assert_eq!(navigation::approaches(&sim.grid,&members,Some(&body),&blocked,&targets,1,valid),independent);
        let reversed:Vec<_>=targets.iter().rev().copied().collect();
        assert_eq!(navigation::approaches(&sim.grid,&members,Some(&body),&blocked,&reversed,1,valid),
            independent.into_iter().rev().collect::<Vec<_>>());
    }

    #[test]
    fn immobile_fleet_holds_salvages_and_charges_locally() {
        let (mut sim,mut rng)=fixture(Role::Scavenger);
        sim.units.iter_mut().find(|u|u.id==2).unwrap().stats.movement_range=0;
        let loot=sim.spawn_loot_with_value(c(1,0),42);
        sim.loot[0].required=1;
        let log=step(&mut sim,&mut rng);
        assert!(log.events.iter().any(|e|matches!(e,SimEvent::LootRecovered{loot_id,..} if *loot_id==loot)));
        assert!(!log.events.iter().any(|e|matches!(e,SimEvent::UnitMoved{unit_id:2|3,..})));
        // Even an extraction-first fleet cannot route away from here.
        sim.set_fleet_profile(1,FleetProfile::ExtractionFirst);
        let log=step(&mut sim,&mut rng);
        assert!(!log.events.iter().any(|e|matches!(e,SimEvent::UnitMoved{unit_id:2|3,..})));
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind,Goal::Search);
        // If already overlapping a zone, an immobile fleet may still charge.
        sim.units.iter_mut().find(|u|u.id==2).unwrap().pos=c(8,0);
        sim.units.iter_mut().find(|u|u.id==3).unwrap().pos=c(8,1);
        step(&mut sim,&mut rng);
        assert!(sim.extraction_status().iter().filter(|s|s.unit_id==2||s.unit_id==3)
            .any(|s|s.zone_id==Some(1)&&s.progress>0));
    }

    #[test]
    fn compact_fleet_translates_together_and_retains_search_goal() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        let first = step(&mut sim, &mut rng);
        let goal = sim.rival_fleets[&1].goal.unwrap();
        assert_eq!(goal.kind, Goal::Search);
        assert!(first
            .events
            .iter()
            .any(|e| matches!(e, SimEvent::UnitMoved { unit_id: 2, .. })));
        let delta = |sim: &SimState| {
            let a = sim.units.iter().find(|u| u.id == 2).unwrap().pos;
            let b = sim.units.iter().find(|u| u.id == 3).unwrap().pos;
            (b.x - a.x, b.z - a.z)
        };
        let (q,r)=delta(&sim);
        assert_eq!(q*q+q*r+r*r,1);
        assert_eq!(sim.units.iter().find(|u|u.id==2).unwrap().heading,sim.units.iter().find(|u|u.id==3).unwrap().heading);
        step(&mut sim, &mut rng);
        let (q,r)=delta(&sim);
        assert_eq!(q*q+q*r+r*r,1);
        assert_eq!(sim.units.iter().find(|u|u.id==2).unwrap().heading,sim.units.iter().find(|u|u.id==3).unwrap().heading);
        if sim.rival_fleets[&1].goal.unwrap().kind == Goal::Search {
            assert_eq!(sim.rival_fleets[&1].goal.unwrap().target, goal.target);
        }
    }

    #[test]
    fn scavenger_deliberately_opens_then_loads_and_extracts_as_group() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        let loot = sim.spawn_loot_with_value(c(1, 0), 100);
        sim.loot[0].required = 2;
        for progress in 1..=2 {
            let log = step(&mut sim, &mut rng);
            assert!(log.events.iter().any(|e|matches!(e,SimEvent::LootProgress{loot_id,progress:p,..} if *loot_id==loot&&*p==progress)));
            assert_eq!(sim.loot[0].claimed, progress == 2);
            assert_eq!(
                log.events
                    .iter()
                    .any(|e| matches!(e,SimEvent::LootRecovered{loot_id,..} if *loot_id==loot)),
                progress == 2
            );
            assert!(!log
                .events
                .iter()
                .any(|e| matches!(e, SimEvent::UnitMoved { unit_id: 2 | 3, .. })));
        }
        let mut exits = Vec::new();
        for _ in 0..20 {
            let log = step(&mut sim, &mut rng);
            exits.extend(log.events.iter().filter_map(|e| match e {
                SimEvent::UnitExited { unit_id, .. } => Some(*unit_id),
                _ => None,
            }));
            if !exits.is_empty() {
                break;
            }
        }
        exits.sort_unstable();
        assert_eq!(exits, vec![2, 3]);
        assert_eq!(sim.units.len(), 1);
    }

    #[test]
    fn opportunist_profile_uses_canonical_salvage_orders() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.set_fleet_profile(1, FleetProfile::Opportunist);
        let loot = sim.spawn_loot_with_value(c(1, 0), 100);
        sim.loot[0].required = 2;
        let first = step(&mut sim, &mut rng);
        assert!(first.events.iter().any(|e| matches!(e,
            SimEvent::LootProgress { loot_id, progress: 1, .. } if *loot_id == loot)));
        let second = step(&mut sim, &mut rng);
        assert!(second.events.iter().any(|e| matches!(e,
            SimEvent::LootRecovered { loot_id, .. } if *loot_id == loot)));
        assert!(sim.loot[0].claimed);
    }

    #[test]
    fn selective_hunter_accounts_for_visible_escorts() {
        let (mut sim, mut rng) = fixture(Role::Hunter);
        sim.set_fleet_profile(1, FleetProfile::SelectiveHunter);
        sim.units[0].pos = c(3, 0);
        sim.units[0].hp = 5;
        sim.plan_rival_turn(&mut rng, 1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind, Goal::Engage);

        let (mut sim, mut rng) = fixture(Role::Hunter);
        sim.set_fleet_profile(1, FleetProfile::SelectiveHunter);
        sim.units[0].pos = c(3, 0);
        sim.units[0].hp = 5;
        let escort = unit_stats_for(AiArchetype::Dreadnaught, 4);
        sim.spawn_unit(0, AiArchetype::Dreadnaught, c(3, 1), escort);
        sim.units.last_mut().unwrap().fitted_modules = equipment::hardpoints(AiArchetype::Dreadnaught).iter()
            .filter(|point|point.slot==equipment::Slot::Weapon).map(|point|(point.key.to_string(),
                ModuleCargo{kind:equipment::ModuleKind::ImprovedWeapon,integrity:100,owned_id:None})).collect();
        let (_,meta)=sim.plan_rival_turn(&mut rng, 1);
        assert!(meta.values().all(|m|m.reason=="fleet avoiding contact" || m.reason=="fleet fighting when escape is unsafe"));
    }

    #[test]
    fn threatened_scavenger_returns_fire_when_trapped() {
        let (mut sim,mut rng)=fixture(Role::Scavenger);
        sim.units[0].pos=c(3,0);
        let (_,meta)=sim.plan_rival_turn(&mut rng,1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind,Goal::Engage);
        assert!(meta.values().all(|m|m.reason=="fleet fighting when escape is unsafe"));
    }

    #[test]
    fn encounters_are_selective_and_sensor_driven() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.units[0].pos = c(3, 0);
        let (_,meta)=sim.plan_rival_turn(&mut rng, 1);
        assert!(meta.values().all(|m|m.reason=="fleet avoiding contact" || m.reason=="fleet fighting when escape is unsafe"));
        let (mut sim, mut rng) = fixture(Role::Hunter);
        sim.units[0].pos = c(3, 0);
        sim.units[0].hp = 5;
        sim.plan_rival_turn(&mut rng, 1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind, Goal::Engage);
        let (mut sim, mut rng) = fixture(Role::Hunter);
        sim.units[0].pos = c(3, 0);
        sim.units[0].archetype = AiArchetype::Dreadnaught;
        sim.units[0].fitted_modules = equipment::hardpoints(AiArchetype::Dreadnaught).iter()
            .filter(|point|point.slot==equipment::Slot::Weapon).map(|point|(point.key.to_string(),
                ModuleCargo{kind:equipment::ModuleKind::ImprovedWeapon,integrity:100,owned_id:None})).collect();
        let (_,meta)=sim.plan_rival_turn(&mut rng, 1);
        assert!(meta.values().all(|m|m.reason=="fleet avoiding contact" || m.reason=="fleet fighting when escape is unsafe"));
        let (mut sim, mut rng) = fixture(Role::Hunter);
        let signal = sim.grid.cell_index(pack_id(8, 0)).unwrap();
        sim.knowledge[1].beliefs[signal].enemy = 0.95;
        let (mut legacy_only, mut legacy_rng) = fixture(Role::Hunter);
        legacy_only.knowledge[1].beliefs[signal].enemy = 0.95;
        legacy_only.plan_rival_turn(&mut legacy_rng, 1);
        assert_eq!(legacy_only.rival_fleets[&1].goal.unwrap().kind, Goal::Search);
        sim.knowledge[1].beliefs[signal].energy = Some(super::super::EnergyBelief {
            observation: super::super::Observation { confidence: 0.95, observed_turn: sim.turn },
            intensity: 4.0,
            retention: 0.0,
        });
        sim.plan_rival_turn(&mut rng, 1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind, Goal::Investigate);
    }

    #[test]
    fn profiles_choose_different_objectives_with_identical_information() {
        let (mut scavenger, mut a) = fixture(Role::Scavenger);
        let (mut extractor, mut b) = fixture(Role::Scavenger);
        extractor.set_fleet_profile(1, FleetProfile::ExtractionFirst);
        scavenger.plan_rival_turn(&mut a, 1);
        extractor.plan_rival_turn(&mut b, 1);
        assert_eq!(scavenger.rival_fleets[&1].goal.unwrap().kind, Goal::Search);
        assert_eq!(extractor.rival_fleets[&1].goal.unwrap().kind, Goal::Extract);
    }

    #[test]
    fn economic_pressure_changes_only_the_risk_threshold() {
        let (mut cautious, mut a) = fixture(Role::Scavenger);
        let (mut pressured, mut b) = fixture(Role::Scavenger);
        for sim in [&mut cautious, &mut pressured] {
            sim.units[0].pos = c(3, 0);
            sim.units[0].hp = 5;
        }
        pressured.rival_fleets.get_mut(&1).unwrap().pressure = 1.0;
        let (_,cautious_meta)=cautious.plan_rival_turn(&mut a, 1);
        let (_,pressured_meta)=pressured.plan_rival_turn(&mut b, 1);
        assert!(cautious_meta.values().all(|m|m.reason=="fleet avoiding contact" || m.reason=="fleet fighting when escape is unsafe"));
        assert!(pressured_meta.values().all(|m|m.reason=="hunter exploiting favourable contact"));
        assert_eq!(pressured.rival_fleets[&1].goal.unwrap().kind, Goal::Engage);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn roster_sizes_preserve_paired_loot_and_anchors() {
        let make = |n: usize| {
            let mut rng = ChaCha8Rng::seed_from_u64(42);
            let cfg = SimConfig {
                grid_radius: 14,
                team_count: 2,
                ..SimConfig::default()
            };
            let ship = DeploymentShip {
                archetype: AiArchetype::Scout,
                hp: 24,
                modules: std::collections::BTreeMap::new(),
            };
            let a = vec![ship.clone(); n];
            let b = vec![ship; 2];
            SimState::new_formed(
                &mut rng,
                cfg,
                &std::collections::BTreeMap::from([(0, a.as_slice()), (1, b.as_slice())]),
                None, true, DeploymentEnvironment::for_encounter(42, 42),
                42,
                &std::collections::BTreeMap::from([(0, (true, 0.0)), (1, (false, 0.0))]),
            )
        };
        let a = make(1);
        let b = make(6);
        for team in 0..2 {
            assert_eq!(
                a.units.iter().find(|u| u.team_id == team).unwrap().pos,
                b.units.iter().find(|u| u.team_id == team).unwrap().pos
            );
        }
        assert_eq!(
            a.loot
                .iter()
                .map(|l| (l.pos, l.value, std::mem::discriminant(&l.kind), l.module))
                .collect::<Vec<_>>(),
            b.loot
                .iter()
                .map(|l| (l.pos, l.value, std::mem::discriminant(&l.kind), l.module))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn hidden_ships_and_loot_do_not_change_orders() {
        let (mut a, mut ra) = fixture(Role::Scavenger);
        let (mut b, mut rb) = fixture(Role::Scavenger);
        b.units[0].pos = c(10, 0);
        b.spawn_loot_with_value(c(9, 0), 500);
        a.plan_rival_turn(&mut ra, 1);
        b.plan_rival_turn(&mut rb, 1);
        assert_eq!(
            a.rival_fleets[&1].goal.unwrap().target,
            b.rival_fleets[&1].goal.unwrap().target
        );
        assert_eq!(
            a.formation_moves.first().map(|m| m.to_cell_id),
            b.formation_moves.first().map(|m| m.to_cell_id)
        );
        assert!(a.loot_orders.is_empty() && b.loot_orders.is_empty());
    }

    #[test]
    fn active_scans_are_coordinated_and_have_fleet_cooldown() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.plan_rival_turn(&mut rng, 1);
        sim.turn = 2;
        assert!(sim.rival_scan_ready(&sim.units[1]));
        assert!(!sim.rival_scan_ready(&sim.units[2]));
        sim.record_rival_scan(1);
        assert!(!sim.rival_scan_ready(&sim.units[1]));
        sim.turn += sim.config.active_cooldown * 2;
        assert!(sim.rival_scan_ready(&sim.units[1]));
    }

    #[test]
    fn extracting_fleet_does_not_abandon_charge_for_potential_threat() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.turn = 30;
        sim.units[1].pos = c(8, 0);
        sim.units[2].pos = c(8, 1);
        sim.units[0].pos = c(5, 0);
        sim.units[1].inventory_used = 3;
        sim.units[2].inventory_used = 3;
        let mut last_progress = 0;
        for _ in 0..3 {
            let log = step(&mut sim, &mut rng);
            assert!(!log.events.iter().any(|e| matches!(e,
                SimEvent::UnitMoved { unit_id: 2 | 3, .. })));
            let progress = log.extraction_status.iter()
                .find(|s| s.unit_id == 2).map(|s| s.progress);
            if let Some(progress) = progress {
                assert!(progress > last_progress);
                last_progress = progress;
            } else {
                assert!(log.events.iter().any(|e| matches!(e,
                    SimEvent::UnitExited { unit_id: 2, .. })));
                break;
            }
        }
        assert!(last_progress > 0);
    }

    #[test]
    fn live_hunter_persists_until_kill_or_timeout() {
        for (turn, has_kill, expected_extract) in [(30, false, false), (30, true, true), (60, false, true)] {
            let (mut sim, mut rng) = fixture(Role::Hunter);
            sim.turn = turn;
            sim.rival_fleets.get_mut(&1).unwrap().has_kill = has_kill;
            sim.plan_rival_turn(&mut rng, 1);
            assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind == Goal::Extract, expected_extract);
        }
    }

    #[test]
    fn extracting_fleet_routes_towards_exit_even_with_contact() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.turn = 30;
        sim.units[0].pos = c(7, 0);
        sim.units[1].pos = c(5, 0);
        sim.units[2].pos = c(5, 1);
        sim.plan_rival_turn(&mut rng, 1);
        let goal = sim.rival_fleets[&1].goal.unwrap();
        assert_eq!(goal.kind, Goal::Extract);
        assert!(goal.target.x >= 8, "must aim for an extraction zone");
    }

    #[test]
    fn extracting_fleet_targets_body_overlap_and_charges_with_anchor_outside() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.turn = 30;
        sim.units[1].archetype=AiArchetype::Dreadnaught;
        sim.units[1].set_hull_dimensions(AiArchetype::Dreadnaught.hull_dimensions());
        sim.units[1].heading=HexHeading::East;
        sim.units[1].pos=c(5,0);
        sim.units[2].pos=c(5,1);
        sim.extraction_zones[0].cells=vec![CellRef::from_coord(&c(8,0))];
        sim.plan_rival_turn(&mut rng,1);
        let goal=sim.rival_fleets[&1].goal.unwrap();
        assert_eq!(goal.kind,Goal::Extract);
        let route=sim.preview_route_for_team(&RouteRequest{arrival_heading:None,unit_ids:vec![2,3],targets:vec![pack_id(goal.target.x,goal.target.z)]},1).unwrap();
        let arrival=route.legs[0].steps.as_ref().unwrap().last().unwrap();
        assert!(arrival.occupied_cells.as_ref().unwrap().iter().any(|p|p.q==8&&p.r==0),"chosen endpoint really overlaps the zone");
        sim.formation_moves.clear();
        sim.pending_extraction=None;
        let mut charging=false;
        for _ in 0..12{
            let next=step(&mut sim,&mut rng);
            if next.extraction_status.iter().any(|s|s.unit_id==2&&s.zone_id==Some(1)&&s.progress>0){charging=true;break;}
        }
        assert!(charging,"rival reaches its canonical extraction berth and begins charging");
    }

    #[test]
    fn passing_through_zone_does_not_start_charge() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.units[1].pos = c(8, 0);
        sim.units[2].pos = c(8, 1);
        let next = step(&mut sim, &mut rng);
        assert!(!next
            .events
            .iter()
            .any(|e| matches!(e, SimEvent::UnitExited { unit_id: 2 | 3, .. })));
        assert!(next
            .extraction_status
            .iter()
            .filter(|s| s.unit_id == 2 || s.unit_id == 3)
            .all(|s| s.zone_id.is_none()));
    }
}
