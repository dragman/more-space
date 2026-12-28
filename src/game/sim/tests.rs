use super::*;
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use std::collections::HashSet;

fn test_config() -> SimConfig {
    SimConfig {
        grid_radius: 5,
        visible_radius: 3,
        passive_decay: 6.0,
        passive_strength: 0.7,
        active_strength: 0.9,
        active_cooldown: 4,
        belief_decay_rate: 0.05,
        team_count: 2,
        min_units_per_team: 1,
        max_units_per_team: 1,
        exit_points_count: 3,
        max_loot: 0,
    }
}

fn arm_test_scout(unit: &mut Unit, heading: HexHeading) {
    unit.heading = heading;
    unit.fitted_modules = equipment::hardpoints(AiArchetype::Scout).iter()
        .filter_map(|point| point.stock_kind().map(|kind| (point.key.to_string(),
            ModuleCargo { kind, integrity: 100, owned_id: None }))).collect();
}

fn make_test_state() -> SimState {
    let mut rng = ChaCha8Rng::seed_from_u64(11);
    let mut sim = SimState::new(&mut rng, test_config());
    sim.turn = 0;
    sim.loot.clear();
    sim.units.clear();
    sim.teams = vec![
        TeamState {
            view: TeamView {
                id: 0,
                name: "Verdant".to_string(),
                color: TeamColor {
                    r: 0,
                    g: 158,
                    b: 115,
                },
            },
            unit_count: 1,
        },
        TeamState {
            view: TeamView {
                id: 1,
                name: "Coral".to_string(),
                color: TeamColor {
                    r: 213,
                    g: 94,
                    b: 0,
                },
            },
            unit_count: 1,
        },
    ];
    let base_beliefs = vec![
        CellBelief::prior();
        sim.grid.cells.len()
    ];
    sim.knowledge = sim
        .teams
        .iter()
        .map(|_| TeamKnowledge {
            beliefs: base_beliefs.clone(),
        })
        .collect();

    let center = CubeCoord::new(0, 0, 0);
    let enemy = CubeCoord::new(3, -3, 0);
    let exits: Vec<CubeCoord> = sim
        .grid
        .cells
        .iter()
        .filter(|cell| cell.coord.distance_from_origin() == sim.grid.radius)
        .take(3)
        .map(|cell| cell.coord)
        .collect();
    sim.exits = exits;
    sim.units.push(Unit {
        id: 1,
        team_id: 0,
        archetype: AiArchetype::Scout,
        pos: center,
        hull_dimensions: AiArchetype::Scout.hull_dimensions(),
        footprint: Footprint::default(),
        heading: HexHeading::NorthWest,
        hp: 16,
        inventory_used: 0,
        cargo:Vec::new(),
        fitted_modules: Vec::new(),
        module_cargo: Vec::new(),
        stats: unit_stats_for(AiArchetype::Scout, sim.config.visible_radius),
        active_scan_cd: 0,
    });
    sim.units.push(Unit {
        id: 2,
        team_id: 1,
        archetype: AiArchetype::Scout,
        pos: enemy,
        hull_dimensions: AiArchetype::Scout.hull_dimensions(),
        footprint: Footprint::default(),
        heading: HexHeading::West,
        hp: 16,
        inventory_used: 0,
        cargo:Vec::new(),
        fitted_modules: Vec::new(),
        module_cargo: Vec::new(),
        stats: unit_stats_for(AiArchetype::Scout, sim.config.visible_radius),
        active_scan_cd: 0,
    });
    sim
}

fn set_belief(sim: &mut SimState, team_id: TeamId, coord: CubeCoord, enemy: f64, loot: f64) {
    let cell_id = pack_id(coord.x, coord.z);
    let idx = sim.grid.cell_index(cell_id).expect("cell exists");
    sim.knowledge[team_id as usize].beliefs[idx].enemy = enemy;
    sim.knowledge[team_id as usize].beliefs[idx].loot = loot;
}

#[test]
fn turn_log_reports_requested_team_count() {
    let mut cfg = test_config();
    cfg.team_count = 4;
    cfg.min_units_per_team = 1;
    cfg.max_units_per_team = 1;
    let mut rng = ChaCha8Rng::seed_from_u64(99);
    let mut sim = SimState::new(&mut rng, cfg);
    let log = sim.tick(&mut rng);
    assert_eq!(log.teams.len(), 4);
    let ids: HashSet<u8> = log.teams.iter().map(|t| t.id).collect();
    assert_eq!(ids.len(), 4);
    assert!(log.units.iter().all(|u| ids.contains(&u.team_id)));
}

#[test]
fn tick_never_produces_unit_collisions() {
    let mut cfg = test_config();
    cfg.team_count = 4;
    cfg.min_units_per_team = 2;
    cfg.max_units_per_team = 3;
    cfg.max_loot = 8;
    let mut rng = ChaCha8Rng::seed_from_u64(1234);
    let mut sim = SimState::new(&mut rng, cfg);

    for _ in 0..30 {
        let log = sim.tick(&mut rng);
        let positions: HashSet<(i32, i32)> = log.units.iter().map(|u| (u.pos.q, u.pos.r)).collect();
        assert_eq!(
            positions.len(),
            log.units.len(),
            "two living units occupied the same tile"
        );
    }
}

#[test]
fn new_state_applies_starting_passive_and_visual_scans() {
    let mut rng = ChaCha8Rng::seed_from_u64(1234);
    let sim = SimState::new(&mut rng, test_config());

    let any_non_prior = sim.knowledge.iter().any(|team_knowledge| {
        team_knowledge
            .beliefs
            .iter()
            .any(|belief| belief.enemy != BASE_ENEMY_PRIOR || belief.loot != BASE_LOOT_PRIOR)
    });
    assert!(
        any_non_prior,
        "expected at least one belief to differ from priors at init due to startup scans"
    );
}

#[test]
fn submit_command_rejects_revision_mismatch() {
    let mut rng = ChaCha8Rng::seed_from_u64(77);
    let mut sim = SimState::new(&mut rng, test_config());

    let reply = sim.submit_command(
        &mut rng,
        CommandEnvelope {
            command_id: 1,
            expected_revision: 9,
            command: SimCommand::SubmitTeamIntent {
                team_id: 0,
                intent: TeamTurnIntent {
                    unit_intents: vec![],
                },
            },
        },
    );

    match reply {
        CommandReply::Rejected(rej) => {
            assert_eq!(rej.reason, RejectReason::RevisionMismatch);
            assert_eq!(rej.current_revision, sim.revision());
        }
        other => panic!("expected rejection, got {other:?}"),
    }
}

#[test]
fn submit_team_intent_resolves_turn_and_increments_revision() {
    let mut rng = ChaCha8Rng::seed_from_u64(88);
    let mut sim = SimState::new(&mut rng, test_config());
    let starting_turn = sim.turn;

    let reply = sim.submit_command(
        &mut rng,
        CommandEnvelope {
            command_id: 10,
            expected_revision: 0,
            command: SimCommand::SubmitTeamIntent {
                team_id: 0,
                intent: TeamTurnIntent {
                    unit_intents: vec![],
                },
            },
        },
    );

    match reply {
        CommandReply::Accepted(ok) => {
            assert_eq!(ok.revision, 1);
            assert!(ok.pending_teams.is_empty());
            let log = ok.resolved_turn.expect("turn should resolve");
            assert_eq!(log.turn, starting_turn + 1);
        }
        other => panic!("expected acceptance, got {other:?}"),
    }
    assert_eq!(sim.revision(), 1);
}

#[test]
fn duplicate_command_id_is_idempotent() {
    let mut rng = ChaCha8Rng::seed_from_u64(99);
    let mut sim = SimState::new(&mut rng, test_config());

    let envelope = CommandEnvelope {
        command_id: 42,
        expected_revision: 0,
        command: SimCommand::SubmitTeamIntent {
            team_id: 0,
            intent: TeamTurnIntent {
                unit_intents: vec![],
            },
        },
    };

    let first = sim.submit_command(&mut rng, envelope.clone());
    let second = sim.submit_command(&mut rng, envelope);

    let first_json = serde_json::to_string(&first).expect("serialize first reply");
    let second_json = serde_json::to_string(&second).expect("serialize second reply");
    assert_eq!(first_json, second_json);
    assert_eq!(sim.revision(), 1);
}

#[test]
fn submit_team_move_intent_moves_unit() {
    let mut sim = make_test_state();
    let mut rng = ChaCha8Rng::seed_from_u64(202);
    let start = sim.units.iter().find(|u| u.id == 1).expect("unit 1").pos;
    let to = CubeCoord::new(start.x + 1, start.y - 1, start.z);
    let to_cell_id = pack_id(to.x, to.z);

    let reply = sim.submit_command(
        &mut rng,
        CommandEnvelope {
            command_id: 77,
            expected_revision: 0,
            command: SimCommand::SubmitTeamIntent {
                team_id: 0,
                intent: TeamTurnIntent {
                    unit_intents: vec![UnitIntent::Move {
                        unit_id: 1,
                        to_cell_id,
                    }],
                },
            },
        },
    );

    let CommandReply::Accepted(ok) = reply else {
        panic!("expected accepted reply");
    };
    let log = ok.resolved_turn.expect("turn should resolve");
    let moved = log.units.iter().find(|u| u.id == 1).expect("unit in log");
    assert_eq!(moved.pos.id, to_cell_id.to_string());
    assert_eq!(moved.heading, HexHeading::East);
    let movement = log.events.iter().find(|e| matches!(e, SimEvent::UnitMoved { unit_id: 1, .. })).expect("move event");
    assert!(matches!(movement, SimEvent::UnitMoved {
        from_heading: HexHeading::NorthWest, to_heading: HexHeading::East, ..
    }));
    let held = log.units.iter().find(|u| u.id == 2);
    if !log.events.iter().any(|e| matches!(e, SimEvent::UnitMoved { unit_id: 2, .. })) {
        if let Some(held) = held { assert_eq!(held.heading, HexHeading::West); }
    }
}

#[test]
fn module_salvage_uses_cargo_slot_and_is_claimed_once() {
    let mut sim = make_test_state();
    let pos = sim.units[0].pos;
    let id = sim.units[0].id;
    let module = ModuleCargo { kind: equipment::ModuleKind::ImprovedWeapon, integrity: 0, owned_id: Some(7) };
    sim.spawn_module(pos, module);
    let mut events = Vec::new();
    sim.resolve_loot(&mut events);
    sim.resolve_loot(&mut events);
    assert_eq!(sim.units[0].inventory_used, 1);
    assert_eq!(sim.units[0].module_cargo, vec![module]);
    assert_eq!(events.len(), 1);
    assert!(matches!(events[0], SimEvent::ModuleRecovered { unit_id, module: m, .. } if unit_id == id && m == module));
    assert!(sim.loot[0].claimed);
}

