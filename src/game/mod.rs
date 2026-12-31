pub mod body;
pub mod campaign;
pub mod equipment;
pub mod environment;
pub mod formation;
pub mod strategy;
pub mod rival_economy;
pub mod hazard;
pub mod naming;
pub mod protocol;
pub mod sim;
pub mod system;

use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;
use protocol::{CommandEnvelope, CommandReply, SimCommand, TeamTurnIntent};
use sim::{SimConfig, SimState, TurnLog};

pub struct Game {
    rng: ChaCha8Rng,
    sim: SimState,
}

impl Game {
    pub fn new(seed: u64) -> Self {
        Self::new_formed(seed,seed,&Default::default(),None,true,&Default::default(),None)
    }

    /// Standalone combat arena, using the canonical formed simulation.
    pub fn new_deathmatch(seed: u64) -> Self {
        Self::deathmatch_with_roster(seed).0
    }

    pub(crate) fn deathmatch_with_roster(seed: u64) -> (Self, Vec<equipment::DeploymentShip>) {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut config = Self::formed_config(&mut rng);
        config.grid_radius = 8;
        config.team_count = 2;
        config.exit_points_count = 0;
        config.max_loot = 0;
        use equipment::{ModuleKind, Slot};
        use sim::AiArchetype;
        let hulls = [AiArchetype::Scout, if rng.gen_bool(0.5) {
            AiArchetype::Scout
        } else {
            AiArchetype::Dreadnaught
        }];
        let mut rosters: std::collections::BTreeMap<u8, Vec<equipment::DeploymentShip>> =
            (0..2u8).map(|team| {
                let ships = hulls.iter().copied().enumerate().map(|(ship, archetype)| {
                    let modules = equipment::hardpoints(archetype).iter()
                        .filter_map(|point| {
                            let kind = match point.slot {
                                Slot::Weapon => Some(if rng.gen_bool(0.25) { ModuleKind::ImprovedWeapon } else { ModuleKind::StockWeapon }),
                                Slot::Propulsion => Some(ModuleKind::StockEngine),
                                Slot::Defence if rng.gen_bool(0.5) => Some(ModuleKind::ReinforcedArmour),
                                Slot::Sensors if rng.gen_bool(0.5) => Some(ModuleKind::AdvancedSensors),
                                _ => None,
                            };
                            kind.map(|kind| (point.key, kind))
                        })
                        .enumerate()
                        .map(|(index, (key, kind))| (key.to_owned(), equipment::OwnedModule {
                            id: 1 + u32::from(team) * 100 + ship as u32 * 10 + index as u32,
                            kind, integrity: 100,
                        })).collect();
                    equipment::DeploymentShip { archetype, hp: campaign::max_hp(archetype), modules }
                }).collect();
                (team, ships)
            }).collect();
        let borrowed = rosters.iter().map(|(&id, ships)| (id, ships.as_slice())).collect();
        let environment = environment::DeploymentEnvironment::for_encounter(seed, seed);
        let mut sim = SimState::new_formed(&mut rng, config, &borrowed, None, false, environment, seed, &Default::default());
        sim.combat_only = true;
        (Self { rng, sim }, rosters.remove(&0).expect("player roster"))
    }

    /// One encounter constructor for the playable campaign and all native runners.
    pub(crate) fn new_formed(seed:u64,galaxy_seed:u64,rosters:&std::collections::BTreeMap<u8,Vec<equipment::DeploymentShip>>,groups:Option<&[u32]>,module_salvage:bool,doctrines:&std::collections::BTreeMap<u8,(bool,f64)>,team_count:Option<usize>)->Self {
        Self::new_formed_with_radius(seed,galaxy_seed,rosters,groups,module_salvage,doctrines,team_count,None)
    }

    pub(crate) fn new_formed_with_radius(seed:u64,galaxy_seed:u64,rosters:&std::collections::BTreeMap<u8,Vec<equipment::DeploymentShip>>,groups:Option<&[u32]>,module_salvage:bool,doctrines:&std::collections::BTreeMap<u8,(bool,f64)>,team_count:Option<usize>,radius:Option<u32>)->Self {
        let mut rng=ChaCha8Rng::seed_from_u64(seed);
        let mut config=Self::formed_config(&mut rng);
        if let Some(radius)=radius {config.grid_radius=radius;}
        if let Some(count)=team_count {config.team_count=count;}
        let borrowed=rosters.iter().map(|(&id,ships)|(id,ships.as_slice())).collect();
        let environment=environment::DeploymentEnvironment::for_encounter(galaxy_seed,seed);
        let sim=SimState::new_formed(&mut rng,config,&borrowed,groups,module_salvage,environment,seed,doctrines);
        Self {rng,sim}
    }

