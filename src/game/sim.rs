use super::formation::{self, FormationMove};
use super::environment::{self, DeploymentEnvironment, ExtractionZone};
use super::protocol::{
    AcceptedReply, CommandEnvelope, CommandReply, RejectReason, RejectedReply, SimCommand, TeamId,
    TeamTurnIntent, UnitIntent,
};
use crate::hex::{pack_id, CubeCoord, HexGrid, cube_distance, spatial_distance, travel_distance, movement_steps, within_travel_range};
use rand::Rng;
use super::equipment::{self, DeploymentShip, ModuleCargo, OwnedModule, CATALOGUE};
use std::collections::HashMap;

const BASE_ENEMY_PRIOR: f64 = 0.04;
const BASE_LOOT_PRIOR: f64 = 0.08;
const EPSILON: f64 = 1e-4;

mod types;
mod extraction;
mod navigation;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod navigation_harness;
mod occupancy;
mod formation_body;
use occupancy::{BlockerKnowledge, Footprint};
pub use navigation::{ReachabilityRequest, ReachabilityPreview, RouteRequest, RoutePreview, SalvageApproachRequest, SalvageApproach};
pub use extraction::ExtractionStatus;
pub(crate) use extraction::DestinationMemory;
pub use types::*;
mod ai;
mod fleet_ai;
pub use fleet_ai::FleetProfile;
use ai::IntentMeta;


#[derive(Debug, Clone)]
struct GridCell {
    id: u64,
    coord: CubeCoord,
}

#[derive(Debug, Clone)]
struct Grid {
    radius: u32,
    clearance_radius: u32,
    cells: Vec<GridCell>,
    id_to_index: HashMap<u64, usize>,
}

impl Grid {
    fn new(radius: u32) -> Self {
        let grid = HexGrid::new(radius);
        let cells: Vec<GridCell> = grid
            .cell_positions()
            .into_iter()
            .map(|pos| GridCell {
                id: pos.id,
                coord: pos.coord,
            })
            .collect();
        let id_to_index = cells
            .iter()
            .enumerate()
            .map(|(idx, cell)| (cell.id, idx))
            .collect();
        Self {
            radius,
            clearance_radius: radius,
            cells,
            id_to_index,
        }
    }

    // The orderable map is unchanged. Hulls and intermediate poses may use
    // an additional finite clearance band in campaign deployments.
    fn enable_manoeuvre_clearance(&mut self) {
        self.clearance_radius = self.radius + 6;
    }

    fn orderable(&self, coord: &CubeCoord) -> bool {
        coord.distance_from_origin() <= self.radius
    }

    fn in_bounds(&self, coord: &CubeCoord) -> bool {
        coord.distance_from_origin() <= self.clearance_radius
    }

    fn cell_index(&self, id: u64) -> Option<usize> {
        self.id_to_index.get(&id).copied()
    }

    // Lexicographic (x, z) order preserves navigation tie-breaking.
    fn ordered_neighbors(&self, coord: CubeCoord) -> impl Iterator<Item = CubeCoord> + '_ {
        const DIRS: [(i32, i32, i32); 6] = [
            (-1, 1, 0), (-1, 0, 1), (0, 1, -1),
            (0, -1, 1), (1, 0, -1), (1, -1, 0),
        ];
        DIRS.into_iter().filter_map(move |(dx, dy, dz)| {
            let next = CubeCoord::new(coord.x + dx, coord.y + dy, coord.z + dz);
            self.in_bounds(&next).then_some(next)
        })
    }

    fn neighbors(&self, coord: &CubeCoord) -> Vec<CubeCoord> {
        const DIRS: [(i32, i32, i32); 6] = [
            (1, -1, 0),
            (1, 0, -1),
            (0, 1, -1),
            (-1, 1, 0),
            (-1, 0, 1),
            (0, -1, 1),
        ];
        DIRS.iter()
            .filter_map(|(dx, dy, dz)| {
                let next = CubeCoord::new(coord.x + dx, coord.y + dy, coord.z + dz);
                if self.in_bounds(&next) {
                    Some(next)
                } else {
                    None
                }
            })
            .collect()
    }
}

/// Stateless preview for a hypothetical or deployed fitting.
pub(crate) fn weapon_envelope_json(request: &str) -> Result<serde_json::Value, &'static str> {
    #[derive(serde::Deserialize)]
    struct Pose {
        archetype: String,
        modules: Vec<(String, equipment::ModuleKind)>,
        origin: (i32, i32),
        heading: HexHeading,
    }
    #[derive(serde::Deserialize)]
    struct Request {
        ships: Vec<Pose>,
        targets: Vec<(i32, i32)>,
    }
    let request: Request = serde_json::from_str(request).map_err(|_| "invalid weapon envelope request")?;
    fn coord((q,r): (i32,i32)) -> Result<CubeCoord, &'static str> {
        if q.abs_diff(0) > 1_000_000 || r.abs_diff(0) > 1_000_000 {
            return Err("coordinate out of bounds");
        }
        Ok(CubeCoord::new(q,-q-r,r))
    }
    let targets = request.targets.into_iter().map(coord).collect::<Result<Vec<_>,_>>()?;
    let mut damage = vec![0.0; targets.len()];
    for ship in request.ships {
        let hull = match ship.archetype.as_str() {
            "scout" => AiArchetype::Scout,
            "dreadnaught" => AiArchetype::Dreadnaught,
            "capital" => AiArchetype::Capital,
            _ => return Err("unknown archetype"),
        };
        let origin = coord(ship.origin)?;
        let mut sockets = std::collections::HashSet::new();
        if ship.modules.iter().any(|(key,_)| !sockets.insert(key)) {
            return Err("duplicate socket");
        }
        let fitted: Vec<_> = equipment::fitted_weapons(hull, ship.modules.iter()
            .map(|(key,kind)| (key.as_str(), *kind))).collect();
        for (target, total) in targets.iter().zip(damage.iter_mut()) {
                *total += fitted.iter().map(|mount| mount.expected_damage(&origin,ship.heading,target)).sum::<f64>();
        }
    }
    Ok(serde_json::json!(damage))
}

#[cfg(test)]
#[test]
fn capital_without_fittings_has_no_weapon_coverage() {
    let request = serde_json::json!({"ships":[{"archetype":"capital","modules":[],"origin":[0,0],"heading":"east"}],"targets":[[1,0],[-1,0]]});
    assert_eq!(weapon_envelope_json(&request.to_string()).unwrap(),serde_json::json!([0.0,0.0]));
}

#[cfg(test)]
#[test]
fn weapon_envelope_combines_fittings_and_respects_heading() {
    let ship = serde_json::json!({"archetype":"scout","modules":[["weapon-positive-x","stock_weapon"],["weapon-negative-x","stock_weapon"]],"origin":[0,0],"heading":"east"});
    let request = serde_json::json!({"ships":[ship.clone(),ship],"targets":[[1,0],[-1,0],[7,0]]});
    let result = weapon_envelope_json(&request.to_string()).unwrap();
    assert!((result[0].as_f64().unwrap()-12.8).abs()<1e-12);
    assert_eq!(result[1].as_f64(),Some(0.0));
    assert_eq!(result[2].as_f64(),Some(0.0));
}

#[derive(Debug, Clone)]
struct UnitStats {
    hp_max: i32,
    movement_range: u32,
    inventory_slots: u32,
    scan_range: u32,
    has_active_scan: bool,
}

#[derive(Debug, Clone)]
struct Unit {
    id: u32,
    team_id: TeamId,
    archetype: AiArchetype,
    pos: CubeCoord,
    hull_dimensions: HullDimensions,
    footprint: Footprint,
    heading: HexHeading,
    hp: i32,
    inventory_used: u32,
    cargo:Vec<CargoItem>,
    fitted_modules: Vec<(String, ModuleCargo)>,
    module_cargo: Vec<ModuleCargo>,
    stats: UnitStats,
    active_scan_cd: u32,
}

impl Unit {
    fn set_hull_dimensions(&mut self, dimensions: HullDimensions) {
        self.footprint = Footprint::from_dimensions(dimensions, crate::hex::CELL_STEP_TICKS);
        self.hull_dimensions = dimensions;
    }

    fn attack_range(&self) -> u32 {
        equipment::fitted_weapons(self.archetype,self.fitted_modules.iter().map(|(key,module)|(key.as_str(),module.kind)))
            .map(|mount|mount.statistics.maximum_range.ceil() as u32).max().unwrap_or(0)
    }

    fn attack_damage(&self) -> i32 {
        equipment::fitted_weapons(self.archetype,self.fitted_modules.iter().map(|(key,module)|(key.as_str(),module.kind)))
            .map(|mount|mount.damage).sum()
    }
}

fn unit_stats_for(archetype: AiArchetype, visible_radius: u32) -> UnitStats {
    match archetype {
        AiArchetype::Scout => UnitStats {
            hp_max: 24,
            movement_range: 2,
            inventory_slots: 2,
            scan_range: visible_radius,
            has_active_scan: true,
        },
        AiArchetype::Dreadnaught | AiArchetype::Capital => UnitStats {
            hp_max: 32,
            movement_range: 1,
            inventory_slots: 4,
            scan_range: visible_radius,
            has_active_scan: true,
        },
    }
}

fn random_archetype_for_team<R: Rng>(team_id: TeamId, rng: &mut R) -> AiArchetype {
    let dread_chance = if team_id % 2 == 0 { 0.4 } else { 0.3 };
    if rng.gen_bool(dread_chance) {
        AiArchetype::Dreadnaught
    } else {
        AiArchetype::Scout
    }
}

const TEAM_PALETTE: [(&str, TeamColor); 8] = [
    ("Verdant", TeamColor { r: 0, g: 158, b: 115 }),
    ("Coral", TeamColor { r: 213, g: 94, b: 0 }),
    ("Cobalt", TeamColor { r: 0, g: 114, b: 178 }),
    ("Amber", TeamColor { r: 230, g: 159, b: 0 }),
    ("Orchid", TeamColor { r: 204, g: 121, b: 167 }),
    ("Sky", TeamColor { r: 86, g: 180, b: 233 }),
    ("Crimson", TeamColor { r: 220, g: 50, b: 47 }),
    ("Mint", TeamColor { r: 141, g: 211, b: 80 }),
];

fn build_team_states<R: Rng>(rng: &mut R, config: &SimConfig) -> Vec<TeamState> {
    let desired = config.team_count.clamp(1, TEAM_PALETTE.len());
    let mut pool: Vec<(&str, TeamColor)> = TEAM_PALETTE.to_vec();
    for i in (1..pool.len()).rev() {
        let j = rng.gen_range(0..=i);
        pool.swap(i, j);
    }
    let min_units = config.min_units_per_team.max(1);
    let max_units = config.max_units_per_team.max(min_units);
    (0..desired)
        .map(|idx| {
            let (name, color) = pool[idx].clone();
            TeamState {
                view: TeamView {
                    id: idx as TeamId,
                    name: name.to_string(),
                    color,
                },
                unit_count: rng.gen_range(min_units..=max_units),
            }
        })
        .collect()
}

#[derive(Debug, Clone)]
struct LootNode {
    id: u32,
    pos: CubeCoord,
    value: u32,
    claimed: bool,
    module: Option<ModuleCargo>,
    kind:LootKind,
    container_id:u32,
    progress:u32,
    required:u32,
}

#[derive(Debug, Clone)]
struct Observation {
    confidence: f64,
    observed_turn: u32,
}

#[derive(Debug, Clone)]
struct MassBelief {
    observation: Observation,
    magnitude: f64,
}

#[derive(Debug, Clone)]
struct EnergyBelief {
    observation: Observation,
    intensity: f64,
    retention: f64,
}

#[derive(Debug, Clone)]
struct CellBelief {
    enemy: f64,
    loot: f64,
    mass: Option<MassBelief>,
    energy: Option<EnergyBelief>,
}

impl CellBelief {
    fn prior() -> Self {
        Self {
            enemy: BASE_ENEMY_PRIOR,
            loot: BASE_LOOT_PRIOR,
            mass: None,
            energy: None,
        }
    }
}

#[derive(Debug, Clone)]
struct TeamKnowledge {
    beliefs: Vec<CellBelief>,
}

struct TeamState {
    view: TeamView,
    unit_count: usize,
}