#[test]
fn fleet_movement_blockers_are_range_limited() {
    let mut sim = make_test_state();
    let enemy = sim.units[1].pos;
    assert!(sim.movement_blockers(&[1], BlockerKnowledge::FleetAi(0)).contains(&enemy));
    sim.units[0].stats.scan_range = 2;
    assert!(!sim.movement_blockers(&[1], BlockerKnowledge::FleetAi(0)).contains(&enemy));
    assert!(sim.movement_blockers(&[1], BlockerKnowledge::Actual).contains(&enemy));
}

#[test]
fn submitted_orders_reject_foreign_and_duplicate_units_without_advancing() {
    let mut sim = make_test_state();
    let mut rng = ChaCha8Rng::seed_from_u64(42);
    let before = serde_json::to_string(&sim.snapshot()).unwrap();
    for (command_id, ids) in [(1, vec![2]), (2, vec![1, 1])] {
        let reply = sim.submit_command(&mut rng, CommandEnvelope {
            command_id, expected_revision: 0,
            command: SimCommand::SubmitTeamIntent {
                team_id: 0,
                intent: TeamTurnIntent { unit_intents: ids.into_iter().map(|unit_id| UnitIntent::Hold { unit_id }).collect() },
            },
        });
        assert!(matches!(reply, CommandReply::Rejected(RejectedReply { reason: RejectReason::InvalidIntent, .. })));
        assert_eq!(serde_json::to_string(&sim.snapshot()).unwrap(), before);
    }
    assert!(sim.pending_intents.is_empty());
    let log = sim.step_fleet_ai(&mut rng);
    assert_eq!(log.turn, 1);
    assert!(sim.pending_intents.is_empty());
}

#[test]
fn heading_maps_each_axial_step_and_rejects_non_neighbours() {
    let zero = CubeCoord::new(0, 0, 0);
    for ((q, r), expected) in [
        ((0, 1), HexHeading::NorthEast), ((1, 0), HexHeading::East),
        ((1, -1), HexHeading::SouthEast), ((0, -1), HexHeading::SouthWest),
        ((-1, 0), HexHeading::West), ((-1, 1), HexHeading::NorthWest),
    ] {
        let to = CubeCoord::new(q, -q-r, r);
        assert_eq!(HexHeading::from_step(&zero, &to), Some(expected));
    }
    assert_eq!(HexHeading::from_step(&zero, &zero), None);
    assert_eq!(HexHeading::from_step(&zero, &CubeCoord::new(2,-2,0)), None);
}

#[test]
fn heading_is_deterministic_without_using_rng() {
    let zero = CubeCoord::new(0, 0, 0);
    let first: Vec<_> = (1..=24).map(|id| HexHeading::at_spawn(id, &zero)).collect();
    let second: Vec<_> = (1..=24).map(|id| HexHeading::at_spawn(id, &zero)).collect();
    assert_eq!(first, second);
    assert!(first.iter().copied().collect::<HashSet<_>>().len() > 1);
}

#[test]
fn hold_preserves_heading_and_attack_event_carries_authoritative_pose() {
    let mut sim = make_test_state();
    let mut rng = ChaCha8Rng::seed_from_u64(42);
    sim.units[1].pos = CubeCoord::new(1, -1, 0);
    arm_test_scout(&mut sim.units[0], HexHeading::East);
    let initial = sim.units[0].heading;
    let mut events = Vec::new();
    sim.move_units(&mut rng, &mut events);
    assert_eq!(sim.units[0].heading, initial);
    sim.resolve_combat(&mut rng, &mut events);
    let attack = events.iter().find(|e| matches!(e, SimEvent::Attack { attacker_id: 1, .. })).expect("attack in range");
    match attack {
        SimEvent::Attack { attacker_heading, attacker_pos, target_pos, .. } => {
            assert_eq!(*attacker_heading, initial);
            assert_eq!(attacker_pos.id, pack_id(0,0).to_string());
            assert_eq!(target_pos.id, pack_id(1,0).to_string());
        }
        _ => unreachable!(),
    }
}

#[test]
fn formation_translation_is_atomic_and_uses_slowest_members_speed() {
    let mut sim=make_test_state();
    let mut second=sim.units[0].clone();
    second.id=3;
    second.pos=CubeCoord::new(1,-1,0);
    second.stats=unit_stats_for(AiArchetype::Dreadnaught,3);
    sim.units.push(second);
    sim.units[1].pos=CubeCoord::new(4,-4,0);
    // The anchor is at q=0 (centroid tie); aiming it at q=2 puts the
    // front ship at q=3, clear of the contact at q=4.
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1,3],to_cell_id:pack_id(2,0)}];
    let body=super::formation_body::FormationBody::join(&sim.grid,&[&sim.units[0],&sim.units[2]],&sim.movement_blockers(&[1,3],BlockerKnowledge::Actual)).unwrap();
    let preview=sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:vec![1,3],targets:vec![pack_id(2,0)]}).unwrap();
    let steps=preview.legs[0].steps.as_ref().unwrap();
    assert!(steps.len()>1);
    let step=&steps[0];
    let expected=body.member_cells(super::formation_body::BodyPose::at(CubeCoord::new(step.cell.q,-step.cell.q-step.cell.r,step.cell.r),step.heading.unwrap()));
    let mut events=Vec::new();
    let moved=sim.move_formations(&mut events);
    assert_eq!(moved,std::collections::BTreeSet::from([1,3]));
    assert_eq!(sim.units[0].pos,CubeCoord::new(1,-1,0));
    assert_eq!(sim.units[2].pos,expected.iter().find(|(id,_,_)|*id==3).unwrap().1);
    assert_eq!(events.iter().filter(|e|matches!(e,SimEvent::UnitMoved{..})).count(),2);
    // The pivot destination is occupied; neither member may move.
    sim.units[1].pos=CubeCoord::new(2,-2,0);
    let blocked=sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:vec![1,3],targets:vec![pack_id(2,0)]}).unwrap();
    assert!(blocked.legs[0].steps.is_none());
    events.clear();sim.move_formations(&mut events);
    assert_eq!(sim.units[0].pos,CubeCoord::new(1,-1,0));
    assert_eq!(sim.units[2].pos,expected.iter().find(|(id,_,_)|*id==3).unwrap().1);
    assert!(!events.iter().any(|e|matches!(e,SimEvent::UnitMoved{..})));
}

#[test]
fn immobile_formation_cannot_move_but_detached_scout_can() {
    let mut sim=make_test_state();
    let mut second=sim.units[0].clone();
    second.id=3;
    second.pos=CubeCoord::new(1,-1,0);
    second.stats.movement_range=0;
    sim.units.push(second);
    let ids=vec![1,3];
    let origin=sim.formation_origin(&ids).unwrap().id.parse().unwrap();
    let destination=pack_id(-1,0);
    let preview=sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:ids.clone(),targets:vec![origin,destination,origin]}).unwrap();
    assert_eq!(preview.movement_range,0);
    assert!(preview.legs[0].steps.as_ref().unwrap().is_empty());
    assert!(preview.legs[1].steps.is_none());
    assert!(preview.legs[2].steps.is_none());
    let initial:Vec<_>=sim.units.iter().map(|u|(u.pos,u.heading)).collect();
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:ids,to_cell_id:destination}];
    let mut events=Vec::new();
    sim.move_formations(&mut events);
    assert_eq!(initial,sim.units.iter().map(|u|(u.pos,u.heading)).collect::<Vec<_>>());
    assert!(!events.iter().any(|e|matches!(e,SimEvent::UnitMoved{..})));

    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:destination}];
    sim.move_formations(&mut events);
    assert_eq!(sim.units[0].pos,CubeCoord::new(-1,1,0));
    assert_eq!((sim.units[2].pos,sim.units[2].heading),initial[2]);
}

#[test]
fn immobile_ship_rejects_move_but_can_interact_locally() {
    let mut sim=make_test_state();
    let mut rng=ChaCha8Rng::seed_from_u64(42);
    sim.units[0].stats.movement_range=0;
    sim.units[1].pos=CubeCoord::new(1,-1,0);
    let reply=sim.submit_command(&mut rng,CommandEnvelope{
        command_id:1,expected_revision:0,
        command:SimCommand::SubmitTeamIntent{team_id:0,intent:TeamTurnIntent{
            unit_intents:vec![UnitIntent::Move{unit_id:1,to_cell_id:pack_id(-1,0)}],
        }},
    });
    assert!(matches!(reply,CommandReply::Rejected(RejectedReply{reason:RejectReason::InvalidIntent,..})));
    assert_eq!(sim.revision(),0);
    sim.spawn_loot_with_value(CubeCoord::new(-1,1,0),42);
    sim.spawn_loot_with_value(CubeCoord::new(-2,2,0),42);
    let near=sim.preview_salvage_approach(&SalvageApproachRequest{unit_ids:vec![1],target_cell_id:pack_id(-1,0)}).unwrap().unwrap();
    assert_eq!(near.unit_id,1);
    assert!(near.target.is_none());
    assert!(sim.preview_salvage_approach(&SalvageApproachRequest{unit_ids:vec![1],target_cell_id:pack_id(-2,0)}).unwrap().is_none());
    arm_test_scout(&mut sim.units[0], HexHeading::East);
    let mut events=Vec::new();
    sim.resolve_combat(&mut rng,&mut events);
    assert!(events.iter().any(|e|matches!(e,SimEvent::Attack{attacker_id:1,..})));
}

#[test]
fn formation_detours_around_intermediate_contact_without_splitting() {
    let mut sim=make_test_state();
    let mut second=sim.units[0].clone();
    second.id=3;
    second.pos=CubeCoord::new(1,-1,0);
    second.stats=unit_stats_for(AiArchetype::Dreadnaught,3);
    sim.units.push(second);
    let contact=CubeCoord::new(2,-2,0);
    sim.units[1].pos=contact;
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1,3],targets:vec![pack_id(3,0)]};
    let preview=sim.preview_route(&request).unwrap();
    let steps=preview.legs[0].steps.as_ref().unwrap();
    assert!(steps.len()>3);
    for step in steps {
        assert_ne!((step.cell.q,step.cell.r),(contact.x,contact.z));
        assert!(step.occupied_cells.as_ref().unwrap().iter().all(|p|(p.q,p.r)!=(contact.x,contact.z)));
    }
    let expected=steps[0].cell.clone();
    let expected_heading=steps[0].heading.unwrap();
    let body=super::formation_body::FormationBody::join(&sim.grid,&[&sim.units[0],&sim.units[2]],&sim.movement_blockers(&[1,3],BlockerKnowledge::Actual)).unwrap();
    let expected_members=body.member_cells(super::formation_body::BodyPose::at(CubeCoord::new(expected.q,-expected.q-expected.r,expected.r),expected_heading));
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1,3],to_cell_id:request.targets[0]}];
    let mut events=Vec::new();
    sim.move_formations(&mut events);
    assert_eq!((sim.units[0].pos.x,sim.units[0].pos.z),(expected.q,expected.r));
    assert_eq!(sim.units[2].pos,expected_members.iter().find(|(id,_,_)|*id==3).unwrap().1);
    assert_eq!(sim.units[2].heading,expected_heading);
    assert_eq!(events.iter().filter(|e|matches!(e,SimEvent::UnitMoved{..})).count(),2);
}