    pub(crate) fn capital_pose_fixture(&mut self){self.sim.capital_pose_fixture(&mut self.rng);}
    pub(crate) fn contact_fixture(&mut self){self.sim.contact_fixture(&mut self.rng);}
    pub(crate) fn extraction_fixture(&mut self){self.sim.extraction_fixture(&mut self.rng);}
    pub(crate) fn salvage_approach_fixture(&mut self){self.sim.salvage_approach_fixture(&mut self.rng);}
    pub(crate) fn enable_god_mode(&mut self){self.sim.enable_god_mode();}
    pub(crate) fn epic_loot_override(&mut self){self.sim.epic_loot_override();}
    pub(crate) fn credit_stacking_fixture(&mut self){self.sim.credit_stacking_fixture(&mut self.rng);}
    pub(crate) fn combat_fixture(&mut self){self.sim.combat_fixture(&mut self.rng);}

    pub(crate) fn equipment_recovery_fixture(&mut self){self.sim.equipment_recovery_fixture(&mut self.rng);}

    pub(crate) fn submit_formed(&mut self,command_id:u64,expected_revision:u64,intent:TeamTurnIntent,moves:Vec<formation::FormationMove>,groups:Vec<Vec<u32>>,extraction:Vec<formation::ExtractionOrder>,loot:Vec<formation::LootOrder>)->CommandReply {
        self.sim.submit_formed(&mut self.rng,CommandEnvelope { command_id,expected_revision,command:SimCommand::SubmitTeamIntent {team_id:0,intent} },moves,groups,extraction,loot)
    }

    pub(crate) fn cargo_action(&mut self,expected_revision:u64,action:formation::CargoAction)->Result<TurnLog,&'static str>{
        self.sim.cargo_action(expected_revision,action)
    }

    pub(crate) fn encounter_team_count(seed:u64)->usize {
        Self::formed_config(&mut ChaCha8Rng::seed_from_u64(seed)).team_count
    }

    pub(crate) fn identify_faction(&mut self,team:u8,owner:usize){self.sim.identify_faction(team,owner);}

    pub(crate) fn abandon_team(&mut self,team:u8){ self.sim.abandon_team(team); }

    fn formed_config<R:Rng>(rng:&mut R)->SimConfig {
        let mut config=Self::randomized_config(rng);
        config.grid_radius=config.grid_radius*3/2;
        config.visible_radius=7;
        config.passive_decay=12.0;
        config.belief_decay_rate=0.28;
        config.max_loot*=2;
        config
    }

    fn randomized_config<R: Rng>(rng: &mut R) -> SimConfig {
        let mut config = SimConfig::default();
        config.grid_radius = rng.gen_range(14..=20);
        config.visible_radius = rng.gen_range(3..=5);
        config.team_count = rng.gen_range(4..=5);
        config.min_units_per_team = 2;
        config.max_units_per_team = 6;
        config.exit_points_count = rng.gen_range(3..=6);
        config.max_loot = rng.gen_range(8..=18);
        config.active_cooldown = rng.gen_range(3..=6);
        config.belief_decay_rate = rng.gen_range(0.03..=0.1);
        config
    }

    pub fn next_f64(&mut self) -> f64 {
        self.rng.gen()
    }

    pub fn next_u32(&mut self) -> u32 {
        self.rng.gen()
    }

    pub fn tick(&mut self) -> TurnLog {
        self.sim.step_fleet_ai(&mut self.rng)
    }

    pub(crate) fn set_fleet_profile(&mut self, team: u8, profile: sim::FleetProfile) {
        self.sim.set_fleet_profile(team, profile);
    }

    pub(crate) fn step_fleet_ai(&mut self) -> TurnLog {
        self.sim.step_fleet_ai(&mut self.rng)
    }

    pub(crate) fn config(&self) -> &SimConfig {
        self.sim.config()
    }

    pub(crate) fn extraction_zone(&self, ids:&[u32])->Option<u32>{self.sim.group_zone(ids)}

    pub(crate) fn formation_origin(&self,ids:&[u32])->Option<sim::CellRef>{self.sim.formation_origin(ids)}

    pub(crate) fn preview_reachability(&self,request:&sim::ReachabilityRequest)->Result<sim::ReachabilityPreview,&'static str>{self.sim.preview_reachability(request)}

    pub(crate) fn preview_route(&self, request:&sim::RouteRequest)->Result<sim::RoutePreview, &'static str>{self.sim.preview_route(request)}

    pub(crate) fn preview_salvage_approach(&self,request:&sim::SalvageApproachRequest)->Result<Option<sim::SalvageApproach>,&'static str>{self.sim.preview_salvage_approach(request)}

    pub(crate) fn set_preferred_target(&mut self, revision:u64, ids:&[u32], target:Option<u32>)->Result<TurnLog,&'static str>{
        self.sim.set_preferred_target(revision,ids,target)
    }

    pub fn snapshot(&self) -> TurnLog {
        self.sim.snapshot()
    }

    pub fn revision(&self) -> u64 {
        self.sim.revision()
    }

    pub fn submit_team_intent(
        &mut self,
        command_id: u64,
        expected_revision: u64,
        team_id: u8,
        intent: TeamTurnIntent,
    ) -> CommandReply {
        self.sim.submit_command(
            &mut self.rng,
            CommandEnvelope {
                command_id,
                expected_revision,
                command: SimCommand::SubmitTeamIntent { team_id, intent },
            },
        )
    }
}