pub struct SimState {
    config: SimConfig,
    module_salvage: bool,
    pub(super) combat_only: bool,
    god_mode: bool,
    grid: Grid,
    rival_fleets: std::collections::BTreeMap<TeamId, fleet_ai::FleetBrain>,
    units: Vec<Unit>,
    loot: Vec<LootNode>,
    exits: Vec<CubeCoord>,
    environment: Option<DeploymentEnvironment>,
    extraction_zones: Vec<ExtractionZone>,
    teams: Vec<TeamState>,
    knowledge: Vec<TeamKnowledge>,
    visual_cells: HashMap<TeamId, std::collections::HashSet<u64>>,
    last_contacts: std::collections::BTreeMap<u32,LastContact>,
    turn: u32,
    revision: u64,
    next_unit_id: u32,
    next_loot_id: u32,
    preferred_targets: HashMap<u32, u32>,
    pending_intents: HashMap<TeamId, TeamTurnIntent>,
    executing_intents: Option<HashMap<TeamId, TeamTurnIntent>>,
    executing_intent_meta: Option<HashMap<u32, IntentMeta>>,
    command_history: HashMap<u64, CommandReply>,
    formation_moves: Vec<FormationMove>,
    // Canonical live rigid bodies keyed by sorted, globally unique member IDs.
    formation_bodies: std::collections::BTreeMap<Vec<u32>,formation_body::FormationBody>,
    charges: HashMap<u32, extraction::Charge>,
    extraction_groups: Vec<Vec<u32>>,
    loot_orders:Vec<formation::LootOrder>,
    pending_extraction: Option<(Vec<Vec<u32>>,Vec<formation::ExtractionOrder>)>,
}

impl SimState {
    #[cfg(test)]
    pub(crate) fn test_body_only_extraction_zone(&mut self) -> u32 {
        let unit=self.units.iter().find(|u|u.team_id==0&&u.archetype==AiArchetype::Dreadnaught).unwrap();
        let id=unit.id;
        let cell=unit.occupied_cells().find(|p|*p!=unit.pos).expect("extended hull");
        self.exits=vec![cell];
        self.extraction_zones=vec![ExtractionZone{id:1,cells:vec![CellRef::from_coord(&cell)]}];
        id
    }

    #[cfg(test)]
    pub fn new<R: Rng>(rng: &mut R, config: SimConfig) -> Self {
        Self::new_with_roster(rng, config, None, false)
    }

    #[cfg(test)]
    pub(crate) fn new_with_roster<R: Rng>(rng: &mut R, config: SimConfig, roster: Option<&[DeploymentShip]>, module_salvage: bool) -> Self {
        let rosters = roster.map(|r| std::collections::BTreeMap::from([(0, r)])).unwrap_or_default();
        Self::new_with_rosters(rng, config, &rosters, module_salvage)
    }

    #[cfg(test)]
    pub(crate) fn new_with_rosters<R: Rng>(rng: &mut R, config: SimConfig, rosters: &std::collections::BTreeMap<TeamId, &[DeploymentShip]>, module_salvage: bool) -> Self {
        Self::new_with_rosters_and_groups(rng,config,rosters,module_salvage,None,None,None)
    }
    pub(crate) fn new_formed<R:Rng>(rng:&mut R,config:SimConfig,rosters:&std::collections::BTreeMap<TeamId,&[DeploymentShip]>,groups:Option<&[u32]>,module_salvage:bool,environment:DeploymentEnvironment,seed:u64,doctrines:&std::collections::BTreeMap<TeamId,(bool,f64)>)->Self {
        if let Some(groups)=groups { assert_eq!(rosters[&0].len(),groups.len()); }
        let mut state=Self::new_with_rosters_and_groups(rng,config,rosters,module_salvage,groups,Some((environment,seed)),Some(seed));
        state.set_fleet_doctrines(doctrines);
        state
    }
    fn new_with_rosters_and_groups<R:Rng>(rng:&mut R,config:SimConfig,rosters:&std::collections::BTreeMap<TeamId,&[DeploymentShip]>,module_salvage:bool,groups:Option<&[u32]>,deployment:Option<(DeploymentEnvironment,u64)>,layout_seed:Option<u64>)->Self {
        let grid = Grid::new(config.grid_radius);
        let mut teams = build_team_states(rng, &config);
        for team in &mut teams {
            if let Some(roster) = rosters.get(&team.view.id) { team.unit_count = roster.len(); }
        }
        let default_groups=deployment.as_ref().map(|_|vec![1;teams[0].unit_count]);
        let groups=groups.or(default_groups.as_deref());
        let beliefs = vec![
            CellBelief::prior();
            grid.cells.len()
        ];
        let knowledge = (0..teams.len())
            .map(|_| TeamKnowledge {
                beliefs: beliefs.clone(),
            })
            .collect();
        let mut state = Self {
            config,
            module_salvage,
            combat_only: false,
            god_mode: false,
            grid,
            rival_fleets: Default::default(),
            units: Vec::new(),
            loot: Vec::new(),
            exits: Vec::new(),
            environment: None,
            extraction_zones: Vec::new(),
            teams,
            knowledge,
            visual_cells: HashMap::new(),
            last_contacts: std::collections::BTreeMap::new(),
            turn: 0,
            revision: 0,
            next_unit_id: 1,
            next_loot_id: 1,
            preferred_targets: HashMap::new(),
            pending_intents: HashMap::new(),
            executing_intents: None,
            executing_intent_meta: None,
            command_history: HashMap::new(),
            formation_moves: Vec::new(),
            formation_bodies: Default::default(),
            charges: HashMap::new(),
            extraction_groups: Vec::new(),
            pending_extraction: None,
            loot_orders:Vec::new(),
        };
        state.spawn_defaults(rng, rosters, groups,layout_seed,deployment.is_some());
        if let Some(groups)=groups {
            let mut partition=std::collections::BTreeMap::<u32,Vec<u32>>::new();
            for (unit,&group) in state.units.iter().filter(|u|u.team_id==0).zip(groups) {
                partition.entry(group).or_default().push(unit.id);
            }
            state.extraction_groups=partition.into_values().collect();
        }
        if let Some((environment, seed)) = deployment {
            state.spawn_extraction_zones(environment, seed);
            state.grid.enable_manoeuvre_clearance();
            state.initialise_rival_fleets(seed);
        } else {
            // Minimal point-map fixtures use the same fleet planner.
            state.initialise_rival_fleets(0);
        }
        state.initialize_starting_beliefs(rng);
        state.update_contact_memory();
        state
    }

    // Developer-only override: preserve container positions and credit contents.
    pub(crate) fn enable_god_mode(&mut self) {
        self.god_mode = true;
    }

    pub(crate) fn epic_loot_override(&mut self) {
        let containers: Vec<_> = self.loot.iter().filter(|n| n.id == n.container_id && !n.claimed)
            .map(|n| (n.id, n.pos, n.kind, n.required)).collect();
        self.loot.retain(|n| n.module.is_none());
        for (index, (id, pos, kind, required)) in containers.into_iter().enumerate() {
            let module_kind = if index % 2 == 0 { equipment::ModuleKind::ImprovedWeapon } else { equipment::ModuleKind::ImprovedPropulsion };
            self.spawn_module(pos, ModuleCargo { kind: module_kind, integrity: 100, owned_id: None });
            let item = self.loot.last_mut().unwrap();
            item.container_id = id;
            item.kind = kind;
            item.required = required;
        }
    }

    pub(crate) fn equipment_recovery_fixture<R:Rng>(&mut self,rng:&mut R) {
        let pos=self.units.iter().find(|u|u.team_id==0).expect("fixture scout").pos;
        self.loot.clear();
        self.exits=vec![pos];
        self.extraction_zones=vec![ExtractionZone{id:1,cells:vec![CellRef::from_coord(&pos)]}];
        let container=self.spawn_loot_with_value(pos,30);
        self.spawn_module(pos,ModuleCargo{kind:equipment::ModuleKind::ImprovedPropulsion,integrity:100,owned_id:None});
        let item=self.loot.last_mut().unwrap();
        item.container_id=container;item.kind=LootKind::SealedContainer;item.required=LootKind::SealedContainer.required();
        self.initialize_starting_beliefs(rng);
        self.update_contact_memory();
    }

    pub(crate) fn capital_pose_fixture<R:Rng>(&mut self,rng:&mut R) {
        self.loot.clear();
        let capital=self.units.iter_mut().find(|u|u.team_id==0).expect("fixture capital");
        capital.pos=CubeCoord::new(0,0,0);
        capital.heading=HexHeading::East;
        self.formation_bodies.clear();
        self.initialize_starting_beliefs(rng);
        self.update_contact_memory();
    }

    pub(crate) fn contact_fixture<R:Rng>(&mut self,rng:&mut R) {
        self.loot.clear();
        let scout=self.units.iter().find(|u|u.team_id==0).expect("fixture scout");
        let origin=scout.pos;
        let range=scout.stats.scan_range;
        let enemy=self.units.iter().find(|u|u.team_id!=0).expect("fixture rival");
        let id=enemy.id;
        let blocked=self.movement_blockers(&[id],BlockerKnowledge::Actual);
        let pos=self.grid.cells.iter().map(|c|c.coord)
            .filter(|p|self.sensor_distance(&origin,p)>f64::from(range+scout.stats.movement_range)
                &&enemy.footprint.fits(&self.grid,*p,enemy.heading,&blocked))
            .min_by_key(|p|(cube_distance(&origin,p),p.x,p.z)).expect("fixture unseen rival");
        self.units.iter_mut().find(|u|u.id==id).unwrap().pos=pos;
        for unit in &mut self.units {
            if unit.team_id!=0 {unit.stats.movement_range=0;unit.fitted_modules.retain(|(_,m)|m.kind.definition().slot!=equipment::Slot::Weapon);}
        }
        self.formation_bodies.clear();
        self.last_contacts.clear();
        self.initialize_starting_beliefs(rng);
        self.update_contact_memory();
    }

    pub(crate) fn extraction_fixture<R:Rng>(&mut self,rng:&mut R) {
        self.loot.clear();
        let scout=self.units.iter().find(|u|u.team_id==0).expect("fixture scout");
        let origin=scout.pos;
        let blocked=self.movement_blockers(&[scout.id],BlockerKnowledge::Actual);
        let target=self.grid.cells.iter().map(|c|c.coord)
            .filter(|p|cube_distance(&origin,p)==1&&scout.footprint.fits(&self.grid,*p,scout.heading,&blocked))
            .min_by_key(|p|(p.x,p.z)).expect("fixture extraction cell");
        self.exits=vec![target];
        self.extraction_zones=vec![ExtractionZone{id:1,cells:vec![CellRef::from_coord(&target)]}];
        for unit in &mut self.units {
            if unit.team_id!=0 {unit.stats.movement_range=0;unit.fitted_modules.retain(|(_,m)|m.kind.definition().slot!=equipment::Slot::Weapon);}
        }
        self.initialize_starting_beliefs(rng);
        self.update_contact_memory();
    }

    pub(crate) fn salvage_approach_fixture<R:Rng>(&mut self,rng:&mut R) {
        self.credit_stacking_fixture(rng);
        let scout=self.units.iter().find(|u|u.id==1).unwrap();
        let origin=scout.pos;
        let blocked=self.movement_blockers(&[],BlockerKnowledge::Actual);
        let target=self.grid.cells.iter().map(|c|c.coord)
            .filter(|p|cube_distance(&origin,p)==2&&scout.footprint.fits(&self.grid,*p,scout.heading,&blocked))
            .min_by_key(|p|(p.x,p.z)).expect("fixture salvage approach");
        self.loot.clear();
        self.spawn_loot_with_value(target,30);
        self.initialize_starting_beliefs(rng);
        self.update_contact_memory();
    }

    pub(crate) fn credit_stacking_fixture<R:Rng>(&mut self,rng:&mut R) {
        self.loot.clear();
        let scout=self.units.iter().find(|u|u.team_id==0&&u.id==1).expect("fixture scout");
        let dread=self.units.iter().find(|u|u.team_id==0&&u.id==2).expect("fixture dread");
        let id=scout.id;
        let anchor=dread.pos;
        let blocked=self.movement_blockers(&[id],BlockerKnowledge::Actual);
        let pos=self.grid.cells.iter().map(|c|c.coord)
            .filter(|p|cube_distance(&anchor,p)==1&&scout.footprint.fits(&self.grid,*p,scout.heading,&blocked))
            .min_by_key(|p|(p.x,p.z)).expect("fixture adjacent scout");
        self.units.iter_mut().find(|u|u.id==id).unwrap().pos=pos;
        self.formation_bodies.clear();
        for unit in &mut self.units {
            if unit.team_id!=0 {unit.stats.movement_range=0;unit.fitted_modules.retain(|(_,m)|m.kind.definition().slot!=equipment::Slot::Weapon);}
        }
        self.spawn_loot_with_value(pos,30);
        self.spawn_loot_with_value(anchor,60);
        self.initialize_starting_beliefs(rng);
        self.update_contact_memory();
    }