#[test]
fn campaign_singleton_follows_preview_around_contact() {
    let mut sim=make_test_state();
    sim.units[1].pos=CubeCoord::new(1,-1,0);
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(2,0),pack_id(3,0)]};
    let preview=sim.preview_route(&request).unwrap();
    let steps=preview.legs[0].steps.as_ref().unwrap();
    assert_eq!(steps.len(),3);
    assert_eq!(preview.legs[1].steps.as_ref().unwrap().len(),1);
    let expected:Vec<_>=steps.iter().take(preview.movement_range as usize).map(|s|s.cell.id.clone()).collect();
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:request.targets[0]}];
    let mut events=Vec::new();
    sim.move_formations(&mut events);
    let actual:Vec<_>=events.iter().filter_map(|e|match e {SimEvent::UnitMoved{unit_id:1,to,..}=>Some(to.id.clone()),_=>None}).collect();
    assert_eq!(actual,expected);
}
#[test]
fn hidden_contact_does_not_leak_into_route_preview() {
    let mut sim=make_test_state();
    let target=CubeCoord::new(5,-5,0);
    sim.units[1].pos=target;
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(5,0)]};
    let preview=sim.preview_route(&request).unwrap();
    assert!(preview.legs[0].steps.as_ref().unwrap().last().unwrap().uncertain);
    sim.units[1].pos=CubeCoord::new(-5,5,0);
    assert_eq!(serde_json::to_value(preview).unwrap(),serde_json::to_value(sim.preview_route(&request).unwrap()).unwrap());
    assert!(sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:vec![2],targets:vec![pack_id(0,0)]}).is_err());
}

#[test]
fn campaign_sensor_range_is_bounded_and_active_scan_is_local() {
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.grid=Grid::new(22);
    for team in &mut sim.knowledge {
        team.beliefs=vec![CellBelief::prior();sim.grid.cells.len()];
    }
    sim.units[1].pos=CubeCoord::new(22,-22,0);
    let mut second=sim.units[0].clone();
    second.id=3;
    second.pos=CubeCoord::new(17,-17,0);
    sim.units.push(second);
    let mut rng=ChaCha8Rng::seed_from_u64(71);
    let active=sim.scan_team_with_rng(0,ScanMode::Active,Some(1),&mut rng);
    assert!(!active.is_empty());
    assert!(active.iter().all(|u|{
        let coord=sim.grid.cells[sim.grid.cell_index(u.cell_id.parse().unwrap()).unwrap()].coord;
        spatial_distance(&coord,&sim.units[0].pos)<=13.0
    }));
    let passive=sim.scan_team_with_rng(0,ScanMode::Passive,None,&mut rng);
    assert!(passive.iter().all(|u|{
        let coord=sim.grid.cells[sim.grid.cell_index(u.cell_id.parse().unwrap()).unwrap()].coord;
        sim.units.iter().any(|ship|ship.team_id==0&&spatial_distance(&coord,&ship.pos)<=f64::from(ship.stats.scan_range+5))
    }));
    let far=sim.grid.cell_index(pack_id(-22,0)).unwrap();
    assert_eq!(sim.knowledge[0].beliefs[far].enemy,BASE_ENEMY_PRIOR);
    assert_eq!(sim.knowledge[0].beliefs[far].loot,BASE_LOOT_PRIOR);
}

#[test]
fn campaign_contact_memory_retains_only_last_observation_then_expires() {
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.units[1].pos=CubeCoord::new(3,-3,0);
    sim.scan_team_visual(0);
    sim.update_contact_memory();
    assert!(sim.snapshot().last_contacts.is_empty());
    let old=sim.units[1].pos;
    sim.turn=1;
    sim.units[0].pos=CubeCoord::new(-2,2,0);
    sim.units[1].pos=CubeCoord::new(5,-5,0);
    sim.scan_team_visual(0);
    sim.update_contact_memory();
    let last=sim.snapshot().last_contacts;
    assert_eq!(last.len(),1);
    assert_eq!(last[0].seen_turn,0);
    assert_eq!(last[0].pos.id,pack_id(old.x,old.z).to_string());
    let i=sim.grid.cell_index(pack_id(old.x,old.z)).unwrap();
    assert_eq!(sim.knowledge[0].beliefs[i].enemy,BASE_ENEMY_PRIOR);
    sim.turn=5;
    sim.update_contact_memory();
    assert!(sim.snapshot().last_contacts.is_empty());
}


#[test]
fn campaign_visibility_is_circular_and_uses_fitted_range() {
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.units[0].stats.scan_range=4;
    // Both are five movement steps away, but the first is physically closer.
    sim.units[1].pos=CubeCoord::new(2,-5,3);
    assert!(!sim.is_directly_visible(0,sim.units[1].pos));
    sim.units[0].stats.scan_range=5;
    assert!(sim.is_directly_visible(0,sim.units[1].pos));
    sim.units[0].stats.scan_range=7;
    sim.grid=Grid::new(12);
    let size=sim.grid.cells.len();
    for k in &mut sim.knowledge { k.beliefs=vec![CellBelief::prior();size]; }
    sim.units[1].pos=CubeCoord::new(4,-8,4);
    assert_eq!(cube_distance(&sim.units[0].pos,&sim.units[1].pos),8);
    assert!(sim.is_directly_visible(0,sim.units[1].pos));
    assert!(sim.movement_blockers(&[1],BlockerKnowledge::FleetAi(0)).contains(&sim.units[1].pos));
    sim.scan_team_visual(0);
    let idx=sim.grid.cell_index(pack_id(4,4)).unwrap();
    assert_eq!(sim.knowledge[0].beliefs[idx].enemy,1.0);
}

#[test]
fn campaign_scan_emission_does_not_overwrite_direct_observation() {
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.scan_team_visual(0);
    let enemy=sim.units[1].clone();
    sim.reveal_active_scan(&enemy,&mut Vec::new());
    let idx=sim.grid.cell_index(pack_id(enemy.pos.x,enemy.pos.z)).unwrap();
    assert_eq!(sim.knowledge[0].beliefs[idx].enemy,1.0);
}

#[test]
fn all_campaign_salvage_is_passable_without_automatic_collection() {
    for kind in [LootKind::FloatingCargo,LootKind::SealedContainer,LootKind::MilitaryCache,LootKind::Wreck] {
        let mut sim=make_test_state();
        sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
        sim.units.truncate(1);
        let middle=CubeCoord::new(1,-1,0);
        let goal=CubeCoord::new(2,-2,0);
        sim.spawn_loot_with_value(middle,32);
        sim.spawn_loot_with_value(goal,42);
        for node in &mut sim.loot {node.kind=kind;node.required=kind.required();}
        let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(goal.x,goal.z)]};
        let before=serde_json::to_value(sim.preview_route(&request).unwrap()).unwrap();
        let steps=sim.preview_route(&request).unwrap().legs.remove(0).steps.unwrap();
        assert_eq!(steps.len(),2);
        assert_eq!((steps[0].cell.q,steps[0].cell.r),(middle.x,middle.z));
        for knowledge in [BlockerKnowledge::Actual,BlockerKnowledge::Preview(0),BlockerKnowledge::FleetAi(0)] {
            let blocked=sim.movement_blockers(&[1],knowledge);
            assert!(!blocked.contains(&middle)&&!blocked.contains(&goal));
        }
        sim.loot[0].progress=sim.loot[0].required;
        assert_eq!(before,serde_json::to_value(sim.preview_route(&request).unwrap()).unwrap());
        sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:request.targets[0]}];
        let mut events=Vec::new();
        sim.move_formations(&mut events);
        sim.resolve_deliberate_loot(&mut events);
        assert_eq!(sim.units[0].pos,goal);
        assert_eq!(sim.units[0].inventory_used,0);
        assert!(sim.loot.iter().all(|l|!l.claimed));
    }
}

#[test]
fn hidden_salvage_does_not_change_preview_or_execution() {
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.units.truncate(1);
    sim.units[0].stats.scan_range=0;
    let target=CubeCoord::new(1,-1,0);
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(1,0)]};
    let before=serde_json::to_value(sim.preview_route(&request).unwrap()).unwrap();
    sim.spawn_loot_with_value(target,32);
    assert_eq!(before,serde_json::to_value(sim.preview_route(&request).unwrap()).unwrap());
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:request.targets[0]}];
    sim.move_formations(&mut Vec::new());
    assert_eq!(sim.units[0].pos,target);
}

#[test]
fn opening_reveals_contents_then_placement_claims_once() {
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.units.truncate(1);
    sim.units[0].stats.inventory_slots=4;
    let pos=CubeCoord::new(1,-1,0);
    let id=sim.spawn_loot_with_value(pos,42);
    let module=ModuleCargo{kind:equipment::ModuleKind::AdvancedSensors,integrity:90,owned_id:None};
    sim.spawn_module(pos,module);
    let required=sim.loot[0].required;
    sim.loot[1].container_id=id;
    sim.loot[1].required=required;
    let module_id=sim.loot[1].id;
    let mut events=Vec::new();
    assert_eq!(sim.snapshot().loot.len(),1);
    assert_eq!(sim.snapshot().loot[0].value,0);
    for step in 1..=required {
        sim.loot_orders=vec![formation::LootOrder{unit_id:1,loot_id:id,cargo_cell:None}];
        sim.resolve_deliberate_loot(&mut events);
        assert_eq!(sim.loot[0].progress,step);
        assert_eq!(sim.units[0].inventory_used,0);
        // No order on the intervening turn: progress persists but does not advance.
        sim.resolve_deliberate_loot(&mut events);
        assert_eq!(sim.loot[0].progress,step);
    }
    assert_eq!(sim.snapshot().loot[0].value,42);
    assert_eq!(sim.snapshot().loot[1].module,Some(module));
    for cell in [1,2,2] {
        sim.loot_orders=vec![formation::LootOrder{unit_id:1,loot_id:module_id,cargo_cell:Some(cell)}];
        sim.resolve_deliberate_loot(&mut events);
    }
    assert_eq!(sim.units[0].inventory_used,2);
    assert_eq!(sim.units[0].cargo[0].cell,2);
    assert_eq!(sim.units[0].module_cargo,vec![module]);
    assert!(!sim.loot[0].claimed);
    assert!(sim.loot[1].claimed);
    assert_eq!(events.iter().filter(|e|matches!(e,SimEvent::ModuleRecovered{..})).count(),1);
    // Destruction prevents subsequent collection.
    sim.units[0].hp=0;
    sim.loot_orders=vec![formation::LootOrder{unit_id:1,loot_id:id,cargo_cell:Some(0)}];
    sim.resolve_deliberate_loot(&mut events);
    assert!(!sim.loot[0].claimed);
}

