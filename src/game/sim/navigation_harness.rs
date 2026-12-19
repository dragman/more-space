//! Native-only, fixed geometry navigation fixtures. No campaign tick or combat.
use super::*;
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[cfg(not(target_arch = "wasm32"))]
mod captured;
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
    Unit{id,team_id:team,archetype,pos:p,footprint:Footprint::for_campaign_hull(archetype),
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
                out.push(squared_spacing(a.pos,b.pos));
            }
        }
    }
    out
}

fn preview(sim:&SimState,order:&Order)->RoutePreview {
    let team=sim.units.iter().find(|u|u.id==order.ids[0]).unwrap().team_id;
    sim.preview_route_for_team(&RouteRequest{unit_ids:order.ids.clone(),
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
            orders[0].target=c(2,1);
            walls.push(c(0,-1));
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
        u.pos=rotate(u.pos,rotation);
        let h=HexHeading::ALL.iter().position(|&h|h==u.heading).unwrap();
        u.heading=HexHeading::ALL[(h+rotation)%6];
    }
    for order in &mut orders {order.target=rotate(order.target,rotation);}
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
            .map(|(_,o)|FormationMove{unit_ids:o.ids.clone(),to_cell_id:pack_id(o.target.x,o.target.z)}).collect();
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

    // Reproduces the per-member pivot deadlock. The next implementation
    // must rotate the full formation as a rigid body, not translate sideways
    // with unchanged headings. The live resolver is intentionally unchanged.
    #[test]
    #[ignore = "live resolver has not been switched to the rigid body prototype"]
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
                        sim.units=vec![dread.clone(),unit(2,0,AiArchetype::Scout,scout_pos,scout_heading)];
                        let origin=formation::anchor(&[dread.pos,scout_pos]);
                        let target=c(origin.x+delta.x,origin.z+delta.z);
                        let ahead=HexHeading::from_step(&origin,&target)==Some(dread_heading);
                        let order=Order{ids:vec![1,2],target,extraction:false};
                        let plan=preview(&sim,&order);
                        *counts.entry("cases").or_default()+=1;
                        if ahead{*counts.entry("forward_cases").or_default()+=1;}
                        let length=plan.legs[0].steps.as_ref().map(Vec::len);
                        if length.is_none(){*counts.entry("no_route").or_default()+=1;}
                        if length.is_some_and(|n|n>1){*counts.entry("detour").or_default()+=1;}
                        sim.formation_moves=vec![FormationMove{unit_ids:order.ids.clone(),to_cell_id:pack_id(target.x,target.z)}];
                        let mut events=Vec::new();
                        sim.move_formations(&mut events);
                        let moved=sim.units[0].pos!=dread.pos;
                        if !moved{
                            *counts.entry("no_movement").or_default()+=1;
                            if ahead{*counts.entry("forward_no_movement").or_default()+=1;}
                        }
                        let at_target=formation::anchor(&sim.units.iter().map(|u|u.pos).collect::<Vec<_>>())==target;
                        if !at_target{*counts.entry("not_at_target").or_default()+=1;}
                        if length!=Some(1)&&failures.len()<12{
                            failures.push(json!({"dread_heading":dread_heading,"scout_heading":scout_heading,"scout":CellRef::from_coord(&scout_pos),
                                "origin":CellRef::from_coord(&origin),"target":CellRef::from_coord(&target),"route_length":length,"moved":moved}));
                        }
                        assert_eq!(collisions(&sim.grid,&sim.units),0);
                        assert_eq!(sim.units[1].pos.x-sim.units[0].pos.x,scout_pos.x);
                        assert_eq!(sim.units[1].pos.z-sim.units[0].pos.z,scout_pos.z);
                    }
                }
            }
        }
        println!("TIGHT_PAIR_MATRIX {}",json!({"counts":counts,"examples":failures}));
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
                    assert_eq!(initial.pivot_id(),reversed.pivot_id());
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
                        assert_eq!(body.pivot_id(),initial.pivot_id());
                        let rotation=(occupancy::heading_index(next.heading)+6-occupancy::heading_index(initial.pose().heading))%6;
                        for ((id,old,_),(next_id,new,_)) in positions.iter().zip(body.member_cells(body.pose())) {
                            let relative=rotate(c(old.x-origin.x,old.z-origin.z),rotation);
                            assert_eq!(*id,next_id);
                            assert_eq!(new,c(target.x+relative.x,target.z+relative.z),"members must orbit the shared pivot");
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
        assert_eq!(cases,2160);
        println!("RIGID_BODY_TIGHT_MATRIX {}",json!({"cases":cases,"rotations":rotations,"failures":0}));
    }
    #[test]
    fn navigation_traces_are_repeatable_and_safe_rigid_body_join_rejects_overlap(){
        use super::super::formation_body::FormationBody;
        let grid=Grid::new(8);
        let a=unit(1,0,AiArchetype::Dreadnaught,c(0,0),HexHeading::East);
        let b=unit(2,0,AiArchetype::Scout,c(0,0),HexHeading::East);
        assert!(FormationBody::join(&grid,&[&a,&b],&HashSet::new()).is_err());
        // Physical rectangles do not overlap at this spacing even though the
        // dreadnaught raster includes the scout's centre cell.
        let touching=unit(2,0,AiArchetype::Scout,c(1,0),HexHeading::East);
        assert!(a.occupies(touching.pos));
        let body=FormationBody::join(&grid,&[&a,&touching],&HashSet::new()).unwrap();
        assert_eq!(body.pose().heading,HexHeading::East);
        assert!(body.physically_disjoint());
    }
}

 // Stateless sandbox request: the browser owns editable placement, Rust owns all routing.
 #[derive(serde::Deserialize)]
 struct SandboxShip { id:u32, archetype:AiArchetype, q:i32,r:i32,heading:HexHeading }
 #[derive(serde::Deserialize)]
 struct SandboxRequest { ships:Vec<SandboxShip>, selected:Vec<u32>, target:[i32;2], rigid:bool }
 pub fn sandbox(raw:&str)->Result<Value,&'static str>{
     use super::formation_body::FormationBody;
     let req:SandboxRequest=serde_json::from_str(raw).map_err(|_|"invalid sandbox request")?;
     if req.ships.len()>32||req.selected.is_empty()||req.ships.iter().any(|s|s.q.abs_diff(0)>8||s.r.abs_diff(0)>8)||req.target.iter().any(|x|x.abs_diff(0)>8){return Err("invalid sandbox bounds");}
     let config=SimConfig{grid_radius:8,team_count:2,min_units_per_team:1,max_units_per_team:1,max_loot:0,..SimConfig::default()};
     let mut rng=ChaCha8Rng::seed_from_u64(0);
     let mut sim=SimState::new_with_rosters_and_groups(&mut rng,config,&BTreeMap::new(),false,None,None,None);
     sim.loot.clear();sim.exits.clear();sim.rival_fleets.clear();
     sim.units=req.ships.iter().map(|s|unit(s.id,0,s.archetype,c(s.q,s.r),s.heading)).collect();
     if collisions(&sim.grid,&sim.units)>0{return Err("initial hull collision or boundary");}
     let ids:HashSet<_>=req.selected.iter().copied().collect();
     let members:Vec<_>=sim.units.iter().filter(|u|ids.contains(&u.id)).collect();
     if members.len()!=ids.len(){return Err("unknown member");}
     let target=c(req.target[0],req.target[1]);
     if !sim.grid.in_bounds(&target){return Err("target outside map");}
     let initial=snapshot(&sim.units);
     let mut frames=Vec::new();
     if req.rigid&&members.len()>1 {
         let blocked=sim.units.iter().filter(|u|!ids.contains(&u.id)).flat_map(Unit::occupied_cells).collect();
         let mut body=FormationBody::join(&sim.grid,&members,&blocked)?;
         let (arrivals,previous)=body.search(&sim.grid,&blocked,&[target]);
         let route=body.route_from_search(target,&arrivals,&previous).ok_or("no route")?;
         let mut poses=vec![body.pose()];poses.extend(route);
         for pose in poses {
             if pose!=body.pose()&&!body.advance(&sim.grid,pose,&blocked){return Err("blocked transition");}
             for (id,at,_) in body.member_cells(pose){
                 let u=sim.units.iter_mut().find(|u|u.id==id).unwrap();u.pos=at;u.heading=pose.heading;
             }
             frames.push(snapshot(&sim.units));
         }
     }else{
         let order=Order{ids:req.selected,target,extraction:false};
         for _ in 0..32 {
             let plan=preview(&sim,&order);
             if coord(&plan.origin)==target{break;}
             sim.formation_moves=vec![FormationMove{unit_ids:order.ids.clone(),to_cell_id:pack_id(target.x,target.z)}];
             let before=snapshot(&sim.units);
             sim.move_formations(&mut Vec::new());
             let after=snapshot(&sim.units);
             if before==after{return Err("no route");}
             frames.push(after);
         }
     }
     Ok(json!({"initial":initial,"frames":frames}))
 }