    pub(crate) fn combat_fixture<R:Rng>(&mut self,rng:&mut R) {
        self.loot.clear();
        let scout=self.units.iter().find(|u|u.team_id==0).expect("fixture scout");
        let origin=scout.pos;
        let range=scout.attack_range();
        let enemy=self.units.iter().find(|u|u.team_id!=0).expect("fixture rival");
        let id=enemy.id;
        let blocked=self.movement_blockers(&[id],BlockerKnowledge::Actual);
        let pos=self.grid.cells.iter().map(|c|c.coord).filter(|p|within_travel_range(&origin,p,range)&&enemy.footprint.fits(&self.grid,*p,enemy.heading,&blocked)).min_by_key(|p|(cube_distance(&origin,p),p.x,p.z)).expect("combat fixture placement");
        self.units.iter_mut().find(|u|u.id==id).unwrap().pos=pos;
        // Playback fixtures exercise combat, not AI pursuit or propulsion balance.
        for unit in &mut self.units {
            unit.stats.movement_range = 0;
        }
        self.formation_bodies.clear();
        self.initialize_starting_beliefs(rng);
        self.update_contact_memory();
    }

    pub(crate) fn identify_faction(&mut self,team:TeamId,owner:usize){
        if let Some(state)=self.teams.iter_mut().find(|t|t.view.id==team){
            let (name,color)=TEAM_PALETTE[owner%TEAM_PALETTE.len()].clone();
            state.view.name=name.into();state.view.color=color;
        }
    }