#[test]
fn campaign_blocked_route_does_not_collect_unreached_salvage() {
    let mut sim = make_test_state();
    sim.environment = Some(DeploymentEnvironment::for_encounter(42, 42));
    sim.units[0].stats.scan_range = 0;
    sim.units[1].pos = CubeCoord::new(1, -1, 0);
    let goal = CubeCoord::new(2, -2, 0);
    let loot = sim.spawn_loot_with_value(goal, 55);
    let request = RouteRequest{arrival_heading:None,unit_ids: vec![1], targets: vec![pack_id(goal.x,goal.z)] };
    let preview = sim.preview_route(&request).unwrap();
    assert_eq!(preview.legs[0].steps.as_ref().unwrap().len(),2);
    sim.formation_moves = vec![FormationMove{arrival_heading:None,unit_ids: vec![1], to_cell_id: request.targets[0] }];
    let mut events = Vec::new();
    sim.move_formations(&mut events);
    assert_eq!(sim.units[0].pos,CubeCoord::new(0,0,0));
    assert_eq!(sim.units[0].inventory_used,0);
    assert!(!sim.loot.iter().find(|l|l.id==loot).unwrap().claimed);
    assert!(!events.iter().any(|e|matches!(e,SimEvent::LootRecovered { unit_id:1,.. })));
}

#[test]
fn reinforced_cargo_survives_wrecks_more_often_and_with_less_damage() {
    let mut ordinary=0;
    let mut protected=0;
    for seed in 0..64 {
        let mut sim=make_test_state();
        sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
        sim.units.truncate(1);
        let unit=&mut sim.units[0];
        unit.archetype=AiArchetype::Dreadnaught;
        unit.stats.inventory_slots=8;
        unit.hp=0;
        let module=ModuleCargo{kind:equipment::ModuleKind::AdvancedSensors,integrity:100,owned_id:None};
        unit.cargo=vec![CargoItem{loot_id:99,cell:0,size:2,value:0,module:Some(module)}];
        sim.drop_destroyed_modules(&mut ChaCha8Rng::seed_from_u64(seed), &[]);
        ordinary+=sim.loot.iter().filter_map(|l|l.module).map(|m|u32::from(m.integrity)).sum::<u32>();
        sim.loot.clear();sim.units[0].cargo[0].cell=6;
        sim.drop_destroyed_modules(&mut ChaCha8Rng::seed_from_u64(seed), &[]);
        protected+=sim.loot.iter().filter_map(|l|l.module).map(|m|u32::from(m.integrity)).sum::<u32>();
    }
    assert!(protected>ordinary);
}

#[test]
fn immediate_cargo_checks_adjacency_ownership_and_revision_without_ticking() {
    use formation::CargoAction;
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.units[0].stats.inventory_slots=4;
    sim.units[1].stats.inventory_slots=4;
    let pos=CubeCoord::new(1,-1,0);
    let id=sim.spawn_loot_with_value(pos,42);
    let take=|unit_id,cell|CargoAction::Take{unit_id,loot_id:id,cell};
    assert!(sim.cargo_action(0,take(1,0)).is_err()); // sealed
    sim.loot[0].progress=sim.loot[0].required;
    sim.units[1].pos=pos;
    assert!(sim.cargo_action(0,take(2,0)).is_err()); // hostile
    sim.units[1].team_id=0;
    sim.units[1].pos=CubeCoord::new(4,-4,0);
    assert!(sim.cargo_action(0,take(2,0)).is_err()); // remote
    sim.units[1].pos=CubeCoord::new(2,-2,0);
    assert!(sim.cargo_action(0,take(2,9)).is_err()); // no space
    assert_eq!(sim.revision(),0);
    let snapshot=sim.cargo_action(0,take(2,0)).unwrap();
    assert_eq!(snapshot.turn,0);
    assert_eq!(sim.revision(),1);
    assert!(sim.cargo_action(0,take(2,1)).is_err()); // stale
    assert!(sim.cargo_action(1,take(1,1)).is_err()); // already claimed
    assert_eq!(sim.revision(),1);
    assert_eq!(sim.units[1].inventory_used,1);
    assert_eq!(sim.units[0].inventory_used,0);
}

#[test]
fn credit_stacks_merge_from_salvage_repacking_and_adjacent_ships() {
    use formation::CargoAction;
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    let pos=CubeCoord::new(1,-1,0);
    sim.units[0].pos=CubeCoord::new(0,0,0);
    sim.units[1].pos=pos;
    sim.units[1].team_id=0;
    sim.units[0].stats.inventory_slots=2;
    sim.units[1].stats.inventory_slots=1;
    let ids:Vec<_>=[11,22,33,44].into_iter().map(|value|sim.spawn_loot_with_value(pos,value)).collect();
    for node in &mut sim.loot {node.progress=node.required;}
    let take=|unit_id,loot_id,cell|CargoAction::Take{unit_id,loot_id,cell};
    sim.cargo_action(0,take(1,ids[0],0)).unwrap();
    sim.cargo_action(1,take(1,ids[1],1)).unwrap();
    let combined=sim.cargo_action(2,take(1,ids[2],0)).unwrap();
    assert_eq!(combined.turn,0);
    assert_eq!(sim.units[0].inventory_used,2); // full hold can still accept credits
    assert_eq!(sim.units[0].cargo[0].value,44);
    assert!(combined.events.iter().any(|e|matches!(e,SimEvent::LootRecovered{value:33,..})));
    let packed=sim.cargo_action(3,CargoAction::Move{unit_id:1,loot_id:ids[1],cell:Some(0)}).unwrap();
    assert!(packed.events.is_empty()); // same hold must not change the money ledger
    assert_eq!(sim.units[0].inventory_used,1);
    assert_eq!(sim.units[0].cargo[0].value,66);
    sim.cargo_action(4,take(2,ids[3],0)).unwrap();
    let transfer=CargoAction::Transfer{from_unit:1,to_unit:2,loot_id:ids[0],cell:0};
    sim.units[1].pos=CubeCoord::new(4,-4,0);
    assert!(sim.cargo_action(5,transfer.clone()).is_err());
    sim.units[1].pos=pos;
    let transferred=sim.cargo_action(5,transfer).unwrap();
    assert_eq!(transferred.turn,0);
    assert_eq!(sim.units[0].inventory_used,0);
    assert_eq!(sim.units[1].inventory_used,1);
    assert_eq!(sim.units[1].cargo[0].loot_id,ids[3]);
    assert_eq!(sim.units[1].cargo[0].value,110);
    assert!(transferred.events.iter().any(|e|matches!(e,SimEvent::CargoRelocated{value:66,destination:Some(2),..})));
    let discarded=sim.cargo_action(6,CargoAction::Move{unit_id:2,loot_id:ids[3],cell:None}).unwrap();
    assert_eq!(sim.units[1].inventory_used,0);
    assert!(discarded.loot.iter().any(|l|!l.claimed&&l.value==110&&l.progress==l.required));
    assert_eq!(sim.revision(),7);
}

#[test]
fn credit_stacking_rejects_modules_and_overflow_without_mutation() {
    use formation::CargoAction;
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    let pos=sim.units[0].pos;
    sim.units[0].stats.inventory_slots=4;
    let first=sim.spawn_loot_with_value(pos,u32::MAX);
    let second=sim.spawn_loot_with_value(pos,1);
    let module=ModuleCargo{kind:equipment::ModuleKind::AdvancedSensors,integrity:100,owned_id:None};
    sim.spawn_module(pos,module);
    let module_id=sim.loot.last().unwrap().id;
    for node in &mut sim.loot {node.progress=node.required;}
    let take=|loot_id,cell|CargoAction::Take{unit_id:1,loot_id,cell};
    sim.cargo_action(0,take(first,0)).unwrap();
    sim.cargo_action(1,take(module_id,2)).unwrap();
    assert!(sim.cargo_action(2,take(second,0)).is_err()); // checked credit addition
    assert!(sim.cargo_action(2,take(second,2)).is_err()); // module occupies target
    assert!(sim.cargo_action(2,take(second,3)).is_err()); // second cell of module
    assert!(sim.cargo_action(2,CargoAction::Move{unit_id:1,loot_id:module_id,cell:Some(0)}).is_err());
    assert_eq!(sim.revision(),2);
    assert_eq!(sim.units[0].inventory_used,3);
    assert_eq!(sim.units[0].cargo[0].value,u32::MAX);
    assert_eq!(sim.units[0].module_cargo,vec![module]);
    assert!(!sim.loot.iter().find(|l|l.id==second).unwrap().claimed);
}

#[test]
fn generated_rival_fittings_respect_hull_hardpoints() {
    let mut scout_modules=0;
    for seed in 0..64 {
        let mut rng=ChaCha8Rng::seed_from_u64(seed);
        let mut config=test_config();
        config.min_units_per_team=4;
        config.max_units_per_team=4;
        let sim=SimState::new_with_roster(&mut rng,config,None,true);
        for ship in sim.units.iter().filter(|u|u.team_id!=0) {
            for (key,module) in &ship.fitted_modules {
                assert!(equipment::hardpoints(ship.archetype).iter().any(|p| p.key == key && p.slot == module.kind.definition().slot));
                assert!(equipment::supports_slot(ship.archetype,module.kind.definition().slot));
                if ship.archetype==AiArchetype::Scout{scout_modules+=1;}
            }
        }
    }
    assert!(scout_modules>0);
}


fn footprint_at(offsets: &[(i32, i32)]) -> Footprint {
    Footprint::from_offsets(offsets.iter().map(|&(q,r)| CubeCoord::new(q,-q-r,r)).collect()).unwrap()
}

#[test]
fn footprint_requires_unique_cells_and_anchor() {
    assert!(Footprint::from_offsets(vec![]).is_none());
    assert!(Footprint::from_offsets(vec![CubeCoord::new(1,-1,0)]).is_none());
    assert!(Footprint::from_offsets(vec![CubeCoord::new(0,0,0);2]).is_none());
    let station=footprint_at(&[(0,0),(1,0),(1,-1),(0,-1),(-1,0),(-1,1),(0,1)]);
    let anchor=CubeCoord::new(2,-3,1);
    assert_eq!(station.cells_at(anchor,HexHeading::East).collect::<HashSet<_>>().len(),7);
    assert!(station.cells_at(anchor,HexHeading::East).all(|p|cube_distance(&p,&anchor)<=1));
}