pub fn greeting_for(game: &mut Game) -> String {
    let number = game.next_u32();
    format!("Hello, more-space2! My random number is: {}", number)
}

#[cfg(test)]
mod tests {
    use super::hazard::{apply_hazard, hazard_profile, Hazard, HazardKind, RiskChannels};
    use super::naming::generate_star_name;
    use super::system::{UniverseConfig, UniverseGenerator};
    use super::Game;
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;
    use std::collections::HashSet;

    #[test]
    fn deathmatch_arena_has_two_armed_fleets_and_no_extraction() {
        for seed in 0..12 {
            let mut game = Game::new_deathmatch(seed);
            let snapshot = game.snapshot();
            assert_eq!(snapshot.grid_radius, 8);
            assert_eq!(snapshot.teams.len(), 2);
            assert_eq!(snapshot.units.len(), 4);
            assert!(snapshot.exits.is_empty());
            assert!(snapshot.extraction_zones.is_empty());
            assert!(snapshot.loot.is_empty());
            for team in 0..2 {
                assert_eq!(snapshot.units.iter().filter(|u| u.team_id == team).count(), 2);
            }
            assert!(snapshot.units.iter().all(|u| u.hp > 0 && u.movement_range > 0 &&
                u.loadout.values().any(|kind| kind.definition().slot == super::equipment::Slot::Weapon)));
            for unit in &snapshot.units {
                assert!(unit.loadout.iter().all(|(key, kind)| super::equipment::hardpoints(unit.archetype)
                    .iter().any(|point| point.key == key.as_str() && point.slot == kind.definition().slot)));
            }
            for hull in [super::sim::AiArchetype::Scout, super::sim::AiArchetype::Dreadnaught] {
                assert_eq!(snapshot.units.iter().filter(|u| u.team_id == 0 && u.archetype == hull).count(),
                    snapshot.units.iter().filter(|u| u.team_id == 1 && u.archetype == hull).count());
            }
            assert_eq!(serde_json::to_string(&snapshot).unwrap(),
                serde_json::to_string(&Game::new_deathmatch(seed).snapshot()).unwrap());
            game.tick();
        }
    }

    #[test]
    fn deterministic_with_same_seed() {
        let mut g1 = Game::new(42);
        let mut g2 = Game::new(42);

        // Advance state and sample numbers; sequences should match.
        let log1 = g1.tick();
        let log2 = g2.tick();
        let json1 = serde_json::to_string(&log1).expect("serialize log");
        let json2 = serde_json::to_string(&log2).expect("serialize log");
        assert_eq!(json1, json2);
        assert_eq!(g1.next_u32(), g2.next_u32());
        let log1 = g1.tick();
        let log2 = g2.tick();
        let json1 = serde_json::to_string(&log1).expect("serialize log");
        let json2 = serde_json::to_string(&log2).expect("serialize log");
        assert_eq!(json1, json2);
        assert_eq!(g1.next_u32(), g2.next_u32());
    }