    pub(crate) fn abandon_team(&mut self,team:TeamId){
        self.units.retain(|u|u.team_id!=team);
        self.rival_fleets.remove(&team);
        self.retain_live_bodies();
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn snapshot(&self) -> TurnLog {
        self.build_turn_log(Vec::new())
    }

    pub fn submit_command<R: Rng>(&mut self, rng: &mut R, envelope: CommandEnvelope) -> CommandReply {
        if let Some(reply) = self.command_history.get(&envelope.command_id) {
            return reply.clone();
        }

        if envelope.expected_revision != self.revision {
            return CommandReply::Rejected(RejectedReply {
                current_revision: self.revision,
                reason: RejectReason::RevisionMismatch,
                detail: None,
            });
        }

        let reply = match envelope.command {
            SimCommand::SubmitTeamIntent { team_id, intent } => {
                self.submit_team_intent(rng, team_id, intent)
            }
        };
        self.command_history.insert(envelope.command_id, reply.clone());
        reply
    }

    // The campaign validates disjoint owned membership before supplying these
    // moves. The existing command protocol still validates every unit/target.
    pub(crate) fn submit_formed<R:Rng>(&mut self,rng:&mut R,envelope:CommandEnvelope,moves:Vec<FormationMove>,groups:Vec<Vec<u32>>,extraction:Vec<formation::ExtractionOrder>,loot:Vec<formation::LootOrder>)->CommandReply {
        self.formation_moves=moves;
        self.loot_orders=loot;
        self.pending_extraction=Some((groups,extraction));
        let reply=self.submit_command(rng,envelope);
        self.formation_moves.clear();
        self.pending_extraction=None;
        self.loot_orders.clear();
        reply
    }

    fn submit_team_intent<R: Rng>(
        &mut self,
        rng: &mut R,
        team_id: TeamId,
        intent: TeamTurnIntent,
    ) -> CommandReply {
        if !self.teams.iter().any(|team| team.view.id == team_id) {
            return CommandReply::Rejected(RejectedReply {
                current_revision: self.revision,
                reason: RejectReason::InvalidTeam,
                detail: None,
            });
        }
        if self.pending_intents.contains_key(&team_id) {
            return CommandReply::Rejected(RejectedReply {
                current_revision: self.revision,
                reason: RejectReason::DuplicateTeamIntent,
                detail: None,
            });
        }
        if !self.validate_intent(team_id, &intent) {
            return CommandReply::Rejected(RejectedReply {
                current_revision: self.revision,
                reason: RejectReason::InvalidIntent,
                detail: None,
            });
        }

        self.pending_intents.insert(team_id, intent);
        if self.pending_extraction.is_none() {self.prepare_unit_orders();}
        let turn_log = self.resolve_turn_with_ai(rng);
        CommandReply::Accepted(AcceptedReply {
            revision: self.revision,
            pending_teams: Vec::new(),
            resolved_turn: Some(turn_log),
        })
    }

    // Compatibility for the public unit-order protocol: a hold on an exit
    // charges; a hold next to salvage opens/loads. Formed orders are explicit.
    fn prepare_unit_orders(&mut self) {
        if self.environment.is_none(){return;}
        let mut groups=self.extraction_groups();
        let mut extraction=Vec::new();
        let mut loot=Vec::new();
        let mut containers=std::collections::BTreeSet::new();
        for unit in self.units.iter().filter(|u|self.pending_intents.contains_key(&u.team_id)){
            for group in &mut groups {group.retain(|id|*id!=unit.id);}
            groups.push(vec![unit.id]);
            let hold=self.pending_intents[&unit.team_id].unit_intents.iter().any(|a|match a {
                UnitIntent::Hold{unit_id}=>*unit_id==unit.id,
                UnitIntent::Move{unit_id,to_cell_id}=>*unit_id==unit.id&&*to_cell_id==pack_id(unit.pos.x,unit.pos.z),
            });
            let charge=hold&&self.unit_zone_at(unit,unit.pos).is_some();
            extraction.push(formation::ExtractionOrder{unit_ids:vec![unit.id],start:charge});
            if !hold||charge{continue;}
            if let Some((node,cell))=self.loot.iter().filter(|n|!n.claimed&&cube_distance(&n.pos,&unit.pos)<=1&&!containers.contains(&n.container_id))
                .find_map(|n|if n.progress<n.required {
                    (unit.inventory_used<unit.stats.inventory_slots||unit.cargo.iter().any(|i|i.module.is_none())).then_some((n,None))
                } else {Self::rival_cargo_slot(unit,n).map(|c|(n,Some(c)))}) {
                containers.insert(node.container_id);
                loot.push(formation::LootOrder{unit_id:unit.id,loot_id:node.id,cargo_cell:cell});
            }
        }
        groups.retain(|g|!g.is_empty());
        self.pending_extraction=Some((groups,extraction));
        self.loot_orders.extend(loot);
    }

    pub(crate) fn step_fleet_ai<R: Rng>(&mut self, rng: &mut R) -> TurnLog {
        self.resolve_turn_with_ai(rng)
    }

    pub(crate) fn config(&self) -> &SimConfig {
        &self.config
    }

    // Fill only unsubmitted teams using the common fleet controller.
    fn resolve_turn_with_ai<R: Rng>(&mut self, rng: &mut R) -> TurnLog {
        let mut ai_intent_meta = HashMap::<u32, IntentMeta>::new();
        for team in self.pending_intents.keys() { self.rival_fleets.remove(team); }
        let team_ids:Vec<_>=self.teams.iter().map(|team|team.view.id).collect();
        for other_team in team_ids {
            if !self.pending_intents.contains_key(&other_team) {
                self.ensure_fleet_brain(other_team);
                let (ai_intent, team_meta) = self.plan_rival_turn(rng,other_team);
                self.pending_intents.insert(other_team, ai_intent);
                ai_intent_meta.extend(team_meta);
            }
        }

         let intents = std::mem::take(&mut self.pending_intents);
        let mut intent_meta = self.intent_meta_from_submitted(&intents);
        intent_meta.extend(ai_intent_meta);
        self.executing_intents = Some(intents);
        self.executing_intent_meta = Some(intent_meta);
        let turn_log = self.tick(rng);
        self.executing_intents = None;
        self.executing_intent_meta = None;
        self.formation_moves.clear();
        turn_log
    }

    fn validate_intent(&self, team_id: TeamId, intent: &TeamTurnIntent) -> bool {
        let mut seen = HashMap::<u32, ()>::new();
        for action in &intent.unit_intents {
            let unit_id = match action {
                UnitIntent::Hold { unit_id } => *unit_id,
                UnitIntent::Move { unit_id, to_cell_id } => {
                    if self.grid.cell_index(*to_cell_id).is_none() {
                        return false;
                    }
                    *unit_id
                }
            };
            if seen.insert(unit_id, ()).is_some() {
                return false;
            }
            let Some(unit) = self.units.iter().find(|u| u.id == unit_id) else {
                return false;
            };
            if unit.team_id != team_id || unit.hp <= 0 {
                return false;
            }
            // Formed commands use the group pivot rather than the individual
            // anchor, and are validated by the formation route planner.
            if unit.stats.movement_range==0 && !self.formation_moves.iter().any(|m|m.unit_ids.contains(&unit_id)) {
                if let UnitIntent::Move{to_cell_id,..}=action {
                    if *to_cell_id!=pack_id(unit.pos.x,unit.pos.z){return false;}
                }
            }
        }
        true
    }

    fn action_for_unit(&self, team_id: TeamId, unit_id: u32) -> Option<UnitIntent> {
        self.executing_intents
            .as_ref()?
            .get(&team_id)?
            .unit_intents
            .iter()
            .find(|action| match action {
                UnitIntent::Hold { unit_id: id } | UnitIntent::Move { unit_id: id, .. } => {
                    *id == unit_id
                }
            })
            .cloned()
    }

    fn intent_meta_for_unit(&self, unit_id: u32) -> Option<IntentMeta> {
        self.executing_intent_meta
            .as_ref()?
            .get(&unit_id)
            .cloned()
    }

    fn intent_meta_from_submitted(
        &self,
        intents: &HashMap<TeamId, TeamTurnIntent>,
    ) -> HashMap<u32, IntentMeta> {
        let mut meta = HashMap::new();
        for intent in intents.values() {
            for action in &intent.unit_intents {
                match action {
                    UnitIntent::Hold { unit_id } => {
                        meta.insert(
                            *unit_id,
                            IntentMeta {
                                intent_kind: DecisionIntent::Wander,
                                reason: "intent hold".to_string(),
                                target: None,
                            },
                        );
                    }
                    UnitIntent::Move { unit_id, to_cell_id } => {
                        let target = self
                            .grid
                            .cell_index(*to_cell_id)
                            .map(|idx| self.grid.cells[idx].coord);
                        meta.insert(
                            *unit_id,
                            IntentMeta {
                                intent_kind: DecisionIntent::Advance,
                                reason: "intent move".to_string(),
                                target,
                            },
                        );
                    }
                }
            }
        }
        meta
    }

    fn spawn_defaults<R: Rng>(&mut self, rng: &mut R, rosters: &std::collections::BTreeMap<TeamId, &[DeploymentShip]>, groups:Option<&[u32]>,layout_seed:Option<u64>,campaign:bool) {
        self.spawn_exit_points(rng);
        let mut anchors: Vec<CubeCoord> = Vec::new();
        let team_spawns: Vec<(TeamId, usize)> = self
            .teams
            .iter()
            .map(|team| (team.view.id, team.unit_count.max(1)))
            .collect();
        // Pair spawn anchors and loot across roster configurations and economic
        // policies even when the number of ships in each roster changes.
        use rand::SeedableRng;
        let paired_anchors=layout_seed.map(|seed|{
            let mut anchor_rng=rand_chacha::ChaCha8Rng::seed_from_u64(seed^0x8f87_27d3_5612_095b);
            let mut planned=Vec::new();
            for _ in &team_spawns {planned.push(self.pick_team_anchor(&mut anchor_rng,&planned));}
            planned
        });
        for (team_idx, (team_id, unit_count)) in team_spawns.iter().enumerate() {
            let anchor = paired_anchors.as_ref().map_or_else(||self.pick_team_anchor(rng,&anchors),|a|a[team_idx]);
            anchors.push(anchor);
            let mut has_dread = false;
            let mut staged = Vec::new();
            let mut group_positions:std::collections::BTreeMap<u32,Vec<CubeCoord>>=std::collections::BTreeMap::new();
            for idx in 0..*unit_count {
                let mut archetype = random_archetype_for_team(*team_id, rng);
                if idx == *unit_count - 1 && !has_dread {
                    archetype = AiArchetype::Dreadnaught;
                }
                if archetype == AiArchetype::Dreadnaught {
                    has_dread = true;
                }
                let supplied = rosters.get(team_id).map(|r| &r[idx]);
                if let Some(ship) = supplied { archetype = ship.archetype; }
                let mut stats = unit_stats_for(archetype, self.config.visible_radius);
                let mut fitted = Vec::new();
                if let Some(ship) = supplied {
                    let b = equipment::bonuses(ship.modules.values());
                    fitted = ship.modules.iter().map(|(key,m)| (key.clone(), ModuleCargo { kind: m.kind, integrity: m.integrity, owned_id: Some(m.id) })).collect();
                    stats.hp_max += b.hp;
                    stats.scan_range += b.scan;
                    stats.inventory_slots += b.cargo;
                }
                if supplied.is_none() {
                    for (point,kind) in equipment::hardpoints(archetype).iter().filter_map(|p| p.stock_kind().map(|k|(p,k))) {
                        fitted.push((point.key.to_owned(), ModuleCargo { kind, integrity: 100, owned_id: None }));
                    }
                }
                if self.module_salvage && supplied.is_none() && *team_id != 0 && rng.gen_bool(0.35) {
                    let def = CATALOGUE[rng.gen_range(0..CATALOGUE.len())];
                    if let Some(point) = equipment::hardpoints(archetype).iter().find(|p| p.slot == def.slot && !fitted.iter().any(|(key,_)| key == p.key)) {
                        let kind=def.kind;
                        let module = OwnedModule { id: 0, kind, integrity: 100 };
                        let b = equipment::bonuses(std::iter::once(&module));
                        stats.hp_max += b.hp;
                        stats.scan_range += b.scan; stats.inventory_slots += b.cargo;
                        fitted.push((point.key.to_owned(), ModuleCargo { kind, integrity: 100, owned_id: None }));
                    }
                }
                stats.movement_range = equipment::movement_range(archetype, fitted.iter().map(|(_,m)| m.kind));
                let footprint = if campaign { Footprint::for_campaign_hull(archetype) } else { Footprint::default() };
                if campaign {
                    let mut unit = self.make_unit(*team_id, archetype, anchor, stats);
                    unit.set_hull_dimensions(archetype.hull_dimensions());
                    unit.fitted_modules = fitted;
                    if let Some(ship) = supplied { unit.hp = ship.hp.clamp(1, unit.stats.hp_max); }
                    staged.push(unit);
                    continue;
                }
                let blocked = self.movement_blockers(&[], BlockerKnowledge::Actual);
                let id=self.next_unit_id;
                let fits=|c:&CubeCoord| footprint.fits(&self.grid,*c,HexHeading::at_spawn(id,c),&blocked);
                let preferred = if idx == 0 {
                    anchor
                } else if team_idx == 0 {
                    if let Some(groups)=groups {
                        let members=group_positions.get(&groups[idx]);
                        let origin=members.and_then(|m|m.first()).unwrap_or(&anchor);
                        self.grid.cells.iter().map(|c|c.coord)
                             .filter(&fits)
                            .min_by_key(|c| (members.map_or(cube_distance(c,origin),|m|m.iter().map(|p|cube_distance(c,p)).min().unwrap_or(0)),cube_distance(c,origin),c.x,c.z))
                            .expect("deployment grid has room")
                    } else { self.random_empty_cell_for_unit(rng) }
                } else if groups.is_some() {
                    // Keep the original population, but deploy rivals as compact fleets.
                    let preference=self.random_far_empty_cell(rng,&anchor,2);
                    let members:Vec<_>=self.units.iter().filter(|u|u.team_id==*team_id).map(|u|u.pos).collect();
                    self.grid.cells.iter().map(|c|c.coord).filter(&fits)
                        .min_by_key(|c|(cube_distance(c,&anchor),members.iter().map(|p|cube_distance(c,p)).sum::<u32>(),cube_distance(c,&preference),c.x,c.z))
                        .expect("deployment grid has room")
                } else {
                    self.random_far_empty_cell(rng, &anchor, 2)
                };
                // Preplanned team anchors may lie at the edge or have become
                // occupied by an earlier fleet. Never commit an invalid hull.
                let pos = if fits(&preferred) { preferred } else {
                    self.grid.cells.iter().map(|c| c.coord).filter(&fits)
                        .min_by_key(|c| (cube_distance(c, &preferred), c.x, c.z))
                        .expect("deployment grid has room for hull")
                };
                if team_idx==0 {
                    if let Some(groups)=groups {group_positions.entry(groups[idx]).or_default().push(pos);}
                }
                self.spawn_unit(*team_id, archetype, pos, stats);
                let unit = self.units.last_mut().expect("spawned unit");
                unit.fitted_modules = fitted;
                if let Some(ship) = supplied { unit.hp = ship.hp.clamp(1, unit.stats.hp_max); }
            }
            if !staged.is_empty() {
                let mut partition = std::collections::BTreeMap::<u32, Vec<usize>>::new();
                for idx in 0..staged.len() {
                    let group = if *team_id == 0 { groups.map_or(0, |g| g[idx]) } else { 0 };
                    partition.entry(group).or_default().push(idx);
                }
                let mut blocked = self.movement_blockers(&[], BlockerKnowledge::Actual);
                for indices in partition.into_values() {
                    let members: Vec<_> = indices.iter().map(|&i| {
                        let u = &staged[i];
                        (u.id, u.hull_dimensions)
                    }).collect();
                    let heading = staged[indices[0]].heading;
                    let layout = formation_body::fit_deployment_layout(
                        &self.grid, &members, heading, anchor, &blocked
                    ).expect("deployment grid has room for compact formation");
                    for (id, pos) in layout {
                        let unit = staged.iter_mut().find(|u| u.id == id).unwrap();
                        unit.pos = pos;
                        unit.heading = heading;
                        blocked.extend(unit.occupied_cells());
                    }
                }
                self.units.extend(staged);
            }
        }

        let loot_count = if campaign { self.config.max_loot.div_ceil(3) } else { self.config.max_loot };
        if let Some(seed)=layout_seed {
            let mut loot_rng=rand_chacha::ChaCha8Rng::seed_from_u64(seed^0xdc11_6d4b_a0eb_33c1);
            for _ in 0..loot_count {
                let pos=self.random_cell(&mut loot_rng);
                let pos=if campaign { self.free_loot_spawn(pos) } else { Some(pos) };
                let Some(pos)=pos else {break;};
                self.spawn_loot(&mut loot_rng,pos,groups.is_some(),campaign);
            }
        } else {
            for _ in 0..loot_count {
                let pos = self.random_cell(rng);
                let pos=if campaign { self.free_loot_spawn(pos) } else { Some(pos) };
                let Some(pos)=pos else {break;};
                self.spawn_loot(rng, pos, groups.is_some(),campaign);
            }
        }
    }

    // Salvage cannot be generated inside a physical hull. Reuse the sampled
    // position where possible and use a stable nearest-cell fallback.
    fn free_loot_spawn(&self, preferred: CubeCoord) -> Option<CubeCoord> {
        if !self.is_occupied_by_unit(&preferred, None) { return Some(preferred); }
        self.grid.cells.iter().map(|c| c.coord)
            .filter(|c| !self.is_occupied_by_unit(c, None))
            .min_by_key(|c| (cube_distance(c, &preferred), c.x, c.z))
    }

    fn spawn_extraction_zones(&mut self, environment: DeploymentEnvironment, seed: u64) {
        let cells: Vec<_> = self.grid.cells.iter().map(|c| c.coord).collect();
        let blocked: Vec<_> = self.units.iter().flat_map(Unit::occupied_cells)
            .chain(self.loot.iter().map(|l|l.pos)).collect();
        let preferred = self.units.iter().find(|u|u.team_id==0).and_then(|unit|
            self.exits.iter().copied().filter(|c|!blocked.contains(c))
                .min_by_key(|c|cube_distance(&unit.pos,c)));
        let zones = environment::generate_zones(environment.kind, seed, self.grid.radius,
            self.config.exit_points_count, &cells, &blocked, preferred);
        self.exits = zones.iter().flatten().copied().collect();
        self.extraction_zones = zones.iter().enumerate().map(|(i, zone)|ExtractionZone {
            id: (i+1) as u32, cells: zone.iter().map(CellRef::from_coord).collect()
        }).collect();
        self.environment = Some(environment);
        for unit in &mut self.units {unit.stats.inventory_slots*=2;}
    }

    fn initialize_starting_beliefs<R: Rng>(&mut self, rng: &mut R) {
        // Seed beliefs immediately so turn 0 snapshot already reflects passive + visual intel.
        let mut ignored_events = Vec::new();
        self.apply_visual_scans(&mut ignored_events);
        self.apply_passive_scans(rng, &mut ignored_events);
    }

    fn spawn_unit(
        &mut self,
        team_id: TeamId,
        archetype: AiArchetype,
        pos: CubeCoord,
        stats: UnitStats,
    ) {
        let unit = self.make_unit(team_id, archetype, pos, stats);
        self.units.push(unit);
    }

    fn make_unit(&mut self, team_id: TeamId, archetype: AiArchetype, pos: CubeCoord, stats: UnitStats) -> Unit {
        let id = self.next_unit_id;
        self.next_unit_id += 1;
        Unit {
            id,
            team_id,
            archetype,
            pos,
            hull_dimensions: archetype.hull_dimensions(),
            footprint: Footprint::default(),
            heading: HexHeading::at_spawn(id, &pos),
            hp: stats.hp_max,
            inventory_used: 0,
            cargo:Vec::new(),
            fitted_modules: Vec::new(),
            module_cargo: Vec::new(),
            stats,
            active_scan_cd: 0,
        }
    }

    fn pick_team_anchor<R: Rng>(&self, rng: &mut R, existing: &[CubeCoord]) -> CubeCoord {
        if existing.is_empty() {
            return self.random_empty_cell_for_unit(rng);
        }
        let min_sep = (self.grid.radius / 2).max(3);
        for _ in 0..128 {
            let candidate = self.random_empty_cell_for_unit(rng);
            let far = existing
                .iter()
                .all(|anchor| cube_distance(anchor, &candidate) >= min_sep);
            if far {
                return candidate;
            }
        }
        self.random_empty_cell_for_unit(rng)
    }

    fn spawn_loot<R: Rng>(&mut self, rng: &mut R, pos: CubeCoord, formed:bool, campaign:bool) {
        let mut value = rng.gen_range(10..=60);
        if campaign { value *= 3; }
        let kind=if formed {
            match rng.gen_range(0..10) {0..=4=>LootKind::FloatingCargo,5..=7=>LootKind::SealedContainer,_=>LootKind::MilitaryCache}
        }else{LootKind::FloatingCargo};
        if formed {value=value*(kind.required()+1)/2;}
        let container=self.spawn_loot_with_value(pos, value);
        let node=self.loot.last_mut().unwrap();
        node.kind=kind;node.required=kind.required();
        let chance=if formed {match kind{LootKind::FloatingCargo=>0.10,LootKind::SealedContainer=>0.25,_=>0.50}}else{0.20};
        if self.module_salvage && rng.gen_bool(chance) {
            // Preserve the container's module chance; 10% of modules are upgrades.
            let module_kind = match rng.gen_range(0..20) {
                0 => equipment::ModuleKind::ImprovedWeapon,
                1 => equipment::ModuleKind::ImprovedPropulsion,
                2..=10 => equipment::ModuleKind::StockWeapon,
                _ => equipment::ModuleKind::StockEngine,
            };
            self.spawn_module(pos, ModuleCargo { kind:module_kind, integrity: 100, owned_id: None });
            let item=self.loot.last_mut().unwrap();
            item.container_id=container;
            item.kind=kind;item.required=kind.required();
        }
    }

    fn spawn_module(&mut self, pos: CubeCoord, module: ModuleCargo) {
        self.spawn_loot_with_value(pos, 0);
        let item=self.loot.last_mut().expect("spawned loot");
        item.module=Some(module);
        item.kind=LootKind::Wreck;item.required=LootKind::Wreck.required();
    }

    fn spawn_loot_with_value(&mut self, pos: CubeCoord, value: u32) -> u32 {
        let id = self.next_loot_id;
        self.next_loot_id += 1;
        self.loot.push(LootNode {
            id,
            pos,
            value,
            claimed: false,
            module: None,
            kind:LootKind::SealedContainer,
            container_id:id,
            progress:0,
            required:LootKind::SealedContainer.required(),
        });
        id
    }

    fn spawn_exit_points<R: Rng>(&mut self, rng: &mut R) {
        let mut edge_cells: Vec<CubeCoord> = self
            .grid
            .cells
            .iter()
            .filter(|cell| cell.coord.distance_from_origin() == self.grid.radius)
            .map(|cell| cell.coord)
            .collect();
        if edge_cells.is_empty() {
            return;
        }
        let desired = self.config.exit_points_count.max(1).min(edge_cells.len());
        self.exits.clear();
        while self.exits.len() < desired && !edge_cells.is_empty() {
            let idx = rng.gen_range(0..edge_cells.len());
            let candidate = edge_cells.swap_remove(idx);
            if self.exits.is_empty() {
                self.exits.push(candidate);
                continue;
            }
            let min_sep = ((self.grid.radius as f64) * 0.9).round() as u32;
            let far_enough = self
                .exits
                .iter()
                .all(|existing| cube_distance(existing, &candidate) >= min_sep.max(3));
            if far_enough || edge_cells.is_empty() {
                self.exits.push(candidate);
            }
        }
        if self.exits.len() < desired {
            for cell in self
                .grid
                .cells
                .iter()
                .filter(|cell| cell.coord.distance_from_origin() == self.grid.radius)
                .map(|cell| cell.coord)
            {
                if self.exits.len() >= desired {
                    break;
                }
                if !self.exits.contains(&cell) {
                    self.exits.push(cell);
                }
            }
        }
    }

    fn random_cell<R: Rng>(&self, rng: &mut R) -> CubeCoord {
        let idx = rng.gen_range(0..self.grid.cells.len());
        self.grid.cells[idx].coord
    }

    fn random_far_cell<R: Rng>(&self, rng: &mut R, from: &CubeCoord, min_dist: u32) -> CubeCoord {
        for _ in 0..50 {
            let candidate = self.random_cell(rng);
            if cube_distance(from, &candidate) >= min_dist {
                return candidate;
            }
        }
        self.random_cell(rng)
    }

    fn random_empty_cell_for_unit<R: Rng>(&self, rng: &mut R) -> CubeCoord {
        let free_cells: Vec<CubeCoord> = self
            .grid
            .cells
            .iter()
            .map(|cell| cell.coord)
            .filter(|coord| !self.is_occupied_by_unit(coord, None))
            .collect();
        if !free_cells.is_empty() {
            let idx = rng.gen_range(0..free_cells.len());
            return free_cells[idx];
        }

        for _ in 0..64 {
            let candidate = self.random_cell(rng);
            if !self.is_occupied_by_unit(&candidate, None) {
                return candidate;
            }
        }
        self.random_cell(rng)
    }

    fn random_far_empty_cell<R: Rng>(
        &self,
        rng: &mut R,
        from: &CubeCoord,
        min_dist: u32,
    ) -> CubeCoord {
        for _ in 0..64 {
            let candidate = self.random_far_cell(rng, from, min_dist);
            if !self.is_occupied_by_unit(&candidate, None) {
                return candidate;
            }
        }
        self.random_far_cell(rng, from, min_dist)
    }

    fn is_occupied_by_unit(&self, coord: &CubeCoord, except_unit_id: Option<u32>) -> bool {
        self.units
            .iter()
            .any(|unit| unit.hp > 0 && Some(unit.id) != except_unit_id && unit.occupies(*coord))
    }

    pub fn tick<R: Rng>(&mut self, rng: &mut R) -> TurnLog {
        self.turn += 1;
        self.revision += 1;
        let mut events = vec![SimEvent::TurnStart { turn: self.turn }];

        self.decay_beliefs();
        if self.environment.is_none() {
            self.apply_visual_scans(&mut events);
            self.apply_passive_scans(rng, &mut events);
            self.apply_active_scans(rng, &mut events);
        }

        let extraction=if let Some((groups,orders))=self.pending_extraction.take() {
            self.extraction_groups=groups;
            orders
        } else {Vec::new()};
        // AI fleet membership is independent of the player's grouping commands.
        if !self.rival_fleets.is_empty() {
            let mut groups=self.extraction_groups.clone();
            groups.retain(|g|g.iter().any(|id|self.units.iter().any(|u|u.id==*id&&!self.rival_fleets.contains_key(&u.team_id))));
            for team in self.rival_fleets.keys(){
                let ids:Vec<_>=self.units.iter().filter(|u|u.team_id==*team&&u.hp>0).map(|u|u.id).collect();
                if !ids.is_empty(){groups.push(ids);}
            }
            self.extraction_groups=groups;
        }
        // Regrouping invalidates only bodies whose membership changed.
        let partitions:std::collections::BTreeSet<_>=self.extraction_groups().into_iter().map(|mut ids|{ids.sort_unstable();ids}).collect();
        self.formation_bodies.retain(|ids,_|partitions.contains(ids));
        self.begin_extraction_turn(extraction);
        self.move_units(rng, &mut events);
        self.resolve_combat(rng, &mut events);
        if self.module_salvage { self.drop_destroyed_modules(rng, &events); }
        self.remove_destroyed_units();
        if self.environment.is_some(){self.resolve_deliberate_loot(&mut events);}else{self.resolve_loot(&mut events);}
        if self.environment.is_some() {self.resolve_charging(rng,&mut events);}
        else {self.resolve_exits(&mut events);}
        self.retain_live_bodies();

        if self.environment.is_some() {
            self.apply_visual_scans(&mut events);
            self.apply_passive_scans(rng, &mut events);
            self.apply_active_scans(rng, &mut events);
            self.update_contact_memory();
        }
        self.build_turn_log(events)
    }

    fn build_turn_log(&self, events: Vec<SimEvent>) -> TurnLog {
        let units = self
            .units
            .iter()
            .map(|unit| {
                UnitView {
                    id: unit.id,
                    team_id: unit.team_id,
                    archetype: unit.archetype,
                    hull_dimensions: unit.hull_dimensions,
                    hp: unit.hp,
                    hp_max: unit.stats.hp_max,
                    pos: CellRef::from_coord(&unit.pos),
                    occupied_cells: unit.footprint.is_extended().then(|| unit.occupied_cells().map(|p| CellRef::from_coord(&p)).collect()),
                    heading: unit.heading,
                    attack_range: unit.attack_range(),
                    attack_damage: unit.attack_damage(),
                    loadout: unit.fitted_modules.iter().map(|(key,m)|(key.clone(),m.kind)).collect(),
                    movement_range: unit.stats.movement_range,
                    inventory_slots: unit.stats.inventory_slots,
                    cargo:if self.environment.is_none()||unit.team_id==0 {unit.cargo.clone()}else{Vec::new()},
                    inventory_used: unit.inventory_used,
                    visible_radius: unit.stats.scan_range,
                    has_active_scan: unit.stats.has_active_scan,
                    preferred_target: if unit.team_id==0 {self.preferred_targets.get(&unit.id).copied()}else{None},
                }
            })
            .collect();
        let loot = self
            .loot
            .iter()
            .filter(|node| self.environment.is_none() || ((self.god_mode || self.is_directly_visible(0,node.pos)) &&
                (node.progress>=node.required || node.id==node.container_id)))
            .map(|node| {
                let revealed=self.environment.is_none()||node.progress>=node.required;
                LootView {
                id: node.id,
                pos: CellRef::from_coord(&node.pos),
                value: if revealed{node.value}else{0},
                claimed: node.claimed,
                kind:node.kind,
                container_id:node.container_id,
                progress:node.progress,
                required:node.required,
                size:if revealed {if node.module.is_some(){2}else{1}}else{0},
                module:if revealed{node.module}else{None},
            }})
            .collect();
        let beliefs = self.belief_views();
        let exits = self
            .exits
            .iter()
            .enumerate()
            .map(|(idx, pos)| ExitPointView {
                id: (idx + 1) as u32,
                pos: CellRef::from_coord(pos),
            })
            .collect();

        TurnLog {
            last_contacts: self.last_contacts.values().filter(|c| {
                !self.units.iter().any(|u|u.id==c.unit_id && self.is_directly_visible(0,u.pos))
            }).cloned().collect(),
            turn: self.turn,
            events,
            units,
            loot,
            beliefs,
            teams: self.teams.iter().map(|team| team.view.clone()).collect(),
            exits,
            environment: self.environment.clone(),
            extraction_zones: self.extraction_zones.clone(),
            extraction_status: self.extraction_status(),
            grid_radius: self.config.grid_radius,
            manoeuvre_radius: (self.grid.clearance_radius > self.grid.radius).then_some(self.grid.clearance_radius),
        }
    }

    fn decay_beliefs(&mut self) {
        let rate = self.config.belief_decay_rate.clamp(0.0, 1.0);
        for team_id in self.teams.iter().map(|team| team.view.id) {
            for belief in &mut self.knowledge[team_id as usize].beliefs {
                if let Some(energy) = &mut belief.energy {
                    energy.intensity *= energy.retention;
                    if energy.intensity < 0.05 {
                        belief.energy = None;
                    }
                }
                belief.enemy = decay_toward_prior(belief.enemy, BASE_ENEMY_PRIOR, rate);
                belief.loot = decay_toward_prior(belief.loot, BASE_LOOT_PRIOR, rate);
                if let Some(contact) = &mut belief.mass {
                    contact.observation.confidence *= 1.0 - rate;
                    if contact.observation.confidence < 0.05 {
                        belief.mass = None;
                    }
                }
            }
        }
    }

    fn apply_visual_scans(&mut self, events: &mut Vec<SimEvent>) {
        let team_ids: Vec<TeamId> = self.teams.iter().map(|team| team.view.id).collect();
        for team_id in team_ids {
            let updates = self.scan_team_visual(team_id);
            if !updates.is_empty() {
                events.push(SimEvent::ScanResult {
                    team_id,
                    mode: ScanMode::Visual,
                    updates,
                });
            }
        }
    }

    fn apply_passive_scans<R: Rng>(&mut self, rng: &mut R, events: &mut Vec<SimEvent>) {
        let team_ids: Vec<TeamId> = self.teams.iter().map(|team| team.view.id).collect();
        for team_id in team_ids {
            let updates = self.scan_team_with_rng(team_id, ScanMode::Passive, None, rng);
            if !updates.is_empty() {
                events.push(SimEvent::ScanResult {
                    team_id,
                    mode: ScanMode::Passive,
                    updates,
                });
            }
        }
    }

    fn apply_active_scans<R: Rng>(&mut self, rng: &mut R, events: &mut Vec<SimEvent>) {
        let units = self.units.clone();
        for unit in units {
            if unit.hp <= 0 || unit.active_scan_cd > 0 || !unit.stats.has_active_scan {
                continue;
            }
            // Explicitly controlled ships scan on cooldown; fleet controllers
            // may choose to delay emissions according to their objective.
            if self.rival_fleets.contains_key(&unit.team_id) {
                if !self.rival_scan_ready(&unit){continue;}
                self.record_rival_scan(unit.team_id);
            }

            let center = CellRef::from_coord(&unit.pos);
            events.push(SimEvent::ActiveScanPing {
                unit_id: unit.id,
                center,
            });

            let updates = self.scan_team_with_rng(unit.team_id, ScanMode::Active, Some(unit.id), rng);
            if !updates.is_empty() {
                events.push(SimEvent::ScanResult {
                    team_id: unit.team_id,
                    mode: ScanMode::Active,
                    updates,
                });
            }

            self.reveal_active_scan(&unit, events);
            if let Some(real_unit) = self.units.iter_mut().find(|u| u.id == unit.id) {
                real_unit.active_scan_cd = self.config.active_cooldown;
            }
        }

        for unit in self.units.iter_mut() {
            if unit.active_scan_cd > 0 {
                unit.active_scan_cd -= 1;
            }
        }
    }

    fn sensor_distance(&self, a: &CubeCoord, b: &CubeCoord) -> f64 {
        if self.environment.is_some() {
            spatial_distance(a, b)
        } else {
            travel_distance(a, b)
        }
    }

    fn is_directly_visible(&self, team_id: TeamId, pos: CubeCoord) -> bool {
        self.units.iter().any(|u| u.team_id == team_id && u.hp > 0
            && self.sensor_distance(&u.pos, &pos) <= f64::from(u.stats.scan_range))
    }

    fn update_contact_memory(&mut self) {
        if self.environment.is_none(){return;}
        self.last_contacts.retain(|_,c|self.turn.saturating_sub(c.seen_turn)<=4);
        for u in &self.units {
            if u.team_id!=0&&u.hp>0&&self.is_directly_visible(0,u.pos){
                self.last_contacts.insert(u.id,LastContact{unit_id:u.id,team_id:u.team_id,pos:CellRef::from_coord(&u.pos),heading:u.heading,seen_turn:self.turn});
            }
        }
    }

    fn scan_team_visual(&mut self, team_id: TeamId) -> Vec<BeliefUpdate> {
        let mut updates = Vec::new();
        let team_units: Vec<&Unit> = self
            .units
            .iter()
            .filter(|u| u.team_id == team_id && u.hp > 0)
            .collect();
        // Even an eliminated team must invalidate its former visual coverage.
        let mut current = std::collections::HashSet::new();
        for cell in &self.grid.cells {
            let distance = team_units
                .iter()
                .map(|unit| travel_distance(&unit.pos, &cell.coord))
                .min_by(f64::total_cmp)
                .unwrap_or(0.0);
            let visible = if self.environment.is_some() {
                team_units.iter().any(|u|self.sensor_distance(&u.pos,&cell.coord)<=f64::from(u.stats.scan_range))
            } else {!team_units.is_empty() && distance<=f64::from(self.config.visible_radius)};
            if !visible {
                continue;
            }

            if self.environment.is_some(){current.insert(cell.id);}
            let (has_enemy, has_loot) = self.cell_truth(cell.coord, team_id);
            let enemy_prob = if has_enemy { 1.0 } else { 0.0 };
            let loot_prob = if has_loot { 1.0 } else { 0.0 };

            let idx = self.grid.cell_index(cell.id).unwrap();
            let belief = &mut self.knowledge[team_id as usize].beliefs[idx];
            // Direct visibility supersedes the uncertain sensor contact.
            belief.mass = None;
            update_belief(belief, enemy_prob, loot_prob, &mut updates, cell.id);
        }

        if self.environment.is_some(){
            if let Some(old)=self.visual_cells.insert(team_id,current.clone()){
                let mut departed:Vec<_>=old.difference(&current).copied().collect();
                departed.sort_unstable();
                for id in &departed{
                    let idx=self.grid.cell_index(*id).unwrap();
                    let belief=&mut self.knowledge[team_id as usize].beliefs[idx];
                    update_belief(belief,BASE_ENEMY_PRIOR,BASE_LOOT_PRIOR,&mut updates,*id);
                }
            }
        }
        updates
    }

    fn scan_team_with_rng<R: Rng>(
        &mut self,
        team_id: TeamId,
        mode: ScanMode,
        scanner: Option<u32>,
        rng: &mut R,
    ) -> Vec<BeliefUpdate> {
        let mut updates = Vec::new();
        let team_units: Vec<&Unit> = self
            .units
            .iter()
            .filter(|u| u.team_id == team_id && u.hp > 0)
            .collect();
        if team_units.is_empty() {
            return updates;
        }

        for cell in &self.grid.cells {
            let mut distance = team_units
                .iter()
                .map(|unit| travel_distance(&unit.pos, &cell.coord))
                .min_by(f64::total_cmp)
                .unwrap_or(0.0);
            if self.environment.is_some(){
                if team_units.iter().any(|u|self.sensor_distance(&u.pos,&cell.coord)<=f64::from(u.stats.scan_range)){continue;}
                let extension=if mode==ScanMode::Active{10}else{5};
                let Some(d)=team_units.iter().filter(|u|scanner.map_or(true,|id|u.id==id))
                    .filter_map(|u| {
                        let d=self.sensor_distance(&u.pos,&cell.coord);
                        (d<=f64::from(u.stats.scan_range+extension)).then_some(d)
                    }).min_by(f64::total_cmp) else {continue;};
                distance=d;
            } else if distance <= f64::from(self.config.visible_radius) {continue;}

            let (has_enemy, has_loot) = self.cell_truth(cell.coord, team_id);
            let (p_detect, mut p_false) = self.scan_params(mode, distance);
            // Campaign contacts must originate from real objects. Missed detections
            // and the existing belief cap/decay still preserve uncertainty.
            if self.environment.is_some(){p_false=0.0;}
            let mass: u32 = if self.environment.is_some() && has_enemy {
                self.units.iter()
                    .filter(|u| u.team_id != team_id && u.hp > 0 && u.pos == cell.coord)
                    .map(|u| equipment::hull_mass(u.archetype)
                        + u.fitted_modules.iter().map(|(_, m)| m.kind.definition().mass).sum::<u32>())
                    .sum()
            } else { 0 };
            let enemy_detect = if mass > 0 {
                // A scout-sized mass retains the baseline detection probability.
                // Independent scout-equivalent contributions saturate smoothly.
                (1.0 - (1.0 - p_detect).powf(f64::from(mass) / 18.0)).min(0.95)
            } else { p_detect };
            let enemy_hit = sample_detection(rng, has_enemy, enemy_detect, p_false);
            let loot_hit = sample_detection(rng, has_loot, p_detect, p_false);

            let idx = self.grid.cell_index(cell.id).unwrap();
            let belief = &mut self.knowledge[team_id as usize].beliefs[idx];
            let new_enemy = bayes_update(belief.enemy, enemy_hit, enemy_detect, p_false);
            let new_loot = bayes_update(belief.loot, loot_hit, p_detect, p_false);
            let cap=if self.environment.is_some(){0.95}else{1.0};
            if self.environment.is_some() {
                // Only successful observations contribute to the measured mass.
                // Loose salvage uses one mass unit until it has authored mass.
                let cargo_mass: u32 = if loot_hit {
                    self.loot.iter()
                        .filter(|node| !node.claimed && node.pos == cell.coord)
                        .map(|node| node.module.map_or(1, |module| module.kind.definition().mass))
                        .sum()
                } else { 0 };
                let observed_mass = if enemy_hit { mass } else { 0 } + cargo_mass;
                if observed_mass > 0 {
                    let confidence = if enemy_hit && mass > 0 { enemy_detect } else { p_detect };
                    belief.mass = Some(MassBelief {
                        observation: Observation { confidence, observed_turn: self.turn },
                        magnitude: f64::from(observed_mass),
                    });
                } else if let Some(contact) = &mut belief.mass {
                    contact.observation.confidence *= 1.0 - p_detect;
                }
            }
            update_belief(belief, new_enemy.min(cap), new_loot.min(cap), &mut updates, cell.id);
        }

        updates
    }

    // Emissions are observed independently of mass, only by teams within sensor reach.
    fn observe_energy(&mut self, source: &Unit, intensity: f64, retention: f64, minimum_scale: f64) {
        if self.environment.is_none() { return; }
        let Some(idx) = self.grid.cell_index(pack_id(source.pos.x, source.pos.z)) else { return; };
        for team_id in self.teams.iter().map(|team| team.view.id) {
            if team_id == source.team_id { continue; }
            let received = self.units.iter()
                .filter(|u| u.team_id == team_id && u.hp > 0)
                .filter_map(|u| {
                    let distance = self.sensor_distance(&u.pos, &source.pos);
                    let scale = f64::from(u.stats.scan_range).max(1.0).max(minimum_scale);
                    let received = received_energy(intensity, distance, scale);
                    Some(received)
                })
                .fold(0.0_f64, f64::max);
            if received < 0.05 { continue; }
            let belief = &mut self.knowledge[team_id as usize].beliefs[idx];
            let previous = belief.energy.as_ref().filter(|e| e.observation.observed_turn == self.turn);
            let intensity = received + previous.map_or(0.0, |e| e.intensity);
            let confidence = (intensity / (1.0 + intensity)).min(0.95);
            belief.energy = Some(EnergyBelief {
                observation: Observation { confidence, observed_turn: self.turn },
                intensity,
                retention: previous.map_or(retention, |e| e.retention.max(retention)),
            });
        }
    }

    fn reveal_active_scan(&mut self, scanner: &Unit, events: &mut Vec<SimEvent>) {
        self.observe_energy(scanner, 8.0, 0.10, 0.0);
        let center_id = pack_id(scanner.pos.x, scanner.pos.z);
        for team_id in self.teams.iter().map(|team| team.view.id) {
            if team_id == scanner.team_id || (self.environment.is_some()
                && self.is_directly_visible(team_id, scanner.pos)) {
                continue;
            }
            let team_has_living_unit = self
                .units
                .iter()
                .any(|unit| unit.team_id == team_id && unit.hp > 0 && (self.environment.is_none() || self.sensor_distance(&unit.pos,&scanner.pos)<=f64::from(unit.stats.scan_range+10)));
            if !team_has_living_unit {
                continue;
            }
            if let Some(idx) = self.grid.cell_index(center_id) {
                let belief = &mut self.knowledge[team_id as usize].beliefs[idx];
                let enemy_prob = 0.85;
                let loot_prob = belief.loot;
                let mut updates = Vec::new();
                update_belief(belief, enemy_prob, loot_prob, &mut updates, center_id);
                if !updates.is_empty() {
                    events.push(SimEvent::ScanResult {
                        team_id,
                        mode: ScanMode::Active,
                        updates,
                    });
                }
            }
        }
    }

    fn scan_params(&self, mode: ScanMode, dist: f64) -> (f64, f64) {
        let strength = match mode {
            ScanMode::Active => self.config.active_strength,
            _ => self.config.passive_strength,
        };
        let falloff = (-dist / self.config.passive_decay).exp();
        let mut p_detect = strength * falloff;
        if p_detect < 0.05 {
            p_detect = 0.05;
        }
        if p_detect > 0.95 {
            p_detect = 0.95;
        }
        let mut p_false = 0.02 + (1.0 - p_detect) * 0.12;
        if p_false > 0.25 {
            p_false = 0.25;
        }
        (p_detect, p_false)
    }

    fn cell_truth(&self, coord: CubeCoord, team_id: TeamId) -> (bool, bool) {
        let enemy_present = self
            .units
            .iter()
            .any(|unit| unit.team_id != team_id && unit.pos == coord && unit.hp > 0);
        let loot_present = self
            .loot
            .iter()
            .any(|loot| !loot.claimed && loot.pos == coord);
        (enemy_present, loot_present)
    }

    fn body_for_members(&self,members:&[&Unit],blocked:&std::collections::HashSet<CubeCoord>)->Result<formation_body::FormationBody,&'static str>{
        let mut ids:Vec<_>=members.iter().map(|u|u.id).collect();
        ids.sort_unstable();
        if let Some(body)=self.formation_bodies.get(&ids).filter(|b|b.matches_members(members)){
            // A preview clones only the pose and an Arc to immutable geometry.
            if !body.fits(&self.grid,body.pose(),blocked){return Err("formation origin blocked");}
            return Ok(body.clone());
        }
        formation_body::FormationBody::join(&self.grid,members,blocked)
    }