#[test]
fn extended_footprint_detours_and_execution_matches_preview() {
    let mut sim=make_test_state();
    sim.units[0].archetype=AiArchetype::Dreadnaught;
    sim.units[0].hull_dimensions=AiArchetype::Dreadnaught.hull_dimensions();
    sim.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
    sim.units[0].heading=HexHeading::East;
    sim.units[1].pos=CubeCoord::new(2,-2,0);
    assert!(sim.is_occupied_by_unit(&CubeCoord::new(1,-1,0),None));
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(3,0)]};
    let preview=sim.preview_route(&request).unwrap();
    let steps=preview.legs[0].steps.as_ref().unwrap();
    assert!(steps.len()>3);
    let enemy=sim.units[1].pos;
    for step in steps {
        assert!(step.occupied_cells.as_ref().unwrap().iter().all(|p|{let c=CubeCoord::new(p.q,-p.q-p.r,p.r);c!=enemy&&sim.grid.in_bounds(&c)}));
    }
    let expected:Vec<_>=steps.iter().take(movement_steps(preview.movement_range)).map(|s|s.cell.id.clone()).collect();
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:request.targets[0]}];
    let mut events=Vec::new();
    sim.move_formations(&mut events);
    let actual:Vec<_>=events.iter().filter_map(|e|match e {SimEvent::UnitMoved{unit_id:1,formation_motion:Some(m),..}=>Some(m.pivot_to.id.clone()),_=>None}).collect();
    assert_eq!(actual,expected);
    assert!(!sim.units[0].occupies(enemy));
    assert_eq!(sim.units[0].occupied_cells().count(),2);
}

#[test]
fn remote_hull_cell_cannot_cross_map_boundary() {
    let mut sim=make_test_state();
    sim.units[0].archetype=AiArchetype::Dreadnaught;
    sim.units[0].hull_dimensions=AiArchetype::Dreadnaught.hull_dimensions();
    sim.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
    sim.units[0].heading=HexHeading::East;
    let empty=HashSet::new();
    let body=formation_body::FormationBody::join(&sim.grid,&[&sim.units[0]],&empty).unwrap();
    let mut rejected=0;
    let mut legal=0;
    for cell in &sim.grid.cells {
        for heading in HexHeading::ALL {
            let pose=formation_body::BodyPose::at(cell.coord,heading);
            let outside=body.member_cells(pose).iter().any(|(_,_,cells)|cells.iter().any(|p|!sim.grid.in_bounds(p)));
            assert_eq!(body.fits(&sim.grid,pose,&empty),!outside);
            if !outside {legal+=1;continue;}
            rejected+=1;
            for origin in sim.grid.neighbors(&cell.coord) {
                if HexHeading::from_step(&origin,&cell.coord)!=Some(heading){continue;}
                let from=formation_body::BodyPose::at(origin,heading);
                if body.fits(&sim.grid,from,&empty){
                    assert!(!body.transition_fits(&sim.grid,from,pose,&empty));
                }
            }
        }
    }
    assert!(rejected>0&&legal>0);
}

#[test]
fn hidden_body_blocks_execution_without_leaking_into_preview() {
    let mut sim=make_test_state();
    sim.units[0].stats.scan_range=0;
    sim.units[1].pos=CubeCoord::new(2,-2,0);
    sim.units[1].footprint=footprint_at(&[(0,0),(-1,0)]);
    sim.units[1].heading=HexHeading::East;
    let target=CubeCoord::new(1,-1,0);
    assert!(sim.units[1].occupies(target));
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(1,0)]};
    let preview=sim.preview_route(&request).unwrap();
    let steps=preview.legs[0].steps.as_ref().unwrap();
    assert_eq!(steps.len(),1);
    assert!(steps[0].uncertain);
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:request.targets[0]}];
    let mut events=Vec::new();
    sim.move_formations(&mut events);
    assert_eq!(sim.units[0].pos,CubeCoord::new(0,0,0));
    assert!(!events.iter().any(|e|matches!(e,SimEvent::UnitMoved{..})));
}

#[test]
fn rigid_formation_rejects_overlapping_physical_hulls() {
    let mut sim=make_test_state();
    let mut second=sim.units[0].clone();
    second.id=3;
    second.pos=sim.units[0].pos;
    sim.units[0].footprint=Footprint::for_campaign_hull(sim.units[0].archetype);
    sim.units[0].heading=HexHeading::East;
    sim.units.push(second);
    assert!(sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:vec![1,3],targets:vec![pack_id(1,0)]}).is_err());
}

#[test]
fn campaign_dreadnaughts_deploy_with_clear_oriented_footprints() {
    use std::collections::BTreeMap;
    for seed in 0..24 {
        let mut rng=ChaCha8Rng::seed_from_u64(seed);
        let sim=SimState::new_formed(&mut rng,SimConfig::default(),&BTreeMap::new(),None,true,
            DeploymentEnvironment::for_encounter(seed,seed),seed,&BTreeMap::new());
        let mut occupied=HashSet::new();
        let teams: HashSet<_> = sim.units.iter().map(|u| u.team_id).collect();
        for team in teams {
            let members: Vec<_> = sim.units.iter().filter(|u| u.team_id == team).collect();
            let ids: Vec<_> = members.iter().map(|u| u.id).collect();
            let external = sim.movement_blockers(&ids, BlockerKnowledge::Actual);
            if members.len() > 1 {
                let body = super::formation_body::FormationBody::join(&sim.grid, &members, &external)
                    .expect("compact fleet must join");
                assert!(body.physically_disjoint());
                assert!(body.fits(&sim.grid, body.pose(), &external));
            }
            for unit in members {
                for cell in unit.occupied_cells() {
                    assert!(!external.contains(&cell), "fleet overlaps external blocker at seed {seed}");
                }
            }
        }
        assert!(sim.units.iter().any(|u|u.archetype==AiArchetype::Dreadnaught));
        for unit in &sim.units {
            let count=if unit.archetype==AiArchetype::Dreadnaught {2} else {1};
            assert_eq!(unit.occupied_cells().count(),count);
            for cell in unit.occupied_cells() {
                assert!(sim.grid.in_bounds(&cell));
                occupied.insert(cell);
            }
        }
        assert!(sim.loot.iter().all(|l|!occupied.contains(&l.pos)));
        assert!(sim.exits.iter().all(|p|!occupied.contains(p)));
        for view in sim.snapshot().units {
            let unit=sim.units.iter().find(|u|u.id==view.id).unwrap();
            if unit.archetype==AiArchetype::Dreadnaught {
                let expected:Vec<_>=unit.occupied_cells().map(|p|CellRef::from_coord(&p).id).collect();
                assert_eq!(view.occupied_cells.unwrap().iter().map(|c|c.id.clone()).collect::<Vec<_>>(),expected);
            } else {assert!(view.occupied_cells.is_none());}
        }
    }
}

#[test]
fn campaign_dreadnaught_rotates_its_footprint_with_movement() {
    let mut sim=make_test_state();
    sim.units[0].archetype=AiArchetype::Dreadnaught;
    sim.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
    sim.units[0].heading=HexHeading::East;
    sim.units[0].stats=unit_stats_for(AiArchetype::Dreadnaught,3);
    let dest=CubeCoord::new(0,-1,1);
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(dest.x,dest.z)]};
    assert_eq!(sim.preview_route(&request).unwrap().legs[0].steps.as_ref().unwrap().len(),1);
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:request.targets[0]}];
    let mut events=Vec::new();
    sim.move_formations(&mut events);
    assert_eq!(sim.units[0].pos,dest);
    let cells:HashSet<_>=sim.units[0].occupied_cells().collect();
    assert_eq!(cells,HashSet::from([dest,CubeCoord::new(0,-2,2)]));
}

#[test]
fn opposing_headings_share_exact_dreadnaught_occupancy(){
    let hull=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
    let at=CubeCoord::new(0,0,0);
    for h in HexHeading::ALL{
        let cells:Vec<_>=hull.cells_at(at,h).collect();
        assert_eq!(cells.len(),2);
        assert_eq!(cells[0],at);
        assert_eq!(HexHeading::from_step(&at,&cells[1]),Some(occupancy::axis_heading(h)));
        let opposite=HexHeading::ALL[(occupancy::heading_index(h)+3)%6];
        assert_eq!(cells,hull.cells_at(at,opposite).collect::<Vec<_>>());
    }
}

#[test]
fn turning_sweeps_intermediate_cells_and_hidden_obstacles_stop_execution(){
    let mut sim=make_test_state();
    sim.units[0].archetype=AiArchetype::Dreadnaught;
    sim.units[0].hull_dimensions=AiArchetype::Dreadnaught.hull_dimensions();
    sim.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
    sim.units[0].heading=HexHeading::East;
    sim.units[0].stats.scan_range=0;
    sim.units[1].pos=CubeCoord::new(1,0,-1); // intermediate SE axis for 120° turn
    let origin=sim.units[0].pos;
    let target=CubeCoord::new(0,1,-1);
    let body=formation_body::FormationBody::join(&sim.grid,&[&sim.units[0]],&HashSet::new()).unwrap();
    let actual=sim.movement_blockers(&[1],BlockerKnowledge::Actual);
    let heading=HexHeading::from_step(&body.pose().anchor(),&target).unwrap();
    let next=formation_body::BodyPose::at(target,heading);
    assert!(body.fits(&sim.grid,next,&actual));
    assert!(!body.transition_fits(&sim.grid,body.pose(),next,&actual));
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(target.x,target.z)]};
    let preview=sim.preview_route(&request).unwrap();
    assert_eq!(preview.legs[0].steps.as_ref().unwrap().len(),1);
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1],to_cell_id:request.targets[0]}];
    sim.move_formations(&mut Vec::new());
    assert_eq!(sim.units[0].pos,origin);
    assert_eq!(sim.units[0].heading,HexHeading::East);
}

#[test]
fn shared_extraction_pose_search_matches_canonical_paths(){
    let mut sim=make_test_state();
    sim.units[0].set_hull_dimensions(AiArchetype::Dreadnaught.hull_dimensions());
    sim.units[0].heading=HexHeading::East;
    let blocked=sim.movement_blockers(&[1],BlockerKnowledge::Actual);
    let body=formation_body::FormationBody::join(&sim.grid,&[&sim.units[0]],&blocked).unwrap();
    let targets:Vec<_>=sim.grid.cells.iter().map(|c|c.coord).collect();
    let (arrivals,_)=body.search(&sim.grid,&blocked,&targets);
    for target in targets {
        let (independent,_)=body.search(&sim.grid,&blocked,&[target]);
        assert_eq!(arrivals.get(&target),independent.get(&target));
    }
}

