//! Campaign-only rivals. One objective and one rigid formation per faction.
//! Planning uses own hull/cargo state, direct observations, and own sensor
//! beliefs; actual hidden occupancy is checked only by the shared movement resolver.
use super::*;
use super::formation_body::FormationBody;
use std::collections::{HashMap, HashSet};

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
    pressure: f64,
    goal: Option<Objective>,
    navigation: DestinationMemory,
    last_scan: Option<u32>,
}

fn translated(p: CubeCoord, from: CubeCoord, to: CubeCoord) -> CubeCoord {
    CubeCoord::new(
        p.x + to.x - from.x,
        p.y + to.y - from.y,
        p.z + to.z - from.z,
    )
}
fn strength(u: &Unit) -> f64 {
    (u.hp.max(0) as f64 / u.stats.hp_max.max(1) as f64) * u.weapon_profile().damage.max(1) as f64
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
                    pressure: 0.0,
                    goal: None,
                    navigation: DestinationMemory::default(),
                    last_scan: None,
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
                    pressure: pressure.clamp(0.0, 1.0),
                    goal: None,
                    navigation: DestinationMemory::default(),
                    last_scan: None,
                },
            );
        }
    }
    pub(super) fn ensure_fleet_brain(&mut self, team:TeamId) {
        if !self.rival_fleets.contains_key(&team) {
            self.set_fleet_doctrines(&std::collections::BTreeMap::from([(team,(false,0.0))]));
        }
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
        let positions: Vec<_> = members.iter().map(|u| u.pos).collect();
        let centroid = formation::anchor(&positions);
        let visible = |p| self.is_directly_visible(team, p);
        let contacts: Vec<_> = self
            .units
            .iter()
            .filter(|u| u.team_id != team && u.hp > 0 && visible(u.pos))
            .collect();
        let occupied = self.movement_blockers(&ids, BlockerKnowledge::FleetAi(team));
        let body=if members.len()>1 {FormationBody::join(&self.grid,&members,&occupied).ok()} else {None};
        let anchor=body.as_ref().map_or(centroid,|b|b.pose().anchor());
        let footprint = FormationFootprint::new(anchor, members.iter().copied());
        let fits = |p| if let Some(b)=&body {b.fits_any(&self.grid,p,&occupied)}
            else {members.len()==1&&footprint.fits_any(&self.grid,p,&occupied)};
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
        let hostile_signals: Vec<_> = self
            .grid
            .cells
            .iter()
            .zip(&self.knowledge[team as usize].beliefs)
            .filter(|(c, b)| b.enemy >= 0.65 && !visible(c.coord))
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
            positions.iter().any(|p| {
                within_travel_range(p, &e.pos, e.weapon_profile().range + e.stats.movement_range)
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
            && (used * 2 >= capacity
                || recovered >= 70
                || (self.turn >= 16 && brain.role == Role::Scavenger));
        let extracting = brain.goal.is_some_and(|g| g.kind == Goal::Extract)
            || loaded
            || health < 0.65
            || self.turn >= 30;
        // A cash-strapped captain takes greater risks, but never attacks a
        // visibly superior force purely because of economic pressure.
        let can_hunt = (brain.role == Role::Hunter || brain.pressure >= 0.75)
            && !extracting
            && health >= 0.8 - brain.pressure * 0.1
            && enemy_power > 0.0
            && own_power >= enemy_power * (1.45 - brain.pressure * 0.40);
        // Once committed to extraction, make progress towards a viable exit.
        // Repeatedly fleeing merely potential weapon range can otherwise cancel
        // every charging attempt, even when neither fleet is firing.
        let avoid = current_danger && !can_hunt && !extracting;

        // Only moving objectives can stall. Holding to unlock or charge is intentional.
        if brain.navigation.observe(anchor,brain.goal.map(|g|g.target),self.turn,!avoid) {
            if let Some(g)=brain.goal.take() {
                if g.kind==Goal::Extract {brain.goal=Some(g);}
            }
        }
        let not_rejected=|p:CubeCoord|brain.navigation.not_rejected(p,self.turn);
        let valid = |p: CubeCoord| fits(p) && not_rejected(p);
        let goal_at = |kind, target| Objective {
            kind,
            target,
            since: self.turn,
        };
        let prev = brain.goal;
        let mut loot_order = None;
        let mut charge = false;

        // Nearest usable anchor for a visible container, known zone or signal.
        let approach = |target:CubeCoord,reach:u32,require_safe:bool| {
            navigation::approach(&self.grid,&members,body.as_ref(),&occupied,target,reach,
                |p|valid(p)&&(!require_safe||safe(p))).map(|(_,p)|p)
        };
        let own_zone = members.iter().find_map(|u| self.unit_zone_at(u,u.pos));
        let goal = if avoid {
            // Evade a directly observed danger, not an unseen ship. Choose a
            // nearby displacement that maximises separation from all contacts.
            let target = self
                .grid
                .cells
                .iter()
                .map(|c| c.coord)
                .filter(|&p| fits(p) && within_travel_range(&p, &anchor, range.max(1) * 2))
                .max_by_key(|p| {
                    (
                        separation(*p),
                        std::cmp::Reverse(cube_distance(p, &anchor)),
                        p.x,
                        p.z,
                    )
                })
                .unwrap_or(anchor);
            goal_at(Goal::Evade, target)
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
                } else if members.len()==1 {
                    let ranked=self.ranked_extraction_targets(anchor,&members,&footprint,&occupied,&valid,&safe);
                    self.reachable_extraction_targets(anchor,&members,&footprint,&occupied,ranked)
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
            let target = approach(enemy.pos, 2, false).unwrap_or(anchor);
            goal_at(Goal::Engage, target)
        } else {
            // No hidden inventory contents influence navigation. Only opened
            // containers expose item size/stackability to the rival.
            let visible_loot: Vec<_> = self
                .loot
                .iter()
                .filter(|l| !l.claimed && visible(l.pos) && not_rejected(l.pos))
                .collect();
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
            let candidates: Vec<_> = visible_loot
                .into_iter()
                .filter(|l| members.iter().any(|u| slot(u, l).is_some()))
                .collect();
            let chosen = candidates
                .iter()
                .copied()
                .filter_map(|l| approach(l.pos, 1, true).map(|p| (l, p)))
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
                // Hunters investigate only strong hostile evidence, scavengers
                // prioritise salvage; both discard resolved/false visual signals.
                let signal = self
                    .grid
                    .cells
                    .iter()
                    .zip(signals)
                    .filter(|(c, b)| {
                        !visible(c.coord)
                            && not_rejected(c.coord)
                            && safe(c.coord)
                            && (b.loot >= 0.45 || (brain.role == Role::Hunter && b.enemy >= 0.8))
                    })
                    .max_by(|(a, ab), (b, bb)| {
                        let score = |c: &GridCell, v: &CellBelief| {
                            (v.loot.max(if brain.role == Role::Hunter {
                                v.enemy * 0.65
                            } else {
                                0.0
                            })) / (1.0 + cube_distance(&anchor, &c.coord) as f64 * 0.12)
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
                            valid(p) && safe(p) && !visible(p) && cube_distance(&p, &anchor) <= 12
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
        // Diagnostic branch only: log decisions without changing RNG or policy.
        #[cfg(not(target_arch = "wasm32"))]
        if std::env::var_os("MORE_SPACE_TRACE_STALLS").is_some()
            && self.environment.is_some()
            && (self.turn == 0 || self.turn >= 50 || (goal.kind == Goal::Extract && goal.target == anchor && !charge))
        {
            let mut classification = if charge {"charging"} else if goal.target != anchor {"move_order"} else {"hold_other_goal"};
            let mut unrestricted_targets = None;
            let mut clear_targets = None;
            if goal.kind == Goal::Extract && goal.target == anchor && !charge {
                let empty = HashSet::new();
                if members.len()>1 && body.is_none() {
                    classification = if FormationBody::join(&self.grid,&members,&empty).is_ok() {
                        "join_blocked_by_known_occupancy"
                    } else if FormationBody::join(&Grid::new(self.grid.radius+10),&members,&empty).is_ok() {
                        "join_blocked_by_boundary"
                    } else {"join_no_disjoint_heading"};
                } else {
                    let unrestricted = if let Some(b)=&body {
                        self.rigid_extraction_targets(b,&members,&occupied,|p|fits(p),|_|true).len()
                    } else {
                        let ranked=self.ranked_extraction_targets(anchor,&members,&footprint,&occupied,|p|fits(p),|_|true);
                        self.reachable_extraction_targets(anchor,&members,&footprint,&occupied,ranked).len()
                    };
                    unrestricted_targets=Some(unrestricted);
                    if unrestricted>0 {classification="all_destinations_temporarily_rejected";}
                    else {
                        let clear = if let Some(b)=&body {
                            self.rigid_extraction_targets(b,&members,&empty,|p|b.fits_any(&self.grid,p,&empty),|_|true).len()
                        } else {
                            let ranked=self.ranked_extraction_targets(anchor,&members,&footprint,&empty,|p|footprint.fits_any(&self.grid,p,&empty),|_|true);
                            self.reachable_extraction_targets(anchor,&members,&footprint,&empty,ranked).len()
                        };
                        clear_targets=Some(clear);
                        classification=if clear>0 {"no_route_with_known_blockers"}else{"no_route_even_on_empty_grid"};
                    }
                }
            }
            if self.turn==59 && classification=="no_route_even_on_empty_grid" {
                if let Some(b)=&body {
                    use super::formation_body::BodyPose;
                    let empty=HashSet::new();
                    let all:Vec<_>=self.grid.cells.iter().map(|c|c.coord).collect();
                    let (first,previous)=b.search(&self.grid,&empty,&all);
                    let zone_ok=|p:CubeCoord,h:HexHeading| {
                        let zones:Vec<_>=b.member_cells(BodyPose::at(p,h)).into_iter().filter_map(|(_,at,cells)|
                            self.zone_at(at).or_else(||cells.iter().find_map(|&c|self.zone_at(c)))).collect();
                        zones.first().is_some_and(|z|zones.iter().all(|other|other==z))
                    };
                    let reachable_pose_exits=previous.keys().filter(|(p,h)|zone_ok(*p,HexHeading::ALL[*h])).count()
                        +usize::from(zone_ok(b.pose().anchor(),b.pose().heading));
                    let first_arrival_exits=first.iter().filter(|(p,h)|zone_ok(**p,HexHeading::ALL[**h])).count();
                    let geometric_exits=all.iter().map(|&p|HexHeading::ALL.into_iter().filter(|&h|
                        b.fits(&self.grid,BodyPose::at(p,h),&empty)&&zone_ok(p,h)).count()).sum::<usize>();
                    let next:Vec<_>=self.grid.neighbors(&b.pose().anchor()).into_iter().filter(|&p|{
                        let h=HexHeading::from_step(&b.pose().anchor(),&p).unwrap();
                        b.transition_fits(&self.grid,b.pose(),BodyPose::at(p,h),&empty)
                    }).map(|p|[p.x,p.z]).collect();
                    eprintln!("STALL_GEOMETRY {}",serde_json::json!({
                        "location":self.environment.as_ref().map(|e|&e.location_id),"turn":self.turn,"team":team,
                        "anchor":[anchor.x,anchor.z],"aligned_heading":format!("{:?}",b.pose().heading),
                        "grid_radius":self.grid.radius,"reachable_anchors":first.len(),"reachable_poses":previous.len()+1,
                        "first_arrival_exits":first_arrival_exits,"reachable_pose_exits":reachable_pose_exits,
                        "geometric_exits":geometric_exits,"next":next,"zones":self.extraction_zones,
                    }));
                }
            }
            eprintln!("STALL_PLAN {}",serde_json::json!({
                "location":self.environment.as_ref().map(|e|&e.location_id),
                "turn":self.turn,"team":team,"goal":format!("{:?}",goal.kind),"target":[goal.target.x,goal.target.z],
                "anchor":[anchor.x,anchor.z],"classification":classification,
                "unrestricted_targets":unrestricted_targets,"clear_targets":clear_targets,
                "members":members.iter().map(|u|serde_json::json!({
                    "id":u.id,"pos":[u.pos.x,u.pos.z],"heading":format!("{:?}",u.heading),
                    "hull":format!("{:?}",u.archetype),"zone":self.unit_zone_at(u,u.pos),
                    "hp":u.hp,"movement_range":u.stats.movement_range,
                })).collect::<Vec<_>>(),
                "known_blockers":occupied.len(),
            }));
        }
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
        if !charge && target != anchor {
            self.formation_moves.push(FormationMove {
                unit_ids: ids.clone(),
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
        for knowledge in &mut sim.knowledge {
            for b in &mut knowledge.beliefs {
                *b = CellBelief {
                    enemy: BASE_ENEMY_PRIOR,
                    loot: BASE_LOOT_PRIOR,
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
    fn encounters_are_selective_and_sensor_driven() {
        let (mut sim, mut rng) = fixture(Role::Scavenger);
        sim.units[0].pos = c(3, 0);
        sim.plan_rival_turn(&mut rng, 1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind, Goal::Evade);
        let (mut sim, mut rng) = fixture(Role::Hunter);
        sim.units[0].pos = c(3, 0);
        sim.units[0].hp = 5;
        sim.plan_rival_turn(&mut rng, 1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind, Goal::Engage);
        let (mut sim, mut rng) = fixture(Role::Hunter);
        sim.units[0].pos = c(3, 0);
        sim.units[0].stats.weapon = WeaponType::Railgun;
        sim.units[0].stats.bonus_damage = 10;
        sim.plan_rival_turn(&mut rng, 1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind, Goal::Evade);
        let (mut sim, mut rng) = fixture(Role::Hunter);
        let signal = sim.grid.cell_index(pack_id(8, 0)).unwrap();
        sim.knowledge[1].beliefs[signal].enemy = 0.95;
        sim.plan_rival_turn(&mut rng, 1);
        assert_eq!(sim.rival_fleets[&1].goal.unwrap().kind, Goal::Investigate);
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
        cautious.plan_rival_turn(&mut a, 1);
        pressured.plan_rival_turn(&mut b, 1);
        assert_eq!(cautious.rival_fleets[&1].goal.unwrap().kind, Goal::Evade);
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
                modules: vec![],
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
        sim.units[1].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
        sim.units[1].heading=HexHeading::East;
        sim.units[1].pos=c(5,0);
        sim.units[2].pos=c(5,1);
        sim.extraction_zones[0].cells=vec![CellRef::from_coord(&c(8,0))];
        sim.plan_rival_turn(&mut rng,1);
        let goal=sim.rival_fleets[&1].goal.unwrap();
        assert_eq!(goal.kind,Goal::Extract);
        let route=sim.preview_route_for_team(&RouteRequest{unit_ids:vec![2,3],targets:vec![pack_id(goal.target.x,goal.target.z)]},1).unwrap();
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
