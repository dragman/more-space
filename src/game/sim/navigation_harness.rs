//! Native-only, fixed geometry navigation fixtures. No campaign tick or combat.
use super::*;
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[cfg(not(target_arch = "wasm32"))]
mod captured;
#[cfg(test)]
mod maneuvers;
#[cfg(not(target_arch = "wasm32"))]
pub use captured::run_navigation_capture;

pub const NAVIGATION_SCENARIOS: &[&str] = &[
    "open", "mixed-heading", "narrow", "crossing", "extraction", "blocked", "hidden-contact", "turn-clearance",
];

fn c(q:i32,r:i32)->CubeCoord { CubeCoord::new(q,-q-r,r) }
fn coord(cell:&CellRef)->CubeCoord { c(cell.q,cell.r) }
fn rotate(mut p:CubeCoord,n:usize)->CubeCoord {
    for _ in 0..n { p=CubeCoord::new(-p.y,-p.z,-p.x); }
    p
}
fn squared_spacing(a:CubeCoord,b:CubeCoord)->i64 {
    let q=i64::from(a.x-b.x);let r=i64::from(a.z-b.z);
    q*q+q*r+r*r
}

#[derive(Clone)]
struct Order { ids:Vec<u32>, target:CubeCoord, extraction:bool }

fn unit(id:u32,team:TeamId,archetype:AiArchetype,p:CubeCoord,h:HexHeading)->Unit {
    let mut stats=unit_stats_for(archetype,30);
    stats.scan_range=30;
    Unit{id,team_id:team,archetype,pos:p,hull_dimensions:archetype.hull_dimensions(),footprint:Footprint::for_campaign_hull(archetype),
        heading:h,hp:stats.hp_max,inventory_used:0,cargo:Vec::new(),fitted_modules:Vec::new(),
        module_cargo:Vec::new(),stats,active_scan_cd:0}
}

fn snapshot(units:&[Unit])->Value {
    json!(units.iter().map(|u| {
        let mut cells:Vec<_>=u.occupied_cells().collect();
        cells.sort_by_key(|p|(p.x,p.z));
        json!({"id":u.id,"team_id":u.team_id,"archetype":u.archetype,
            "pos":CellRef::from_coord(&u.pos),"heading":u.heading,
            "occupied_cells":cells.iter().map(CellRef::from_coord).collect::<Vec<_>>()})
    }).collect::<Vec<_>>())
}

fn collisions(grid:&Grid,units:&[Unit])->usize {
    let mut seen=HashSet::new();
    units.iter().flat_map(Unit::occupied_cells)
        .filter(|p| !grid.in_bounds(p)||!seen.insert(*p)).count()
}

fn spacings(units:&[Unit],orders:&[Order])->Vec<i64> {
    let mut out=Vec::new();
    for order in orders {
        for (i,id) in order.ids.iter().enumerate() {
            let a=units.iter().find(|u|u.id==*id).unwrap();
            for other in &order.ids[i+1..] {
                let b=units.iter().find(|u|u.id==*other).unwrap();
                // Double the physical centres to retain exact integer half-cell spacing.
                let centre=|u:&Unit| {
                    let cells:Vec<_>=u.occupied_cells().collect();
                    if cells.len()==2 {c(cells[0].x+cells[1].x,cells[0].z+cells[1].z)}
                    else {c(2*u.pos.x,2*u.pos.z)}
                };
                out.push(squared_spacing(centre(a),centre(b)));
            }
        }
    }
    out
}

fn preview(sim:&SimState,order:&Order)->RoutePreview {
    let team=sim.units.iter().find(|u|u.id==order.ids[0]).unwrap().team_id;
    sim.preview_route_for_team(&RouteRequest{arrival_heading:None,unit_ids:order.ids.clone(),
        targets:vec![pack_id(order.target.x,order.target.z)]},team).expect("valid fixture")
}
fn arrived(sim:&SimState,order:&Order,route:&RoutePreview)->bool {
    if order.extraction {sim.group_zone(&order.ids).is_some()}
    else {coord(&route.origin)==order.target}
}