#[test]
fn physical_hull_dimensions_rasterise_independently_of_grid_resolution() {
    use crate::hex::TICKS_PER_REFERENCE;
    let origin = CubeCoord::new(0, 0, 0);
    let scout = AiArchetype::Scout.hull_dimensions();
    let dread = AiArchetype::Dreadnaught.hull_dimensions();
    assert_eq!(scout, HullDimensions { length: 1, width: 1 });
    assert_eq!(dread, HullDimensions { length: 2, width: 1 });
    let coarse = Footprint::from_dimensions(dread, TICKS_PER_REFERENCE);
    assert_eq!(Footprint::from_dimensions(scout, TICKS_PER_REFERENCE)
        .cells_at(origin, HexHeading::East).collect::<Vec<_>>(), vec![origin]);
    assert_eq!(coarse.cells_at(origin, HexHeading::East).collect::<Vec<_>>(),
        vec![origin, CubeCoord::new(1, -1, 0)]);
    let fine = Footprint::from_dimensions(dread, TICKS_PER_REFERENCE / 2);
    let fine_scout = Footprint::from_dimensions(scout, TICKS_PER_REFERENCE / 2);
    assert!(fine_scout.cells_at(origin, HexHeading::East).count() > 1);
    assert!(fine.cells_at(origin, HexHeading::East).count()
        > fine_scout.cells_at(origin, HexHeading::East).count());
    for heading in HexHeading::ALL {
        let cells: HashSet<_> = fine.cells_at(origin, heading).collect();
        assert_eq!(cells.len(), fine.cells_at(origin, HexHeading::East).count());
        assert!(cells.contains(&origin));
        let centre_forward=coarse.cells_at(origin,heading).nth(1).unwrap();
        // Fine-grid physical midpoint is one fine cell along the undirected axis.
        assert!(cells.iter().all(|p|cells.contains(&CubeCoord::new(2*centre_forward.x-p.x,2*centre_forward.y-p.y,2*centre_forward.z-p.z))));
    }
}

#[test]
fn cached_formation_occupancy_matches_translated_member_cells() {
    use super::formation_body::{FormationBody,BodyPose};
    let mut sim=make_test_state();
    sim.units[0].archetype=AiArchetype::Dreadnaught;
    sim.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
    sim.units[0].heading=HexHeading::East;
    let mut wing=sim.units[0].clone();
    wing.id=3;
    wing.archetype=AiArchetype::Scout;
    wing.footprint=Footprint::for_campaign_hull(AiArchetype::Scout);
    wing.pos=CubeCoord::new(3,-3,0);
    sim.units.push(wing);
    let empty=HashSet::new();
    let body=FormationBody::join(&sim.grid,&[&sim.units[0],&sim.units[2]],&empty).unwrap();
    let blockers=HashSet::from([CubeCoord::new(0,0,0),CubeCoord::new(1,-2,1)]);
    let mut saw_fit=false;
    let mut saw_blocked=false;
    for cell in &sim.grid.cells {
        for heading in HexHeading::ALL {
            let pose=BodyPose::at(cell.coord,heading);
            let cells=body.member_cells(pose);
            // Both changing blockers and the grid boundary must still be
            // tested against each exact translated raster, not its envelope.
            for blocked in [&empty,&blockers] {
                let reference=cells.iter().all(|(_,_,cells)|
                    cells.iter().all(|p|sim.grid.in_bounds(p)&&!blocked.contains(p)));
                assert_eq!(body.fits(&sim.grid,pose,blocked),reference,"{pose:?}");
                saw_fit|=reference;
                saw_blocked|=!reference;
            }
        }
    }
    assert!(saw_fit&&saw_blocked);
}

#[test]
fn formation_rotates_around_shared_pivot_and_detours_when_blocked(){
    use super::formation_body::{FormationBody,BodyPose};
    let mut sim=make_test_state();
    sim.units[0].archetype=AiArchetype::Dreadnaught;
    sim.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
    sim.units[0].heading=HexHeading::East;
    sim.units[0].stats.scan_range=5;
    let mut wing=sim.units[0].clone();
    wing.id=3;wing.archetype=AiArchetype::Scout;
    wing.footprint=Footprint::for_campaign_hull(AiArchetype::Scout);
    wing.pos=CubeCoord::new(3,-3,0);
    sim.units.push(wing);
    // The scout crosses this cell during rotation about the virtual origin.
    sim.units[1].pos=CubeCoord::new(1,-3,2);
    let blocked=sim.movement_blockers(&[1,3],BlockerKnowledge::Actual);
    let body=FormationBody::join(&sim.grid,&[&sim.units[0],&sim.units[2]],&blocked).unwrap();
    let origin=body.pose().anchor();
    let target=CubeCoord::new(origin.x,origin.y-1,origin.z+1);
    let next=BodyPose::at(target,HexHeading::NorthEast);
    let mut direct=body.clone();
    assert!(direct.advance(&sim.grid,next,&HashSet::new()));
    let mut obstructed=body.clone();
    assert!(!obstructed.advance(&sim.grid,next,&blocked));
    assert_eq!(obstructed.pose(),body.pose());
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1,3],targets:vec![pack_id(target.x,target.z)]};
    let route=sim.preview_route(&request).unwrap();
    let steps=route.legs[0].steps.as_ref().unwrap();
    assert!(steps.len()>1);
    let mut replay=body.clone();
    for step in steps {
        let pose=BodyPose::at(CubeCoord::new(step.cell.q,-step.cell.q-step.cell.r,step.cell.r),step.heading.unwrap());
        assert!(replay.advance(&sim.grid,pose,&blocked));
    }
    assert_eq!(replay.pose().anchor(),target);
    assert_eq!(replay.separation_signature(replay.pose()),body.separation_signature(body.pose()));
}

#[test]
fn formation_salvage_uses_group_reach_without_splitting() {
    use formation::{CargoAction,LootOrder};
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    let mut remote=sim.units[0].clone();
    remote.id=3;
    remote.pos=CubeCoord::new(4,-4,0);
    remote.stats.inventory_slots=4;
    sim.units.push(remote);
    let loot=sim.spawn_loot_with_value(CubeCoord::new(1,-1,0),42);
    sim.loot[0].required=1;
    sim.loot_orders=vec![LootOrder{unit_id:3,loot_id:loot,cargo_cell:None}];
    sim.resolve_deliberate_loot(&mut Vec::new());
    assert_eq!(sim.loot[0].progress,0);
    sim.extraction_groups=vec![vec![1,3]];
    sim.loot_orders=vec![LootOrder{unit_id:3,loot_id:loot,cargo_cell:None}];
    sim.resolve_deliberate_loot(&mut Vec::new());
    assert_eq!(sim.loot[0].progress,1);
    sim.cargo_action(0,CargoAction::Take{unit_id:3,loot_id:loot,cell:0}).unwrap();
    assert_eq!(sim.units[2].inventory_used,1);
    assert_eq!(sim.units[0].inventory_used,0);
    assert_eq!(sim.interaction_group(3),vec![1,3]);
    sim.units[0].stats.inventory_slots=4;
    sim.cargo_action(1,CargoAction::Transfer{from_unit:3,to_unit:1,loot_id:loot,cell:0}).unwrap();
    assert_eq!(sim.units[0].inventory_used,1);
    assert_eq!(sim.units[2].inventory_used,0);
}

#[test]
fn formation_salvage_approach_reaches_loot_in_actual_arrival_pose() {
    use super::formation_body::{FormationBody,BodyPose};
    let mut sim=make_test_state();
    sim.units[1].pos=CubeCoord::new(-4,4,0);
    let mut second=sim.units[0].clone();
    second.id=3;
    second.pos=CubeCoord::new(1,-1,0);
    sim.units.push(second);
    let ids=vec![1,3];
    let target=CubeCoord::new(2,-4,2);
    let occupied=sim.movement_blockers(&ids,BlockerKnowledge::Actual);
    let members=[&sim.units[0],&sim.units[2]];
    let body=FormationBody::join(&sim.grid,&members,&occupied).unwrap();
    let (_,anchor)=navigation::approach(&sim.grid,&members,Some(&body),&occupied,target,1,|_|true).unwrap();
    let (arrivals,previous)=body.search(&sim.grid,&occupied,&[anchor]);
    let route=body.route_from_search(anchor,&arrivals,&previous).unwrap();
    let pose=route.last().copied().unwrap_or_else(||body.pose());
    assert!(body.member_cells(BodyPose::at(anchor,pose.heading)).iter().any(|(_,p,_)|cube_distance(p,&target)<=1));
}

#[test]
fn rigid_body_keeps_virtual_origin_between_live_turns_and_attrition() {
    let mut sim=make_test_state();
    let template=sim.units[0].clone();
    sim.units.clear();
    // Seed 7's mixed layout, translated into an empty fixture.
    for (id,q,r,archetype) in [(1,0,1,AiArchetype::Scout),(2,1,0,AiArchetype::Dreadnaught),
        (3,0,0,AiArchetype::Scout),(4,1,-1,AiArchetype::Scout)] {
        let mut unit=template.clone();
        unit.id=id;unit.pos=CubeCoord::new(q,-q-r,r);unit.heading=HexHeading::NorthEast;
        unit.archetype=archetype;unit.footprint=Footprint::for_campaign_hull(archetype);
        unit.stats.movement_range=1;
        sim.units.push(unit);
    }
    let ids=vec![1,2,3,4];
    sim.extraction_groups=vec![ids.clone()];
    let mut origin=sim.formation_origin(&ids).unwrap();
    let initial_origin=origin.clone();
    let directions=[(1,0),(0,1),(-1,1),(-1,0),(0,-1),(1,-1)];
    let mut signature=None;
    for (dq,dr) in directions {
        let target=pack_id(origin.q+dq,origin.r+dr);
        let preview=sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:ids.clone(),targets:vec![target]}).unwrap();
        assert_eq!(preview.origin.id,origin.id);
        let steps=preview.legs[0].steps.as_ref().unwrap();
        assert_eq!(steps.len(),1);
        sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:ids.clone(),to_cell_id:target}];
        sim.move_formations(&mut Vec::new());
        let body=&sim.formation_bodies[&ids];
        let separation=body.separation_signature(body.pose());
        if let Some(previous)=&signature {assert_eq!(previous,&separation);}
        signature=Some(separation);
        origin=sim.formation_origin(&ids).unwrap();
        assert_eq!(origin.id,target.to_string());
    }
    assert_eq!(origin.id,initial_origin.id);
    let survivors:Vec<_>=sim.units.iter().filter(|u|u.id!=2).map(|u|(u.id,u.pos)).collect();
    sim.units.retain(|u|u.id!=2);
    sim.retain_live_bodies();
    assert_eq!(sim.formation_origin(&[1,3,4]).unwrap().id,origin.id);
    assert_eq!(survivors,sim.units.iter().map(|u|(u.id,u.pos)).collect::<Vec<_>>());
}