    pub(crate) fn formation_origin(&self,ids:&[u32])->Option<CellRef>{
        let mut key=ids.to_vec();key.sort_unstable();
        let members:Vec<_>=self.units.iter().filter(|u|u.hp>0&&key.contains(&u.id)).collect();
        if members.len()!=key.len()||members.is_empty(){return None;}
        if let Some(body)=self.formation_bodies.get(&key).filter(|b|b.matches_members(&members)){
            return Some(CellRef::from_coord(&body.pose().anchor()));
        }
        // Use the same alignment and physical pivot as route construction.
        {
            let blocked=self.movement_blockers(&key,BlockerKnowledge::Preview(members[0].team_id));
            return self.body_for_members(&members,&blocked).ok()
                .map(|body|CellRef::from_coord(&body.pose().anchor()));
        }
    }

    // Attrition changes geometry but must not move the surviving formation.
    fn retain_live_bodies(&mut self){
        let live:std::collections::HashSet<_>=self.units.iter().filter(|u|u.hp>0).map(|u|u.id).collect();
        for (mut ids,mut body) in std::mem::take(&mut self.formation_bodies){
            let old_len=ids.len();ids.retain(|id|live.contains(id));
            if ids.is_empty(){continue;}
            if ids.len()!=old_len{body.retain_members(&live);}
            self.formation_bodies.insert(ids,body);
        }
    }