pub fn run_navigation(scenario:&str,seed:u64,max_turns:u32)->Result<Value,&'static str>{
    if !NAVIGATION_SCENARIOS.contains(&scenario) {return Err("unknown navigation scenario");}
    if max_turns==0||max_turns>100 {return Err("navigation max-turns must be 1–100");}
    let config=SimConfig{grid_radius:8,team_count:2,min_units_per_team:1,max_units_per_team:1,max_loot:0,..SimConfig::default()};
    let mut rng=ChaCha8Rng::seed_from_u64(seed);
    let mut sim=SimState::new_with_rosters_and_groups(&mut rng,config,&BTreeMap::new(),false,None,None,None);
    sim.units.clear();sim.loot.clear();sim.exits.clear();sim.rival_fleets.clear();
    let east=HexHeading::East;
    let west=HexHeading::West;
    let scout=AiArchetype::Scout;
    let dread=AiArchetype::Dreadnaught;
    let mut orders=vec![Order{ids:vec![1,2],target:c(4,0),extraction:false}];
    sim.units=vec![unit(1,0,dread,c(-4,0),east),unit(2,0,scout,c(-4,3),east)];
    let mut walls:Vec<CubeCoord>=Vec::new();
    match scenario {
        "open"=>{},
        "mixed-heading"=>{
            sim.units[1].heading=HexHeading::ALL[((seed/6)%6) as usize];
            orders[0].target=c(2,-3);
        },
        "turn-clearance"=>{
            sim.units=vec![unit(1,0,dread,c(0,0),east),unit(2,0,scout,c(4,0),east)];
            // Target is set relative to the assembled virtual origin after
            // rotating the fixture (opposing hull axes can rebase anchors).
        },
        "narrow"|"blocked"=>{
            // Divide the board at q=0. The narrow case has a two-cell gap;
            // blocked has no gap. All obstacles are static one-cell scouts.
            sim.units=vec![unit(1,0,dread,c(-4,0),east)];
            orders[0].ids=vec![1];
            walls=(-8..=8).filter(|r|scenario=="blocked"||!(-1..=0).contains(r)).map(|r|c(0,r)).collect();
        },
        "crossing"=>{
            sim.units=vec![unit(1,0,scout,c(-4,0),east),unit(2,0,scout,c(-4,2),east),
                unit(3,1,scout,c(0,-4),HexHeading::NorthEast),unit(4,1,scout,c(2,-4),HexHeading::NorthEast)];
            orders.push(Order{ids:vec![3,4],target:c(0,4),extraction:false});
        },
        "extraction"=>{
            sim.units=vec![unit(1,0,dread,c(-4,0),east)];
            orders[0]=Order{ids:vec![1],target:c(4,0),extraction:true};
            sim.extraction_zones=vec![ExtractionZone{id:1,cells:vec![CellRef::from_coord(&c(5,0))]}];
        },
        "hidden-contact"=>{
            sim.units=vec![unit(1,0,dread,c(0,0),east),unit(2,1,scout,c(1,-1),west)];
            sim.units[0].stats.scan_range=0;
            orders[0]=Order{ids:vec![1],target:c(0,-1),extraction:false};
        },
        _=>unreachable!(),
    }
    for (i,p) in walls.into_iter().enumerate(){sim.units.push(unit(100+i as u32,0,scout,p,east));}
    let rotation=(seed%6) as usize;
    for u in &mut sim.units {
        let rotated:Vec<_>=u.occupied_cells().map(|p|rotate(p,rotation)).collect();
        u.pos=rotate(u.pos,rotation);
        let h=HexHeading::ALL.iter().position(|&h|h==u.heading).unwrap();
        u.heading=HexHeading::ALL[(h+rotation)%6];
        if rotated.len()==2 && !u.occupies(rotated[1]) {u.pos=rotated[1];}
    }
    for order in &mut orders {order.target=rotate(order.target,rotation);}
    if scenario=="turn-clearance" {
        let origin=sim.formation_origin(&orders[0].ids).expect("live body origin");
        let d=rotate(c(0,1),rotation);
        orders[0].target=c(origin.q+d.x,origin.r+d.z);
    }
    if scenario=="extraction" {
        // Rotate the whole destination hull, not merely its reference cell.
        // Opposing axes rebase from the old rear to the other occupied cell.
        let arrival=sim.units[0].heading;
        if occupancy::axis_heading(arrival)!=arrival {
            orders[0].target=rotate(c(5,0),rotation);
        }
    }
    if scenario=="hidden-contact" {
        let u=&sim.units[0];
        let body=formation_body::FormationBody::join(&sim.grid,&[u],&HashSet::new()).unwrap();
        let origin=body.pose().anchor();
        let d=rotate(c(0,-1),rotation);
        let target=c(origin.x+d.x,origin.z+d.z);
        orders[0].target=target;
        let heading=HexHeading::from_step(&origin,&target).unwrap();
        let cells=|pose|body.member_cells(pose).into_iter().flat_map(|(_,_,cells)|cells).collect::<HashSet<_>>();
        let initial=cells(body.pose());
        let dest=cells(formation_body::BodyPose::at(target,heading));
        let blocker=occupancy::rotation_path(body.pose().heading,heading).into_iter()
            .flat_map(|h|cells(formation_body::BodyPose::at(origin,h)))
            .filter(|p|!initial.contains(p)&&!dest.contains(p))
            .min_by_key(|p|(p.x,p.z)).expect("intermediate turn cell");
        sim.units[1].pos=blocker;
    }
    for zone in &mut sim.extraction_zones {
        zone.cells=zone.cells.iter().map(|p|CellRef::from_coord(&rotate(coord(p),rotation))).collect();
    }
    sim.extraction_groups=orders.iter().map(|o|o.ids.clone()).collect();
    let initial=snapshot(&sim.units);
    let spacing=spacings(&sim.units,&orders);
    let mut collision_violations=collisions(&sim.grid,&sim.units);
    let mut deformation_violations=0usize;
    let mut replay_violations=0usize;
    let mut off_heading_steps=0usize;
    let mut idle=vec![0u32;orders.len()];
    let mut max_idle=vec![0u32;orders.len()];
    let mut arrival_turn=vec![None;orders.len()];
    let mut steps=vec![0usize;orders.len()];
    let mut frames=Vec::new();
    let mut deadlock=false;
    for turn in 1..=max_turns {
        let plans:Vec<_>=orders.iter().map(|o|preview(&sim,o)).collect();
        for (i,(o,p)) in orders.iter().zip(&plans).enumerate(){
            if arrival_turn[i].is_none()&&arrived(&sim,o,p){arrival_turn[i]=Some(turn-1);}
        }
        if arrival_turn.iter().all(Option::is_some){break;}
        sim.formation_moves=orders.iter().enumerate().filter(|(i,_)|arrival_turn[*i].is_none())
            .map(|(_,o)|FormationMove{arrival_heading:None,unit_ids:o.ids.clone(),to_cell_id:pack_id(o.target.x,o.target.z)}).collect();
        let mut replay=sim.units.clone();
        let mut events=Vec::new();
        sim.move_formations(&mut events);
        let mut moved=vec![0usize;orders.len()];
        let mut pending=HashSet::new();
        let mut poses=Vec::new();
        for event in &events {
            if let SimEvent::UnitMoved{unit_id,from,to,from_heading,to_heading,..}=event {
                let i=orders.iter().position(|o|o.ids.contains(unit_id)).expect("ordered unit");
                let u=replay.iter_mut().find(|u|u.id==*unit_id).unwrap();
                if u.pos!=coord(from)||u.heading!=*from_heading {replay_violations+=1;}
                u.pos=coord(to);u.heading=*to_heading;
                if !pending.insert(*unit_id){replay_violations+=1;}
                if orders[i].ids.iter().all(|id|pending.contains(id)){
                    pending.clear();
                    collision_violations+=collisions(&sim.grid,&replay);
                    if spacings(&replay,&orders)!=spacing{deformation_violations+=1;}
                    // Compare common facing with the actual route step's direction.
                    if let Some(route)=plans[i].legs[0].steps.as_ref(){
                        if let Some(step)=route.get(moved[i]){
                            let from=if moved[i]==0{&plans[i].origin}else{&route[moved[i]-1].cell};
                            let expected=HexHeading::from_step(&coord(from),&coord(&step.cell));
                            if replay.iter().filter(|u|orders[i].ids.contains(&u.id)).any(|u|Some(u.heading)!=expected){
                                off_heading_steps+=1;
                            }
                        }else{replay_violations+=1;}
                    }else{replay_violations+=1;}
                    moved[i]+=1;steps[i]+=1;
                    poses.push(snapshot(&replay));
                }
            }
        }
        if !pending.is_empty()||snapshot(&replay)!=snapshot(&sim.units){replay_violations+=1;}
        for (i,o) in orders.iter().enumerate(){
            if arrival_turn[i].is_some(){continue;}
            if arrived(&sim,o,&preview(&sim,o)){arrival_turn[i]=Some(turn);}
            idle[i]=if moved[i]==0{idle[i]+1}else{0};
            max_idle[i]=max_idle[i].max(idle[i]);
        }
        frames.push(json!({"turn":turn,"plans":plans,"events":events,"poses":poses,"units":snapshot(&sim.units)}));
        if arrival_turn.iter().all(Option::is_some){break;}
        if orders.iter().enumerate().all(|(i,_)|arrival_turn[i].is_some()||idle[i]>=3){deadlock=true;break;}
    }
    let groups:Vec<_>=orders.iter().enumerate().map(|(i,o)|json!({
        "ids":o.ids,"target":CellRef::from_coord(&o.target),"extraction":o.extraction,
        "arrival_turn":arrival_turn[i],"steps":steps[i],"max_idle_turns":max_idle[i]})).collect();
    Ok(json!({"schema":1,"scenario":scenario,"seed":seed,"grid_radius":sim.grid.radius,
        "initial":initial,"groups":groups,"zones":sim.extraction_zones,"frames":frames,
        "metrics":{"all_arrived":arrival_turn.iter().all(Option::is_some),"turns":frames.len(),
            "collision_violations":collision_violations,"deformation_violations":deformation_violations,
            "replay_violations":replay_violations,"off_heading_steps":off_heading_steps,"deadlock":deadlock}}))
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn navigation_traces_are_repeatable_and_safe(){
        for &scenario in NAVIGATION_SCENARIOS {
            let a=run_navigation(scenario,0,12).unwrap();
            assert_eq!(a,run_navigation(scenario,0,12).unwrap(),"{scenario}");
            for key in ["collision_violations","deformation_violations","replay_violations"] {
                assert_eq!(a["metrics"][key],0,"{scenario}: {key}");
            }
            if ["open","extraction","turn-clearance"].contains(&scenario){assert_eq!(a["metrics"]["all_arrived"],true,"{scenario}");}
            if ["blocked","hidden-contact"].contains(&scenario){assert_eq!(a["metrics"]["all_arrived"],false,"{scenario}");}
        }
    }

    // Exercise live preview and execution against the rigid-body geometry.
    #[test]
    fn navigation_traces_are_repeatable_and_safe_tight_pair_matrix(){
        let config=SimConfig{grid_radius:8,team_count:2,min_units_per_team:1,max_units_per_team:1,max_loot:0,..SimConfig::default()};
        let mut rng=ChaCha8Rng::seed_from_u64(0);
        let mut sim=SimState::new_with_rosters_and_groups(&mut rng,config,&BTreeMap::new(),false,None,None,None);
        sim.loot.clear();sim.exits.clear();sim.rival_fleets.clear();
        let mut counts=BTreeMap::<&str,usize>::new();
        let mut failures=Vec::new();
        let dirs=[c(1,0),c(0,1),c(-1,1),c(-1,0),c(0,-1),c(1,-1)];
        for dread_heading in HexHeading::ALL {
            let dread=unit(1,0,AiArchetype::Dreadnaught,c(0,0),dread_heading);
            let hull:HashSet<_>=dread.occupied_cells().collect();
            let mut perimeter:Vec<_>=hull.iter().flat_map(|p|sim.grid.neighbors(p)).filter(|p|!hull.contains(p)).collect::<HashSet<_>>().into_iter().collect();
            perimeter.sort_by_key(|p|(p.x,p.z));
            for scout_pos in perimeter {
                for scout_heading in HexHeading::ALL {
                    for delta in dirs {
                        sim.formation_bodies.clear(); // independent fixture, not another turn
                        sim.units=vec![dread.clone(),unit(2,0,AiArchetype::Scout,scout_pos,scout_heading)];
                        let body=super::super::formation_body::FormationBody::join(&sim.grid,&[&sim.units[0],&sim.units[1]],&HashSet::new()).unwrap();
                        let origin=body.pose().anchor();
                        let target=c(origin.x+delta.x,origin.z+delta.z);
                        let heading=HexHeading::from_step(&origin,&target).unwrap();
                        let ahead=heading==body.pose().heading;
                        let expected=body.member_cells(super::super::formation_body::BodyPose::at(target,heading));
                        let order=Order{ids:vec![1,2],target,extraction:false};
                        let plan=preview(&sim,&order);
                        *counts.entry("cases").or_default()+=1;
                        if ahead{*counts.entry("forward_cases").or_default()+=1;}
                        let length=plan.legs[0].steps.as_ref().map(Vec::len);
                        if length.is_none(){*counts.entry("no_route").or_default()+=1;}
                        if length.is_some_and(|n|n>1){*counts.entry("detour").or_default()+=1;}
                        sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:order.ids.clone(),to_cell_id:pack_id(target.x,target.z)}];
                        let mut events=Vec::new();
                        sim.move_formations(&mut events);
                        let movement:Vec<_>=events.iter().filter_map(|event|match event {
                            SimEvent::UnitMoved{formation_motion:Some(motion),..}=>Some(motion),
                            _=>None,
                        }).collect();
                        assert_eq!(movement.len(),2);
                        for motion in movement {
                            assert_eq!(coord(&motion.pivot_from),origin);
                            assert_eq!(coord(&motion.pivot_to),target);
                            assert_eq!(motion.aligned_heading,body.pose().heading);
                            assert_eq!(motion.assemble,dread_heading!=body.pose().heading||scout_heading!=body.pose().heading);
                        }
                        let moved=sim.formation_bodies.get(&vec![1,2]).is_some_and(|b|b.pose().anchor()!=origin);
                        if !moved{
                            *counts.entry("no_movement").or_default()+=1;
                            if ahead{*counts.entry("forward_no_movement").or_default()+=1;}
                        }
                        let at_target=sim.formation_bodies.get(&vec![1,2]).is_some_and(|b|b.pose().anchor()==target);
                        if !at_target{*counts.entry("not_at_target").or_default()+=1;}
                        if length!=Some(1)&&failures.len()<12{
                            failures.push(json!({"dread_heading":dread_heading,"scout_heading":scout_heading,"scout":CellRef::from_coord(&scout_pos),
                                "origin":CellRef::from_coord(&origin),"target":CellRef::from_coord(&target),"route_length":length,"moved":moved}));
                        }
                        assert_eq!(collisions(&sim.grid,&sim.units),0);
                        assert_eq!(length,Some(1),"direct route in empty space");
                        assert_eq!(coord(&plan.origin),origin);
                        for (id,position,_) in expected {
                            let actual=sim.units.iter().find(|u|u.id==id).unwrap();
                            assert_eq!(actual.pos,position,"shared pivot rotation");
                            assert_eq!(actual.heading,heading,"forward movement");
                        }
                    }
                }
            }
        }
        println!("TIGHT_PAIR_MATRIX {}",json!({"counts":counts,"examples":failures}));
        assert_eq!(counts.get("cases").copied(),Some(1728));
        assert_eq!(counts.get("not_at_target").copied().unwrap_or(0),0);
        assert_eq!(counts.get("forward_no_movement").copied().unwrap_or(0),0,"aligned direct translation must work");
        assert_eq!(counts.get("no_movement").copied().unwrap_or(0),0,"tight formations must not deadlock in empty space");
    }

    #[test]
    fn navigation_traces_are_repeatable_and_safe_rigid_body_tight_pair_matrix(){
        use super::super::formation_body::{FormationBody,BodyPose};
        let grid=Grid::new(8);
        let blocked=HashSet::new();
        let dirs=[c(1,0),c(0,1),c(-1,1),c(-1,0),c(0,-1),c(1,-1)];
        let mut cases=0usize;
        let mut rotations=0usize;
        for dread_heading in HexHeading::ALL {
            let dread=unit(1,0,AiArchetype::Dreadnaught,c(0,0),dread_heading);
            let hull:HashSet<_>=dread.occupied_cells().collect();
            let mut perimeter:Vec<_>=hull.iter().flat_map(|p|grid.neighbors(p)).filter(|p|!hull.contains(p)).collect::<HashSet<_>>().into_iter().collect();
            perimeter.sort_by_key(|p|(p.x,p.z));
            for scout_pos in perimeter {
                for scout_heading in HexHeading::ALL {
                    let scout=unit(2,0,AiArchetype::Scout,scout_pos,scout_heading);
                    let initial=FormationBody::join(&grid,&[&dread,&scout],&blocked).expect("legal tight pair resolves alignment");
                    let reversed=FormationBody::join(&grid,&[&scout,&dread],&blocked).unwrap();
                    assert_eq!(initial.pose(),reversed.pose());
                    assert_eq!(initial.member_positions(initial.pose()),reversed.member_positions(reversed.pose()));
                    let origin=initial.pose().anchor();
                    let signature=initial.separation_signature(initial.pose());
                    let positions=initial.member_cells(initial.pose());
                    assert_eq!(positions[0].1,dread.pos);
                    assert_eq!(positions[1].1,scout.pos);
                    for delta in dirs {
                        let target=c(origin.x+delta.x,origin.z+delta.z);
                        let mut body=initial.clone();
                        let (arrivals,previous)=body.search(&grid,&blocked,&[target]);
                        let route=body.route_from_search(target,&arrivals,&previous).expect("no deadlock in empty space");
                        assert_eq!(route.len(),1,"no detour in open space");
                        let next=route[0];
                        assert_eq!(next.heading,HexHeading::from_step(&origin,&target).unwrap(),"never crab walk");
                        if next.heading!=initial.pose().heading{rotations+=1;}
                        // A destination-only obstacle must stop the prototype atomically.
                        let before:HashSet<_>=body.member_cells(body.pose()).into_iter().flat_map(|(_,_,v)|v).collect();
                        if let Some(obstacle)=body.member_cells(next).into_iter().flat_map(|(_,_,v)|v).find(|p|!before.contains(p)){
                            let mut obstructed=body.clone();
                            assert!(!obstructed.advance(&grid,next,&HashSet::from([obstacle])));
                            assert_eq!(obstructed.pose(),body.pose());
                        }
                        assert!(body.advance(&grid,next,&blocked));
                        assert_eq!(body.pose().anchor(),target);
                        // Membership and physical centre separation remain rigid;
                        // hull reference cells may rebase on reversal.
                        for ((id,_,_),(next_id,_,_)) in positions.iter().zip(body.member_cells(body.pose())) {
                            assert_eq!(*id,next_id);
                        }
                        assert_eq!(body.separation_signature(body.pose()),signature);
                        assert!(body.physically_disjoint());
                        // The next route must use the same resolved body, not reconstruct it.
                        let back=BodyPose::at(origin,HexHeading::from_step(&target,&origin).unwrap());
                        assert!(body.advance(&grid,back,&blocked));
                        assert_eq!(body.separation_signature(body.pose()),signature);
                        cases+=1;
                    }
                }
            }
        }
        assert_eq!(cases,1728);
        println!("RIGID_BODY_TIGHT_MATRIX {}",json!({"cases":cases,"rotations":rotations,"failures":0}));
    }
    #[test]
    fn navigation_traces_are_repeatable_and_safe_virtual_origin_full_rotation(){
        use super::super::formation_body::{FormationBody,BodyPose};
        let grid=Grid::new(8);
        for heading in HexHeading::ALL {
            let dread=unit(1,0,AiArchetype::Dreadnaught,c(0,0),heading);
            let scout=unit(2,0,AiArchetype::Scout,c(3,0),heading);
            let body=FormationBody::join(&grid,&[&dread,&scout],&HashSet::new()).unwrap();
            assert_eq!(body.pose().heading,heading);
            assert_ne!(body.pose().anchor(),dread.pos);
            assert_ne!(body.pose().anchor(),scout.pos);
            let origin=body.pose().anchor();
            let before=body.member_cells(body.pose());
            for turn in 1..=6 {
                let rotated=BodyPose::at(origin,HexHeading::ALL[(occupancy::heading_index(heading)+turn)%6]);
                assert_eq!(body.separation_signature(body.pose()),body.separation_signature(rotated));
                if turn==6 {assert_eq!(before,body.member_cells(rotated));}
            }
        }
    }
    #[test]
    fn navigation_traces_are_repeatable_and_safe_rigid_body_join_rejects_overlap(){
        use super::super::formation_body::FormationBody;
        let grid=Grid::new(8);
        let a=unit(1,0,AiArchetype::Dreadnaught,c(0,0),HexHeading::East);
        let b=unit(2,0,AiArchetype::Scout,c(0,0),HexHeading::East);
        assert!(FormationBody::join(&grid,&[&a,&b],&HashSet::new()).is_err());
        // The scout is in the forward cell: a different common heading
        // is needed to make the axis-anchored hull physically disjoint.
        let touching=unit(2,0,AiArchetype::Scout,c(1,0),HexHeading::East);
        assert!(a.occupies(touching.pos));
        let body=FormationBody::join(&grid,&[&a,&touching],&HashSet::new()).unwrap();
        assert_ne!(body.pose().heading,HexHeading::East);
        assert!(body.physically_disjoint());
    }
}