    #[test]
    fn risk_channels_yield_expected_failure_probability() {
        let mut acc = RiskChannels::new();
        let hazards = [
            Hazard {
                kind: HazardKind::Radiation,
                profile: hazard_profile(HazardKind::Radiation),
            },
            Hazard {
                kind: HazardKind::Debris,
                profile: hazard_profile(HazardKind::Debris),
            },
        ];

        for hazard in hazards.iter() {
            apply_hazard(hazard, &mut acc);
        }

        let probability = acc.failure_prob(0.05);
        let expected = 0.43; // 0.05 base + 0.1 additive hull + 0.28 noisy-or
        assert!(
            (probability - expected).abs() < 1e-12,
            "expected {expected}, got {probability}"
        );
    }

    #[test]
    fn star_name_generation_is_deterministic_and_unique() {
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        let mut used = HashSet::new();
        let names: Vec<String> = (0..5)
            .map(|_| generate_star_name(&mut rng, &mut used))
            .collect();

        assert_eq!(
            names,
            vec![
                "Staisen".to_string(),
                "Voenm".to_string(),
                "Driis".to_string(),
                "Kraearr".to_string(),
                "Zaerun".to_string()
            ]
        );
        assert_eq!(used.len(), names.len());
    }

    #[test]
    fn generates_many_unique_names_without_collision() {
        let mut rng = ChaCha8Rng::seed_from_u64(99);
        let mut used = HashSet::new();
        for _ in 0..64 {
            generate_star_name(&mut rng, &mut used);
        }
        assert_eq!(used.len(), 64);
    }

    #[test]
    fn system_generation_is_deterministic() {
        let config = UniverseConfig::default();
        let mut g1 = UniverseGenerator::with_config(123, config.clone());
        let mut g2 = UniverseGenerator::with_config(123, config);

        let sys1 = g1.generate();
        let sys2 = g2.generate();

        assert_eq!(sys1.systems.len(), sys2.systems.len());
        assert_eq!(sys1.systems[0].stars[0].name, sys2.systems[0].stars[0].name);
    }

    #[test]
    fn system_generator_respects_uniqueness_and_hazard_limits() {
        let config = UniverseConfig::default();
        let max_hazards = config.system.max_hazards_per_body;
        let mut gen = UniverseGenerator::with_config(321, config);
        let universe = gen.generate();

        let mut names = HashSet::new();
        for sys in &universe.systems {
            for star in &sys.stars {
                assert!(names.insert(star.name.clone()));
            }
            for body in &sys.orbitals {
                assert!(
                    body.hazards.len() <= max_hazards,
                    "too many hazards on {}",
                    body.name
                );
                assert!(names.insert(body.name.clone()));
                for moon in &body.moons {
                    assert!(names.insert(moon.name.clone()));
                }
            }
        }
    }

    #[test]
    fn naming_is_hierarchical() {
        let mut config = UniverseConfig::default();
        config.systems = 1;
        config.extra_edges = 0;
        config.system.star_count = 1..=1;
        config.system.planetoids = 1..=1;
        config.system.asteroids = 0..=0;
        config.system.moons_per_planetoid = 1..=1;

        let mut gen = UniverseGenerator::with_config(111, config);
        let universe = gen.generate();
        let system = &universe.systems[0];
        let primary = &system.stars[0].name;
        let planet = &system.orbitals[0];

        assert!(planet.name.starts_with(primary));
        assert_eq!(planet.name, format!("{} b", primary));
        let moon = planet.moons.first().expect("moon present");
        assert!(moon.name.starts_with(&planet.name));
    }

    #[test]
    fn nicknames_are_unique() {
        let mut config = UniverseConfig::default();
        config.systems = 3;
        config.system.star_count = 1..=2;
        config.system.planetoids = 2..=3;
        config.system.asteroids = 1..=1;
        config.system.moons_per_planetoid = 1..=1;
        config.system.nickname_chance = 1.0; // force nickname attempts

        let mut gen = UniverseGenerator::with_config(555, config);
        let universe = gen.generate();

        let mut seen = HashSet::new();
        for sys in &universe.systems {
            for star in &sys.stars {
                if let Some(nick) = &star.nickname {
                    assert!(seen.insert(nick.clone()), "duplicate nickname {}", nick);
                }
            }
            for body in &sys.orbitals {
                if let Some(nick) = &body.nickname {
                    assert!(seen.insert(nick.clone()), "duplicate nickname {}", nick);
                }
                for moon in &body.moons {
                    if let Some(nick) = &moon.nickname {
                        assert!(seen.insert(nick.clone()), "duplicate nickname {}", nick);
                    }
                }
            }
        }
    }
}