    // Route all explicit campaign orders (including singletons) through the
    // same knowledge-limited planner used by the client preview.
    fn move_formations(&mut self,events:&mut Vec<SimEvent>)->std::collections::BTreeSet<u32> {
        let mut moved=std::collections::BTreeSet::new();
        let mut orders=self.formation_moves.clone();
        orders.sort_by_key(|m|m.unit_ids.iter().copied().min().unwrap_or(0));
        // Plan against the common pre-movement state, so earlier formations
        // cannot silently alter the route shown for later ones.
        let plans:Vec<_>=orders.iter().map(|order|{
            let team=self.units.iter().find(|u|order.unit_ids.contains(&u.id))?.team_id;
            self.preview_route_for_team(&RouteRequest{arrival_heading:order.arrival_heading,unit_ids:order.unit_ids.clone(),targets:vec![order.to_cell_id]},team).ok()
        }).collect();
        for (order,plan) in orders.into_iter().zip(plans) {
            let Some(target_idx)=self.grid.cell_index(order.to_cell_id) else {continue;};
            let target=self.grid.cells[target_idx].coord;
            let members:Vec<_>=self.units.iter().enumerate().filter(|(_,u)|order.unit_ids.contains(&u.id)&&u.hp>0).map(|(i,_)|i).collect();
            if members.len()!=order.unit_ids.len(){continue;}
            moved.extend(order.unit_ids.iter().copied());
            let budget=members.iter().map(|&i|self.units[i].stats.movement_range).min().unwrap_or(0);
            for &i in &members {
                let meta=self.intent_meta_for_unit(self.units[i].id);
                events.push(SimEvent::UnitDecision{unit_id:self.units[i].id,intent:meta.as_ref().map_or(DecisionIntent::Advance,|m|m.intent_kind),reason:meta.map_or_else(||"formation move".to_string(),|m|m.reason),target:Some(CellRef::from_coord(&target))});
            }
            if budget==0{continue;}
            {
                let blocked=self.movement_blockers(&order.unit_ids,BlockerKnowledge::Actual);
                let known=self.movement_blockers(&order.unit_ids,BlockerKnowledge::Preview(self.units[members[0]].team_id));
                let refs:Vec<_>=members.iter().map(|&i|&self.units[i]).collect();
                let Ok(mut body)=self.body_for_members(&refs,&known) else {continue;};
                if !body.fits(&self.grid,body.pose(),&blocked){continue;}
                let Some(route)=plan.and_then(|p|p.legs.into_iter().next()).and_then(|leg|leg.steps) else {continue;};
                let mut advanced=false;
                for step in route.into_iter().take(movement_steps(budget)) {
                    let Some(heading)=step.heading else {break;};
                    let anchor=CubeCoord::new(step.cell.q,-step.cell.q-step.cell.r,step.cell.r);
                    let next=formation_body::BodyPose::at(anchor,heading);
                    let from_pose=body.pose();
                    let assemble=members.iter().any(|&i|self.units[i].heading!=from_pose.heading);
                    if !body.advance(&self.grid,next,&blocked){break;}
                    advanced=true;
                    let motion=FormationMotion{pivot_from:CellRef::from_coord(&from_pose.anchor()),pivot_to:CellRef::from_coord(&next.anchor()),aligned_heading:from_pose.heading,assemble};
                    for (id,at,_) in body.member_cells(next) {
                        let unit=self.units.iter_mut().find(|u|u.id==id).unwrap();
                        let from=unit.pos;let from_heading=unit.heading;
                        unit.pos=at;unit.heading=next.heading;
                        events.push(SimEvent::UnitMoved{unit_id:id,from:CellRef::from_coord(&from),to:CellRef::from_coord(&at),from_heading,to_heading:next.heading,movement_range:unit.stats.movement_range,formation_motion:Some(motion.clone())});
                    }
                }
                if advanced{
                    let mut ids=order.unit_ids.clone();ids.sort_unstable();
                    self.formation_bodies.insert(ids,body);
                }
                continue;
            }

        }
        moved
    }