#[cfg(test)]
#[test]
fn navigation_traces_are_repeatable_and_safe_large_singleton() {
    let grid = Grid::new(12);
    let origin = c(-3, 0);
    let target = c(3, 0);
    let mut capital = unit(1, 0, AiArchetype::Dreadnaught, origin, HexHeading::East);
    capital.set_hull_dimensions(HullDimensions { length: 4, width: 3 });
    let empty = HashSet::new();
    let body = super::formation_body::FormationBody::join(&grid, &[&capital], &empty).unwrap();
    let (arrivals,previous)=body.search(&grid,&empty,&[target]);
    let route=body.route_from_search(target,&arrivals,&previous).expect("large hull can navigate open space");
    assert!(!route.is_empty());
    let wall: HashSet<_> = (-12..=12).map(|r| c(0,r))
        .filter(|p| grid.in_bounds(p)).collect();
    let (arrivals,_)=body.search(&grid,&wall,&[target]);
    assert!(!arrivals.contains_key(&target), "large hull cannot cross solid wall");
}

#[cfg(test)]
#[test]
fn navigation_traces_are_repeatable_and_safe_mixed_dimensions_live() {
    use super::formation_body::FormationBody;
    let config = SimConfig { grid_radius: 24, team_count: 2,
        min_units_per_team: 1, max_units_per_team: 1, max_loot: 0,
        ..SimConfig::default() };
    let mut rng = ChaCha8Rng::seed_from_u64(0);
    let mut sim = SimState::new_with_rosters_and_groups(
        &mut rng, config, &BTreeMap::new(), false, None, None, None);
    sim.loot.clear();
    sim.exits.clear();
    sim.rival_fleets.clear();
    let mut large = unit(1, 0, AiArchetype::Scout, c(0, 0), HexHeading::East);
    large.set_hull_dimensions(HullDimensions { length: 4, width: 3 });
    let scout = unit(2, 0, AiArchetype::Scout, c(-5, 0), HexHeading::East);
    let escort = unit(3, 0, AiArchetype::Dreadnaught, c(0, 5), HexHeading::East);
    assert!(large.occupied_cells().count() > scout.occupied_cells().count());
    sim.units = vec![large, scout, escort];
    let ids = vec![1, 2, 3];
    let body = FormationBody::join(&sim.grid, &sim.units.iter().collect::<Vec<_>>(),
        &HashSet::new()).expect("mixed dimensions assemble");
    let signature = body.separation_signature(body.pose());
    for delta in [c(1, 0), c(0, 1), c(-1, 0)] {
        let origin = sim.formation_bodies.get(&ids).map(|b| b.pose().anchor())
            .unwrap_or(body.pose().anchor());
        let target = c(origin.x + delta.x, origin.z + delta.z);
        let order = Order { ids: ids.clone(), target, extraction: false };
        let plan = preview(&sim, &order);
        assert_eq!(plan.legs[0].steps.as_ref().map(Vec::len), Some(1));
        sim.formation_moves = vec![FormationMove{arrival_heading:None,unit_ids: ids.clone(),
            to_cell_id: pack_id(target.x, target.z) }];
        let mut events = Vec::new();
        sim.move_formations(&mut events);
        let resolved = sim.formation_bodies.get(&ids).expect("live body retained");
        assert_eq!(resolved.pose().anchor(), target);
        assert_eq!(resolved.separation_signature(resolved.pose()), signature);
        assert!(resolved.physically_disjoint());
        for (id, at, cells) in resolved.member_cells(resolved.pose()) {
            let actual = sim.units.iter().find(|u| u.id == id).unwrap();
            assert_eq!(actual.pos, at);
            assert_eq!(actual.occupied_cells().collect::<HashSet<_>>(),
                cells.into_iter().collect::<HashSet<_>>());
        }
    }
}