#[test]
fn surviving_formation_can_move_through_its_own_wreck() {
    use super::formation_body::FormationBody;
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    let template=sim.units[0].clone();
    sim.units.clear();
    // Seed 17 at the instant of the first loss, translated to the fixture origin.
    for (id,q,r,archetype) in [(1,-1,1,AiArchetype::Scout),(2,-1,0,AiArchetype::Dreadnaught),
        (3,0,-1,AiArchetype::Dreadnaught),(4,0,1,AiArchetype::Scout),(5,1,0,AiArchetype::Scout)] {
        let mut u=template.clone();
        u.id=id;u.pos=CubeCoord::new(q,-q-r,r);u.heading=HexHeading::West;
        u.archetype=archetype;u.footprint=Footprint::for_campaign_hull(archetype);
        u.stats.movement_range=1;sim.units.push(u);
    }
    let ids=vec![1,2,3,4,5];
    let body=FormationBody::join(&sim.grid,&sim.units.iter().collect::<Vec<_>>(),&HashSet::new()).unwrap();
    assert_eq!(body.pose().anchor(),CubeCoord::new(0,0,0));
    sim.formation_bodies.insert(ids,body);
    let wreck=sim.units[0].pos;
    sim.units.remove(0);
    sim.spawn_loot_with_value(wreck,32);
    sim.loot[0].kind=LootKind::Wreck;
    sim.loot[0].required=LootKind::Wreck.required();
    sim.retain_live_bodies();
    let ids=vec![2,3,4,5];
    let target=pack_id(-1,0);
    let preview=sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:ids.clone(),targets:vec![target]}).unwrap();
    assert_eq!(preview.legs[0].steps.as_ref().unwrap().len(),1);
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:ids.clone(),to_cell_id:target}];
    sim.move_formations(&mut Vec::new());
    assert_eq!(sim.formation_origin(&ids).unwrap().id,target.to_string());
    assert_eq!(sim.units.iter().find(|u|u.id==4).unwrap().pos,wreck);
    assert!(!sim.loot[0].claimed);
}

#[test]
fn fitted_scout_fires_each_weapon_only_into_forward_arc() {
    let mut sim = make_test_state();
    arm_test_scout(&mut sim.units[0], HexHeading::West);
    sim.units[1].pos = CubeCoord::new(1,-1,0);
    sim.units[1].fitted_modules.clear();
    let mut rng = ChaCha8Rng::seed_from_u64(42);
    let mut events = Vec::new();
    sim.resolve_combat(&mut rng, &mut events);
    assert!(events.is_empty());
    sim.units[0].heading = HexHeading::East;
    sim.resolve_combat(&mut rng, &mut events);
    assert_eq!(events.iter().filter(|e| matches!(e, SimEvent::Attack { attacker_id: 1, base_damage: 1, .. })).count(), 8);
    for socket in ["weapon-negative-x", "weapon-positive-x"] {
        assert_eq!(events.iter().filter(|e| matches!(e, SimEvent::Attack { attacker_id: 1, firing_hardpoint: Some(key), .. } if key == socket)).count(), 4);
    }
}

#[test]
fn unarmed_units_do_not_fire_but_remain_targets() {
    let mut sim = make_test_state();
    sim.units[0].fitted_modules.clear();
    sim.units[1].pos = CubeCoord::new(1, -1, 0);
    arm_test_scout(&mut sim.units[1], HexHeading::West);
    let mut rng = ChaCha8Rng::seed_from_u64(42);
    let mut events = Vec::new();
    sim.resolve_combat(&mut rng, &mut events);
    assert!(!events.iter().any(|e| matches!(e, SimEvent::Attack { attacker_id: 1, .. })));
    assert!(events.iter().any(|e| matches!(e, SimEvent::Attack { attacker_id: 2, target_id: 1, .. })));
}

#[test]
fn reachability_response_matches_route_budget_and_member_geometry() {
    let mut sim=make_test_state();
    sim.units.retain(|u|u.team_id==0);
    sim.units[0].stats.movement_range=2;
    let request=ReachabilityRequest{unit_ids:vec![1]};
    let result=sim.preview_reachability_with_horizon(&request,0,false).unwrap();
    assert_eq!(result.step_budget,movement_steps(2) as u32);
    assert!(result.poses.iter().any(|p|p.steps>0));
    assert_eq!(serde_json::to_value(&result).unwrap(),
        serde_json::to_value(sim.preview_reachability_with_horizon(&request,0,false).unwrap()).unwrap());
    for pose in &result.poses {
        assert!(pose.steps<=result.step_budget);
        let route=sim.preview_route(&RouteRequest{arrival_heading:None,unit_ids:vec![1],targets:vec![pack_id(pose.pivot.q,pose.pivot.r)]}).unwrap();
        assert!(route.legs[0].steps.as_ref().unwrap().len()<=pose.steps as usize);
        let members=&result.geometry.iter().find(|g|g.heading==pose.heading).unwrap().members;
        assert_eq!(members.len(),1);
        assert_eq!(members[0].unit_id,1);
        assert!(!members[0].occupied_cells.is_empty());
    }
    for destination in &result.destinations {
        assert!(!destination.pose_indices.is_empty());
        let mut last=0;
        for &index in &destination.pose_indices {
            let pose=&result.poses[index as usize];
            assert!(pose.steps>0 && pose.steps>=last);
            last=pose.steps;
            assert!(result.geometry.iter().find(|g|g.heading==pose.heading).unwrap().members.iter().any(|m|m.occupied_cells.iter().any(|c|pose.pivot.q+c.q==destination.cell.q&&pose.pivot.r+c.r==destination.cell.r)));
        }
    }
    for (index,pose) in result.poses.iter().enumerate().filter(|(_,p)|p.steps>0) {
        for cell in result.geometry.iter().find(|g|g.heading==pose.heading).unwrap().members.iter().flat_map(|m|m.occupied_cells.iter()) {
            assert!(result.destinations.iter().any(|d|d.cell.q==pose.pivot.q+cell.q&&d.cell.r==pose.pivot.r+cell.r&&d.pose_indices.contains(&(index as u32))));
        }
    }
    sim.units[0].stats.movement_range=0;
    let hold=sim.preview_reachability_with_horizon(&request,0,false).unwrap();
    assert_eq!(hold.step_budget,0);
    assert!(hold.destinations.is_empty());
    assert_eq!(hold.poses.len(),1);
    assert_eq!(hold.poses[0].pivot.id,hold.origin.pivot.id);
    assert!(sim.preview_reachability(&ReachabilityRequest{unit_ids:vec![1,1]}).is_err());
    assert!(sim.preview_reachability(&ReachabilityRequest{unit_ids:vec![99]}).is_err());
}

#[test]
fn reachability_is_independent_of_hidden_enemy_positions() {
    let mut sim=make_test_state();
    sim.units[0].stats.movement_range=2;
    sim.units[0].stats.scan_range=0;
    let request=ReachabilityRequest{unit_ids:vec![1]};
    let near=CubeCoord::new(1,-1,0);
    let far=CubeCoord::new(5,-5,0);
    let near_id=pack_id(near.x,near.z).to_string();
    sim.units[1].pos=far;
    assert!(!sim.is_directly_visible(0,far));
    let baseline=sim.preview_reachability_with_horizon(&request,0,false).unwrap();
    assert!(baseline.poses.iter().any(|p|p.pivot.id==near_id));
    sim.units[1].pos=near;
    assert!(!sim.is_directly_visible(0,near));
    assert!(sim.movement_blockers(&[1],BlockerKnowledge::Actual).contains(&near));
    assert_eq!(serde_json::to_value(&baseline).unwrap(),
        serde_json::to_value(sim.preview_reachability_with_horizon(&request,0,false).unwrap()).unwrap(),
        "hidden enemy occupancy must not change any reachability response field");

    // Compare again with identical sensor coverage, now sufficient to see
    // the nearby enemy. A visible blocker must actually remove poses.
    sim.units[0].stats.scan_range=5;
    assert!(sim.is_directly_visible(0,near));
    let blocked=sim.preview_reachability_with_horizon(&request,0,false).unwrap();
    assert!(!blocked.poses.iter().any(|p|p.pivot.id==near_id));
    sim.units[1].pos=far;
    let clear=sim.preview_reachability_with_horizon(&request,0,false).unwrap();
    assert!(clear.poses.iter().any(|p|p.pivot.id==near_id));
}

#[test]
fn explicit_arrival_heading_is_used_by_movement_resolution() {
    let mut sim=make_test_state();
    sim.units.retain(|u|u.id==1);
    sim.units[0].stats.movement_range=4;
    let result=sim.preview_reachability(&ReachabilityRequest{unit_ids:vec![1]}).unwrap();
    let pose=result.poses.iter().find(|p|p.steps>0 && result.poses.iter().any(|other|other.pivot.id==p.pivot.id && other.heading!=p.heading && other.steps<p.steps)).expect("alternative arrival heading");
    let target=pack_id(pose.pivot.q,pose.pivot.r);
    let heading=pose.heading;
    let route=sim.preview_route(&RouteRequest{arrival_heading:Some(heading),unit_ids:vec![1],targets:vec![target]}).unwrap();
    let steps=route.legs[0].steps.as_ref().unwrap();
    assert_eq!(steps.len(),pose.steps as usize);
    assert_eq!(steps.last().unwrap().heading,Some(heading));
    sim.formation_moves=vec![FormationMove{arrival_heading:Some(heading),unit_ids:vec![1],to_cell_id:target}];
    sim.move_formations(&mut Vec::new());
    assert_eq!(sim.units[0].heading,heading);
    assert_eq!(sim.formation_origin(&[1]).unwrap().id,target.to_string());
}


#[test]
fn visible_planning_extends_reachability_without_changing_turn_budget() {
    let mut sim=make_test_state();
    sim.units.retain(|u|u.id==1);
    sim.units[0].stats.movement_range=1;
    sim.units[0].stats.scan_range=5;
    let request=ReachabilityRequest{unit_ids:vec![1]};
    let immediate=sim.preview_reachability_with_horizon(&request,0,false).unwrap();
    let extended=sim.preview_reachability_with_horizon(&request,0,true).unwrap();
    assert_eq!(immediate.step_budget,extended.step_budget);
    assert!(extended.poses.iter().any(|p|p.steps>extended.step_budget));
    assert!(extended.poses.iter().filter(|p|p.steps>extended.step_budget).all(|p|!p.uncertain));
    assert_eq!(serde_json::to_value(&immediate.poses).unwrap(),
        serde_json::to_value(extended.poses.iter().filter(|p|p.steps<=extended.step_budget).collect::<Vec<_>>()).unwrap());
    for pose in extended.poses.iter().filter(|p|p.steps>extended.step_budget) {
        let route=sim.preview_route(&RouteRequest{arrival_heading:Some(pose.heading),unit_ids:vec![1],
            targets:vec![pack_id(pose.pivot.q,pose.pivot.r)]}).unwrap();
        assert_eq!(route.legs[0].steps.as_ref().unwrap().len(),pose.steps as usize);
    }
}