    fn move_units<R: Rng>(&mut self, _rng: &mut R, events: &mut Vec<SimEvent>) {
        // Explicit unit movement is a singleton formation, not a second pathfinder.
        let already_ordered:std::collections::BTreeSet<_>=self.formation_moves.iter().flat_map(|m|m.unit_ids.iter().copied()).collect();
        for unit in &self.units {
            if unit.hp>0 && !already_ordered.contains(&unit.id) {
                if let Some(UnitIntent::Move{to_cell_id,..})=self.action_for_unit(unit.team_id,unit.id) {
                    self.formation_moves.push(FormationMove{arrival_heading:None,unit_ids:vec![unit.id],to_cell_id});
                }
            }
        }
        let moved=self.move_formations(events);
        for unit in &self.units {
            if unit.hp<=0 || moved.contains(&unit.id) {continue;}
            let meta=self.intent_meta_for_unit(unit.id);
            events.push(SimEvent::UnitDecision{
                unit_id:unit.id, intent:meta.as_ref().map_or(DecisionIntent::Wander,|m|m.intent_kind),
                reason:meta.as_ref().map_or_else(||"intent hold".into(),|m|m.reason.clone()),
                target:meta.and_then(|m|m.target).map(|p|CellRef::from_coord(&p)),
            });
        }
    }

    // The faction contact view is the sole input to deliberate target selection.
    // Rebuild after each shot so a destroyed observer cannot reveal later targets.
    fn detected_hostiles(&self, team: TeamId) -> impl Iterator<Item = &Unit> + '_ {
        self.units.iter().filter(move |u| u.team_id != team && u.hp > 0
            && self.is_directly_visible(team, u.pos))
    }

    fn resolve_combat<R: Rng>(&mut self, rng: &mut R, events: &mut Vec<SimEvent>) {
        let attackers = self.units.clone();
        for attacker in attackers {
            if attacker.hp <= 0 {
                continue;
            }
            let fitted: Vec<_> = equipment::fitted_weapons(attacker.archetype,
                attacker.fitted_modules.iter().map(|(key, module)| (key.as_str(), module.kind))).collect();
            let mut shots = Vec::new();
            for mount in fitted {
                for _ in 0..mount.statistics.shots_per_turn {
                    shots.push((mount, mount.damage, mount.statistics.maximum_range.ceil() as u32));
                }
            }
            for (mount, base_damage, range) in shots {
            let accuracy_at = |pos: &CubeCoord| mount.target_accuracy(&attacker.pos, attacker.heading, pos);
            let target = combat_targeting::acquire(
                self.detected_hostiles(attacker.team_id).map(|u| (u.id, u.pos)),
                accuracy_at,
                self.preferred_targets.get(&attacker.id).copied(),
            );
            if let Some((target_id, target_pos)) = target {
                self.observe_energy(&attacker, f64::from(base_damage), 0.25, 48.0);
                let hit = rng.gen_bool(accuracy_at(&target_pos));
                let protected = self.god_mode && self.units.iter().any(|u| u.id == target_id && u.team_id == 0);
                let damage = if hit && !protected { base_damage } else { 0 };
                events.push(SimEvent::Attack {
                    attacker_id: attacker.id,
                    target_id,
                    attacker_pos: CellRef::from_coord(&attacker.pos),
                    attacker_heading: attacker.heading,
                    target_pos: CellRef::from_coord(&target_pos),
                    weapon_type: match mount.kind {
                        equipment::ModuleKind::StockWeapon => WeaponType::PulseLaser,
                        equipment::ModuleKind::ImprovedWeapon => WeaponType::Railgun,
                        _ => unreachable!("fitted weapon must be a weapon module"),
                    },
                    firing_hardpoint: Some(mount.socket.to_owned()),
                    weapon_range: range,
                    base_damage,
                    hit,
                    damage,
                });
                if hit {
                    if let Some(real_target) = self.units.iter_mut().find(|u| u.id == target_id) {
                        real_target.hp -= damage;
                        if real_target.hp <= 0 {
                            events.push(SimEvent::UnitDestroyed { unit_id: target_id });
                            let drop_value =
                                (real_target.stats.hp_max.max(4) as u32) + rng.gen_range(4..=14);
                            let drop_pos = real_target.pos;
                            if self.is_directly_visible(0,drop_pos){
                                self.preferred_targets.retain(|_,target|*target!=target_id);
                            }
                            if let Some(brain) = self.rival_fleets.get_mut(&attacker.team_id) {
                                brain.has_kill = true;
                            }
                            let loot_id = self.spawn_loot_with_value(drop_pos, drop_value);
                            let node=self.loot.last_mut().unwrap();node.kind=LootKind::Wreck;node.required=LootKind::Wreck.required();
                            events.push(SimEvent::LootDropped {
                                unit_id: target_id,
                                loot_id,
                                value: if self.environment.is_some(){0}else{drop_value},
                                pos: CellRef::from_coord(&drop_pos),
                            });
                        }
                    }
                }
            }
            }
        }
    }

    fn drop_destroyed_modules<R: Rng>(&mut self, rng: &mut R, events: &[SimEvent]) {
        let mut drops = Vec::new();
        for unit in self.units.iter().filter(|u| u.hp <= 0) {
            let mut modules:Vec<_>=unit.fitted_modules.iter().map(|(_,m)|(*m,false)).collect();
            if self.environment.is_some() {
                let protected=matches!(unit.archetype,AiArchetype::Dreadnaught | AiArchetype::Capital);
                let protected_start=unit.stats.inventory_slots.saturating_sub(2);
                modules.extend(unit.cargo.iter().filter_map(|i|i.module.map(|m|(m,protected&&i.cell>=protected_start))));
            }else{
                modules.extend(unit.module_cargo.iter().map(|m|(*m,false)));
            }
            for (module,protected) in modules {
                // A reinforced bay improves recoverability, never guarantees
                // survival or banks equipment before its carrier extracts.
                if rng.gen_bool(if protected{0.90}else{0.65}) {
                    let container=events.iter().find_map(|event|match event {
                        SimEvent::LootDropped{unit_id,loot_id,..} if *unit_id==unit.id=>Some(*loot_id),
                        _=>None,
                    });
                    drops.push((unit.pos,module,container));
                }
            }
        }
        for (pos, module, container) in drops {
            self.spawn_module(pos, module);
            if let Some(container)=container {
                self.loot.last_mut().unwrap().container_id=container;
            }
        }
    }

    // Legacy simulation retains automatic collection.
    fn recover_loot_at_position(unit: &mut Unit, loot_nodes: &mut [LootNode], events: &mut Vec<SimEvent>) {
        if unit.hp <= 0 { return; }
        for loot in loot_nodes {
            if unit.inventory_used >= unit.stats.inventory_slots { break; }
            if loot.claimed || loot.pos != unit.pos { continue; }

            loot.claimed = true;
            unit.inventory_used += 1;
            if let Some(module) = loot.module {
                unit.module_cargo.push(module);
                events.push(SimEvent::ModuleRecovered { unit_id: unit.id, loot_id: loot.id, module });
            } else {
                events.push(SimEvent::LootRecovered {
                    unit_id: unit.id,
                    loot_id: loot.id,
                    value: loot.value,
                });
            }
        }
    }

    fn remove_cargo(unit:&mut Unit,id:u32)->Option<CargoItem> {
        let index=unit.cargo.iter().position(|i|i.loot_id==id)?;
        let item=unit.cargo.remove(index);
        unit.inventory_used-=item.size;
        if let Some(module)=item.module {
            let index=unit.module_cargo.iter().position(|m|*m==module).expect("carried module");
            unit.module_cargo.remove(index);
        }
        Some(item)
    }

    // Placement has already been validated, so inserting or merging cannot fail.
    fn place_cargo(unit:&mut Unit,mut item:CargoItem,cell:u32,stack:Option<u32>) {
        if let Some(id)=stack {
            let target=unit.cargo.iter_mut().find(|i|i.loot_id==id).expect("validated credit stack");
            target.value=target.value.checked_add(item.value).expect("validated credit total");
        }else{
            item.cell=cell;
            unit.inventory_used+=item.size;
            if let Some(module)=item.module{unit.module_cargo.push(module);}
            unit.cargo.push(item);
        }
    }

    // Callers validate group reach before allocating cargo to a specific hold.
    fn take_cargo(unit:&mut Unit,node:&mut LootNode,cell:u32,events:&mut Vec<SimEvent>)->Result<(),&'static str>{
        if node.claimed||node.progress<node.required{return Err("salvage is not open or already taken");}
        let size=if node.module.is_some(){2}else{1};
        let item=CargoItem{loot_id:node.id,cell,size,value:node.value,module:node.module};
        let stack=cargo_destination(unit.stats.inventory_slots,&unit.cargo,&item,cell)?;
        node.claimed=true;
        Self::place_cargo(unit,item,cell,stack);
        if let Some(module)=node.module{
            events.push(SimEvent::ModuleRecovered{unit_id:unit.id,loot_id:node.id,module});
        }else{
            events.push(SimEvent::LootRecovered{unit_id:unit.id,loot_id:node.id,value:node.value});
        }
        Ok(())
    }

    fn interaction_group(&self,id:u32)->Vec<u32>{
        self.extraction_groups().into_iter().find(|g|g.contains(&id)).unwrap_or_else(||vec![id])
    }
    fn group_in_loot_range(&self,group:&[u32],at:CubeCoord)->bool{
        self.units.iter().any(|u|group.contains(&u.id)&&u.hp>0&&cube_distance(&u.pos,&at)<=1)
    }

    /// Apply a single validated action during the planning phase. No tactical
    /// simulation, turn counter, RNG, or formation membership changes.
    pub(crate) fn set_preferred_target(&mut self, expected_revision:u64, unit_ids:&[u32], target:Option<u32>)->Result<TurnLog,&'static str>{
        if self.environment.is_none(){return Err("no formed expedition");}
        if expected_revision!=self.revision{return Err("revision mismatch");}
        if unit_ids.is_empty()||unit_ids.iter().any(|id|!self.units.iter().any(|u|u.id==*id&&u.team_id==0&&u.hp>0)){
            return Err("invalid targeting ship");
        }
        if let Some(id)=target {
            if !self.detected_hostiles(0).any(|u|u.id==id){return Err("target unavailable");}
        }
        for id in unit_ids {
            if let Some(target)=target {self.preferred_targets.insert(*id,target);}
            else {self.preferred_targets.remove(id);}
        }
        self.revision+=1;
        Ok(self.snapshot())
    }

    pub(crate) fn cargo_action(&mut self,expected_revision:u64,action:formation::CargoAction)->Result<TurnLog,&'static str>{
        use formation::CargoAction;
        if self.environment.is_none(){return Err("no formed expedition");}
        if expected_revision!=self.revision{return Err("revision mismatch");}
        let owned=|unit:&Unit,id|unit.id==id&&unit.team_id==0&&unit.hp>0;
        let mut events=Vec::new();
        match action {
            CargoAction::Take{unit_id,loot_id,cell}=>{
                let at=self.loot.iter().find(|l|l.id==loot_id).ok_or("salvage unavailable")?.pos;
                if !self.group_in_loot_range(&self.interaction_group(unit_id),at){return Err("salvage out of reach");}
                let unit=self.units.iter_mut().find(|u|owned(u,unit_id)).ok_or("invalid cargo ship")?;
                let node=self.loot.iter_mut().find(|l|l.id==loot_id).ok_or("salvage unavailable")?;
                Self::take_cargo(unit,node,cell,&mut events)?;
            }
            CargoAction::Move{unit_id,loot_id,cell}=>{
                let unit=self.units.iter_mut().find(|u|owned(u,unit_id)).ok_or("invalid cargo ship")?;
                if let Some(cell)=cell{
                    let item=unit.cargo.iter().find(|i|i.loot_id==loot_id).ok_or("cargo unavailable")?;
                    let stack=cargo_destination(unit.stats.inventory_slots,&unit.cargo,item,cell)?;
                    if stack.is_some(){
                        let item=Self::remove_cargo(unit,loot_id).expect("validated cargo");
                        Self::place_cargo(unit,item,cell,stack);
                    }else{
                        unit.cargo.iter_mut().find(|i|i.loot_id==loot_id).unwrap().cell=cell;
                    }
                }else{
                    let item=Self::remove_cargo(unit,loot_id).ok_or("cargo unavailable")?;
                    let pos=unit.pos;
                    events.push(SimEvent::CargoRelocated{unit_id,destination:None,loot_id,value:item.value,module:item.module});
                    self.spawn_loot_with_value(pos,item.value);
                    let node=self.loot.last_mut().unwrap();
                    node.kind=LootKind::FloatingCargo;node.required=1;node.progress=1;node.module=item.module;
                }
            }
            CargoAction::Transfer{from_unit,to_unit,loot_id,cell}=>{
                if from_unit==to_unit{return Err("use cargo rearrangement");}
                let from=self.units.iter().position(|u|owned(u,from_unit)).ok_or("invalid source ship")?;
                let to=self.units.iter().position(|u|owned(u,to_unit)).ok_or("invalid destination ship")?;
                let item=self.units[from].cargo.iter().find(|i|i.loot_id==loot_id).ok_or("cargo unavailable")?;
                if !self.interaction_group(from_unit).contains(&to_unit)&&cube_distance(&self.units[from].pos,&self.units[to].pos)>1{return Err("ships not adjacent");}
                let stack=cargo_destination(self.units[to].stats.inventory_slots,&self.units[to].cargo,item,cell)?;
                let item=Self::remove_cargo(&mut self.units[from],loot_id).unwrap();
                events.push(SimEvent::CargoRelocated{unit_id:from_unit,destination:Some(to_unit),loot_id,value:item.value,module:item.module});
                Self::place_cargo(&mut self.units[to],item,cell,stack);
            }
        }
        self.revision+=1;
        Ok(self.build_turn_log(events))
    }

    fn rival_cargo_slot(unit:&Unit,node:&LootNode)->Option<u32> {
        let item=CargoItem{loot_id:node.id,cell:0,size:if node.module.is_some(){2}else{1},value:node.value,module:node.module};
        unit.cargo.iter().find(|i|cargo_destination(unit.stats.inventory_slots,&unit.cargo,&item,i.cell).is_ok_and(|s|s.is_some())).map(|i|i.cell)
            .or_else(||(0..unit.stats.inventory_slots).find(|&c|cargo_fits(unit.stats.inventory_slots,&unit.cargo,c,item.size)))
    }

    // A fleet in reach can load revealed items into any member's hold.
    // Opening costs turns; sorting the container's contents does not.
    fn load_rival_container(&mut self,team:TeamId,container:u32,events:&mut Vec<SimEvent>) {
        let Some(at)=self.loot.iter().find(|l|l.container_id==container).map(|l|l.pos)else{return;};
        if !self.units.iter().any(|u|u.team_id==team&&u.hp>0&&cube_distance(&u.pos,&at)<=1){return;}
        for node in self.loot.iter_mut().filter(|l|l.container_id==container&&!l.claimed&&l.progress>=l.required) {
            if let Some((unit,cell))=self.units.iter_mut().filter(|u|u.team_id==team&&u.hp>0)
                .find_map(|u|Self::rival_cargo_slot(u,node).map(|cell|(u,cell))){
                let _=Self::take_cargo(unit,node,cell,events);
            }
        }
    }

    fn resolve_deliberate_loot(&mut self, events:&mut Vec<SimEvent>) {
        let orders=std::mem::take(&mut self.loot_orders);
        let mut used=std::collections::HashSet::new();
        for order in orders {
            let group=self.interaction_group(order.unit_id);
            if events.iter().any(|e|matches!(e,SimEvent::UnitMoved{unit_id,..} if group.contains(unit_id))){continue;}
            let Some(index)=self.loot.iter().position(|l|l.id==order.loot_id&&!l.claimed)else{continue;};
            if !self.group_in_loot_range(&group,self.loot[index].pos){continue;}
            let Some(unit)=self.units.iter_mut().find(|u|u.id==order.unit_id&&u.hp>0)else{continue;};
            let node=&mut self.loot[index];
            let container=node.container_id;
            if !used.insert(container){continue;}
            let team=unit.team_id;
            let rival=self.rival_fleets.contains_key(&team);
            if let Some(cell)=order.cargo_cell {
                let _=Self::take_cargo(unit,node,cell,events);
            }else if node.progress<node.required {
                let (container,progress,required)=(node.container_id,node.progress+1,node.required);
                for item in self.loot.iter_mut().filter(|l|l.container_id==container){item.progress=progress;}
                events.push(SimEvent::LootProgress{unit_id:unit.id,loot_id:container,progress,required});
            }
            if rival {self.load_rival_container(team,container,events);}
        }
    }

    fn resolve_loot(&mut self, events: &mut Vec<SimEvent>) {
        debug_assert!(self.environment.is_none());
        for unit in &mut self.units {
            Self::recover_loot_at_position(unit, &mut self.loot, events);
        }
    }

    fn resolve_exits(&mut self, events: &mut Vec<SimEvent>) {
        let mut exited: Vec<(u32, u32)> = Vec::new();
        for unit in &self.units {
            if let Some(exit_idx) = self.exits.iter().position(|exit_pos| *exit_pos == unit.pos) {
                exited.push((unit.id, (exit_idx + 1) as u32));
            }
        }
        if exited.is_empty() {
            return;
        }
        for (unit_id, exit_id) in &exited {
            events.push(SimEvent::UnitExited {
                unit_id: *unit_id,
                exit_id: *exit_id,
            });
        }
        self.units
            .retain(|unit| !exited.iter().any(|(id, _)| *id == unit.id));
    }

    fn remove_destroyed_units(&mut self) {
        self.preferred_targets.retain(|attacker, _| self.units.iter().any(|u| u.id == *attacker && u.hp > 0));
        self.units.retain(|unit| unit.hp > 0);
    }

    fn belief_views(&self) -> Vec<TeamBeliefView> {
        self.teams
            .iter()
            .map(|team| TeamBeliefView {
                team_id: team.view.id,
                cells: self.knowledge[team.view.id as usize]
                    .beliefs
                    .iter()
                    .enumerate()
                    .map(|(idx, belief)| {
                        let cell = &self.grid.cells[idx];
                        TeamBeliefCell {
                            cell_id: cell.id.to_string(),
                            enemy: belief.enemy,
                            loot: belief.loot,
                            energy: belief.energy.as_ref().map(|contact| EnergyBeliefView {
                                intensity: contact.intensity,
                                retention: contact.retention,
                                confidence: contact.observation.confidence,
                                observed_turn: contact.observation.observed_turn,
                            }),
                            mass: belief.mass.as_ref().map(|contact| MassBeliefView {
                                magnitude: contact.magnitude,
                                confidence: contact.observation.confidence,
                                observed_turn: contact.observation.observed_turn,
                            }),
                        }
                    })
                    .collect(),
            })
            .collect()
    }
}