#[cfg(test)]
#[test]
fn navigation_traces_are_repeatable_and_safe_capital_breakaway() {
    use super::formation_body::{fit_deployment_layout, FormationBody};
    let config = SimConfig { grid_radius: 24, team_count: 2,
        min_units_per_team: 1, max_units_per_team: 1, max_loot: 0,
        ..SimConfig::default() };
    let mut rng = ChaCha8Rng::seed_from_u64(0);
    let mut sim = SimState::new_with_rosters_and_groups(
        &mut rng, config, &BTreeMap::new(), false, None, None, None);
    sim.loot.clear();
    sim.exits.clear();
    sim.rival_fleets.clear();
    let heading = HexHeading::East;
    let members = [(1, AiArchetype::Capital.hull_dimensions()),
                   (2, AiArchetype::Dreadnaught.hull_dimensions())];
    let layout = fit_deployment_layout(&sim.grid, &members, heading, c(0,0),
        &HashSet::new()).expect("capital and dread deploy");
    sim.units = layout.into_iter().map(|(id, at)| unit(id, 0,
        if id == 1 { AiArchetype::Capital } else { AiArchetype::Dreadnaught },
        at, heading)).collect();
    assert_eq!(collisions(&sim.grid, &sim.units), 0);
    let ids = vec![1, 2];
    let body = FormationBody::join(&sim.grid, &sim.units.iter().collect::<Vec<_>>(),
        &HashSet::new()).expect("deployed pair assembles");
    let origin = body.pose().anchor();
    for delta in [c(1,0), c(0,1)] {
        let origin = sim.formation_bodies.get(&ids).map(|b| b.pose().anchor()).unwrap_or(origin);
        let target = c(origin.x + delta.x, origin.z + delta.z);
        sim.formation_moves = vec![FormationMove{arrival_heading:None,unit_ids: ids.clone(),
            to_cell_id: pack_id(target.x, target.z) }];
        sim.move_formations(&mut Vec::new());
        assert_eq!(sim.formation_bodies.get(&ids).unwrap().pose().anchor(), target);
        assert_eq!(collisions(&sim.grid, &sim.units), 0);
    }
    let before = sim.units.iter().find(|u| u.id == 2).unwrap().pos;
    let target = sim.grid.neighbors(&before).into_iter().find(|&target| {
        let plan = preview(&sim, &Order { ids: vec![2], target, extraction: false });
        plan.legs.first().and_then(|leg| leg.steps.as_ref()).is_some_and(|steps| steps.len() == 1)
    }).expect("dread can break away in open space");
    sim.formation_moves = vec![FormationMove{arrival_heading:None,unit_ids: vec![2],
        to_cell_id: pack_id(target.x, target.z) }];
    sim.move_formations(&mut Vec::new());
    assert_eq!(sim.formation_bodies.get(&vec![2]).unwrap().pose().anchor(), target);
    assert_eq!(collisions(&sim.grid, &sim.units), 0);
}

#[cfg(test)]
#[test]
fn navigation_traces_are_repeatable_and_safe_full_map_route() {
    let grid = Grid::new(48);
    let origin = c(-42, 0);
    let target = c(42, 0);
    let empty = HashSet::new();
    for archetype in [AiArchetype::Scout, AiArchetype::Dreadnaught] {
        let ship = unit(1, 0, archetype, origin, HexHeading::East);
        let body = super::formation_body::FormationBody::join(&grid, &[&ship], &empty).unwrap();
        let start = std::time::Instant::now();
        let (arrivals, previous) = body.search(&grid, &empty, &[target]);
        let route = body.route_from_search(target, &arrivals, &previous)
            .expect("open campaign-scale map must be traversable");
        assert!(!route.is_empty());
        eprintln!("Full map route: {} steps in {:?}", route.len(), start.elapsed());
    }
}