#[test]
fn normalised_reachability_matches_body_geometry() {
    for archetype in [AiArchetype::Scout,AiArchetype::Dreadnaught,AiArchetype::Capital] {
        let mut sim=make_test_state();
        sim.units.retain(|u|u.id==1);
        sim.units[0].archetype=archetype;
        sim.units[0].hull_dimensions=archetype.hull_dimensions();
        sim.units[0].stats.movement_range=2;
        sim.units[0].stats.scan_range=5;
        let request=ReachabilityRequest{unit_ids:vec![1]};
        let result=sim.preview_reachability_with_horizon(&request,0,true).unwrap();
        let blocked=sim.movement_blockers(&[1],BlockerKnowledge::Preview(0));
        let body=sim.body_for_members(&[&sim.units[0]],&blocked).unwrap();
        for pose in std::iter::once(&result.origin).chain(result.poses.iter()) {
            let pivot=CubeCoord::new(pose.pivot.q,-pose.pivot.q-pose.pivot.r,pose.pivot.r);
            let actual=body.member_cells(super::formation_body::BodyPose::at(pivot,pose.heading));
            let g=result.geometry.iter().find(|g|g.heading==pose.heading).unwrap();
            assert_eq!(actual.len(),g.members.len());
            for ((id,at,cells),m) in actual.iter().zip(&g.members) {
                assert_eq!(*id,m.unit_id);
                assert_eq!((at.x,at.z),(pivot.x+m.cell.q,pivot.z+m.cell.r));
                assert_eq!(cells.iter().map(|c|(c.x,c.z)).collect::<Vec<_>>(),
                    m.occupied_cells.iter().map(|c|(pivot.x+c.q,pivot.z+c.r)).collect::<Vec<_>>());
            }
        }
    }
}

#[test]
#[ignore = "informational native release benchmark"]
fn benchmark_visible_planning() {
    use std::time::Instant;
    for (name, hulls) in [
        ("scout", vec![AiArchetype::Scout]),
        ("capital", vec![AiArchetype::Capital]),
        ("mixed", vec![AiArchetype::Capital,AiArchetype::Dreadnaught,AiArchetype::Scout,AiArchetype::Scout]),
    ] {
        for radius in [24,48,96] {
            for scan in [4,8,16] {
                let mut sim=make_test_state();
                sim.grid=Grid::new(radius);
                sim.units.retain(|u|u.id==1);
                let template=sim.units[0].clone();
                sim.units.clear();
                for (i,&archetype) in hulls.iter().enumerate() {
                    let mut unit=template.clone();
                    unit.id=i as u32+1;
                    unit.archetype=archetype;
                    unit.hull_dimensions=archetype.hull_dimensions();
                    unit.pos=CubeCoord::new(0,-(i as i32)*5,(i as i32)*5);
                    unit.stats.movement_range=if name=="scout"{3}else{1};
                    unit.stats.scan_range=scan;
                    sim.units.push(unit);
                }
                let request=ReachabilityRequest{unit_ids:sim.units.iter().map(|u|u.id).collect()};
                for extended in [false,true] {
                    let mut compute=Vec::new();
                    let mut serialise=Vec::new();
                    let (mut bytes,mut poses,mut destinations)=(0,0,0);
                    for _ in 0..7 {
                        let start=Instant::now();
                        let result=sim.preview_reachability_with_horizon(&request,0,extended).expect("benchmark body");
                        compute.push(start.elapsed().as_nanos());
                        poses=result.poses.len();
                        destinations=result.destinations.len();
                        let start=Instant::now();
                        let json=serde_json::to_vec(&result).unwrap();
                        serialise.push(start.elapsed().as_nanos());
                        bytes=json.len();
                        std::hint::black_box(json);
                    }
                    compute.sort_unstable();serialise.sort_unstable();
                    println!("VISIBLE_BENCH {name} radius={radius} scan={scan} extended={extended} poses={poses} destinations={destinations} bytes={bytes} compute_us={:.3} serialise_us={:.3}",compute[3] as f64/1000.0,serialise[3] as f64/1000.0);
                }
            }
        }
    }
}

#[test]
fn normal_salvage_includes_rare_equipment() {
    use equipment::ModuleKind;

    for formed in [false, true] {
        for campaign in [false, true] {
            let mut sim = make_test_state();
            sim.module_salvage = true;
            let mut rng = ChaCha8Rng::seed_from_u64(269);
            let mut counts = [0u32; 4];
            for _ in 0..4096 {
                sim.loot.clear();
                sim.spawn_loot(&mut rng, CubeCoord::new(0, 0, 0), formed, campaign);
                for module in sim.loot.iter().filter_map(|item| item.module) {
                    let index = match module.kind {
                        ModuleKind::StockWeapon => 0,
                        ModuleKind::StockEngine => 1,
                        ModuleKind::ImprovedWeapon => 2,
                        ModuleKind::ImprovedPropulsion => 3,
                        other => panic!("unexpected normal salvage module: {:?}", other),
                    };
                    counts[index] += 1;
                }
            }
            assert!(counts.iter().all(|&count| count > 0), "{:?}", counts);
            let total: u32 = counts.iter().sum();
            let rare = counts[2] + counts[3];
            // Broad bounds around the intended 10% conditional upgrade rate.
            assert!(rare * 20 >= total && rare * 5 <= total, "{:?}", counts);
        }
    }
}

#[test]
fn epic_loot_override_preserves_credits_and_guarantees_upgrades() {
    let mut sim = make_test_state();
    sim.loot.clear();
    let pos = CubeCoord::new(0, 0, 0);
    let first = sim.spawn_loot_with_value(pos, 30);
    let second = sim.spawn_loot_with_value(pos, 60);
    sim.epic_loot_override();
    assert_eq!(sim.loot.iter().map(|n| n.value).sum::<u32>(), 90);
    for (id, kind) in [(first, equipment::ModuleKind::ImprovedWeapon), (second, equipment::ModuleKind::ImprovedPropulsion)] {
        let items: Vec<_> = sim.loot.iter().filter(|n| n.container_id == id).filter_map(|n| n.module).collect();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, kind);
        assert_eq!(items[0].integrity, 100);
    }
    sim.epic_loot_override();
    assert_eq!(sim.loot.iter().filter(|n| n.module.is_some()).count(), 2);
}

#[test]
fn every_fitted_weapon_requires_live_faction_detection() {
    for kind in [equipment::ModuleKind::StockWeapon, equipment::ModuleKind::ImprovedWeapon] {
        let mut sim = make_test_state();
        arm_test_scout(&mut sim.units[0], HexHeading::East);
        for (_, module) in &mut sim.units[0].fitted_modules {
            if module.kind == equipment::ModuleKind::StockWeapon { module.kind = kind; }
        }
        sim.units[0].stats.scan_range = 0;
        sim.units[1].pos = CubeCoord::new(1,-1,0);
        sim.units[1].hp = 1000;
        let mut scout = sim.units[0].clone();
        scout.id = 3;
        scout.fitted_modules.clear();
        scout.stats.scan_range = 3;
        scout.hp = 0;
        sim.units.push(scout);
        let mut rng = ChaCha8Rng::seed_from_u64(42);
        let mut events = Vec::new();
        sim.resolve_combat(&mut rng, &mut events);
        assert!(events.is_empty(), "hidden targets must not be acquired: {:?}", kind);
        assert_eq!(sim.units[1].hp, 1000);
        sim.units[2].hp = 16;
        sim.resolve_combat(&mut rng, &mut events);
        assert!(events.iter().any(|e| matches!(e, SimEvent::Attack { attacker_id: 1, target_id: 2, .. })), "shared detection enables firing: {:?}", kind);
        sim.units[2].hp = 0;
        events.clear();
        let hp = sim.units[1].hp;
        sim.resolve_combat(&mut rng, &mut events);
        assert!(events.is_empty(), "destroyed scout must not provide detection");
        assert_eq!(sim.units[1].hp, hp);
    }
}

#[test]
fn god_mode_reveals_map_and_protects_only_player() {
    let mut sim = make_test_state();
    sim.units[0].stats.scan_range = 0;
    sim.units[1].pos = CubeCoord::new(1,-1,0);
    arm_test_scout(&mut sim.units[1], HexHeading::West);
    assert!(!sim.is_directly_visible(0, sim.units[1].pos));
    sim.enable_god_mode();
    assert!(!sim.is_directly_visible(0, sim.units[1].pos));
    assert_eq!(sim.detected_hostiles(0).count(), 0);
    assert_eq!(sim.snapshot().units[0].visible_radius, 0);
    let hp = sim.units[0].hp;
    let mut rng = ChaCha8Rng::seed_from_u64(42);
    let mut events = Vec::new();
    sim.resolve_combat(&mut rng, &mut events);
    assert!(events.iter().any(|e| matches!(e, SimEvent::Attack { target_id: 1, hit: true, damage: 0, .. })));
    assert_eq!(sim.units[0].hp, hp);
    sim.units[1].fitted_modules.clear();
    arm_test_scout(&mut sim.units[0], HexHeading::East);
    events.clear();
    sim.resolve_combat(&mut rng, &mut events);
    assert!(!events.iter().any(|e| matches!(e, SimEvent::Attack { target_id: 2, .. })));
    sim.units[0].stats.scan_range = 10;
    events.clear();
    sim.resolve_combat(&mut rng, &mut events);
    assert!(events.iter().any(|e| matches!(e, SimEvent::Attack { target_id: 2, damage, .. } if *damage > 0)));
}

#[test]
fn destroyed_equipment_belongs_to_its_ship_wreck() {
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.units.truncate(1);
    let unit=&mut sim.units[0];
    unit.hp=0;
    let id=unit.id;
    let pos=unit.pos;
    let module=ModuleCargo{kind:equipment::ModuleKind::AdvancedSensors,integrity:100,owned_id:None};
    unit.fitted_modules=vec![("test".to_owned(),module);32];
    let wreck=sim.spawn_loot_with_value(pos,42);
    let node=sim.loot.last_mut().unwrap();
    node.kind=LootKind::Wreck;node.required=LootKind::Wreck.required();
    let events=vec![SimEvent::LootDropped{unit_id:id,loot_id:wreck,value:0,pos:CellRef::from_coord(&pos)}];
    sim.drop_destroyed_modules(&mut ChaCha8Rng::seed_from_u64(42), &events);
    let items:Vec<_>=sim.loot.iter().filter(|l|l.module.is_some()).collect();
    assert!(!items.is_empty());
    assert!(items.iter().all(|l|l.container_id==wreck&&matches!(l.kind,LootKind::Wreck)));
}

#[test]
fn preferred_target_command_is_atomic_and_does_not_advance_turn(){
    let mut sim=make_test_state();
    sim.environment=Some(DeploymentEnvironment::for_encounter(42,42));
    sim.units[0].pos=CubeCoord::new(0,0,0);
    sim.units[1].pos=CubeCoord::new(1,-1,0);
    sim.units[0].stats.scan_range=10;
    let own=sim.units[0].id;
    let enemy=sim.units[1].id;
    let revision=sim.revision();
    let turn=sim.turn;
    assert!(sim.set_preferred_target(revision,&[own,enemy],Some(enemy)).is_err());
    assert!(sim.preferred_targets.is_empty());
    assert!(sim.set_preferred_target(revision,&[own],Some(own)).is_err());
    sim.set_preferred_target(revision,&[own],Some(enemy)).unwrap();
    assert_eq!(sim.preferred_targets.get(&own),Some(&enemy));
    assert_eq!(sim.turn,turn);
    assert!(sim.set_preferred_target(revision,&[own],None).is_err());
    sim.set_preferred_target(revision+1,&[own],None).unwrap();
    assert!(sim.preferred_targets.is_empty());
}