fn received_energy(intensity: f64, distance: f64, scale: f64) -> f64 {
    intensity / (1.0 + (distance / scale).powi(2))
}

#[cfg(test)]
#[test]
fn gunfire_propagates_across_large_maps() {
    assert!(received_energy(1.0, 96.0, 48.0) >= 0.05);
    assert!(received_energy(1.0, 48.0, 48.0) > received_energy(1.0, 96.0, 48.0));
    assert!(received_energy(1.0, 96.0, 48.0) > received_energy(1.0, 96.0, 8.0));
}

fn sample_detection<R: Rng>(rng: &mut R, is_present: bool, p_detect: f64, p_false: f64) -> bool {
    if is_present {
        rng.gen_bool(p_detect)
    } else {
        rng.gen_bool(p_false)
    }
}

fn bayes_update(prior: f64, observed: bool, p_detect: f64, p_false: f64) -> f64 {
    if observed {
        let numerator = p_detect * prior;
        let denominator = numerator + p_false * (1.0 - prior);
        if denominator <= 0.0 {
            prior
        } else {
            numerator / denominator
        }
    } else {
        let numerator = (1.0 - p_detect) * prior;
        let denominator = numerator + (1.0 - p_false) * (1.0 - prior);
        if denominator <= 0.0 {
            prior
        } else {
            numerator / denominator
        }
    }
}

fn decay_toward_prior(value: f64, prior: f64, rate: f64) -> f64 {
    (value + (prior - value) * rate).clamp(0.0, 1.0)
}

fn update_belief(
    belief: &mut CellBelief,
    new_enemy: f64,
    new_loot: f64,
    updates: &mut Vec<BeliefUpdate>,
    cell_id: u64,
) -> bool {
    let changed =
        (belief.enemy - new_enemy).abs() > EPSILON || (belief.loot - new_loot).abs() > EPSILON;
    if changed {
        belief.enemy = new_enemy.clamp(0.0, 1.0);
        belief.loot = new_loot.clamp(0.0, 1.0);
        updates.push(BeliefUpdate {
            cell_id: cell_id.to_string(),
            enemy: belief.enemy,
            loot: belief.loot,
        });
    }
    changed
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[test]
fn ordered_neighbors_match_sorted_neighbors() {
    let mut grid = Grid::new(3);
    for clearance in [false, true] {
        if clearance { grid.enable_manoeuvre_clearance(); }
        for x in -10i32..=10 {
            for z in -10i32..=10 {
                let coord = CubeCoord::new(x, -x-z, z);
                let mut expected = grid.neighbors(&coord);
                expected.sort_by_key(|p| (p.x, p.z));
                assert_eq!(grid.ordered_neighbors(coord).collect::<Vec<_>>(), expected);
            }
        }
    }
}

 // Target selection has no SimState or Unit access. Its input is a contact
 // projection, not the authoritative roster.
mod combat_targeting {
    use super::CubeCoord;
    pub(super) fn acquire(
        contacts: impl Iterator<Item = (u32, CubeCoord)>,
        accuracy: impl Fn(&CubeCoord) -> f64,
        preferred: Option<u32>,
    ) -> Option<(u32, CubeCoord)> {
        let mut fallback = None;
        for contact in contacts {
            if accuracy(&contact.1) <= 0.0 { continue; }
            if preferred == Some(contact.0) { return Some(contact); }
            if fallback.is_none() { fallback = Some(contact); }
            if preferred.is_none() { break; }
        }
        fallback
    }
}

#[cfg(test)]
mod preferred_target_tests {
    use super::{combat_targeting::acquire, CubeCoord};

    #[test]
    fn preference_respects_weapon_eligibility_and_contact_visibility() {
        let a = CubeCoord::new(0, 0, 0);
        let b = CubeCoord::new(1, -1, 0);
        let contacts = [(1, a), (2, b)];
        assert_eq!(acquire(contacts.into_iter(), |_| 1.0, Some(2)), Some((2, b)));
        assert_eq!(acquire(contacts.into_iter(), |p| if *p == b { 0.0 } else { 1.0 }, Some(2)), Some((1, a)));
        assert_eq!(acquire([(1, a)].into_iter(), |_| 1.0, Some(2)), Some((1, a)));
        assert_eq!(acquire(contacts.into_iter(), |_| 1.0, None), Some((1, a)));
        assert_eq!(acquire(contacts.into_iter(), |_| 0.0, Some(2)), None);
    }
}
