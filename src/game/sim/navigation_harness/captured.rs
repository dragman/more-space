//! Frozen real encounter geometry, independent of fleet decision memory.
use super::*;
use serde::Deserialize;

#[derive(Deserialize)]
struct Point {q:i32,r:i32}
impl Point {
    fn at(&self)->Result<CubeCoord,&'static str>{
        if self.q.abs_diff(0)>64||self.r.abs_diff(0)>64{return Err("capture coordinate out of range");}
        Ok(c(self.q,self.r))
    }
}
#[derive(Deserialize)]
struct Member {id:u32,team_id:TeamId,archetype:String,pos:Point,heading:String,movement_range:u32}
#[derive(Deserialize)]
struct Zone {id:u32,cells:Vec<Point>}
#[derive(Deserialize)]
struct Capture {
    source_commit:String,start:u64,expedition:u32,encounter_seed:u64,turn:u32,terminal_turn:u32,
    team:TeamId,grid_radius:u32,anchor:Point,members:Vec<Member>,known:Vec<Point>,actual:Vec<Point>,
    zones:Vec<Zone>,ranked_count:usize,reachable_count:usize,unrestricted_count:usize,
    unrestricted_reachable:usize,category:String,
}

fn mask(points:&[Point],grid:&Grid)->Result<HashSet<CubeCoord>,&'static str>{
    let result:HashSet<_>=points.iter().map(Point::at).collect::<Result<_,_>>()?;
    if result.iter().any(|p|!grid.in_bounds(p)){return Err("capture blocker outside map");}
    Ok(result)
}

fn probe(sim:&SimState,origin:CubeCoord,members:&[&Unit],footprint:&FormationFootprint,
    blocked:&HashSet<CubeCoord>)->Value{
    // Remove only policy ranking/rejection, not the resolver's geometry rules.
    let ranked=sim.navigation_capture_targets(origin,members,footprint,blocked);
    let reachable=sim.reachable_extraction_targets(origin,members,footprint,blocked,ranked.clone());
    let direct_steps=sim.grid.neighbors(&origin).iter().filter(|&&p|
        navigation::pose_path(&sim.grid,footprint,blocked,origin,occupancy::INITIAL_POSE,p)
            .is_some_and(|route|route.len()==1)).count();
    let first=reachable.first().and_then(|&p|
        navigation::pose_path(&sim.grid,footprint,blocked,origin,occupancy::INITIAL_POSE,p)
            .map(|route|json!({"target":CellRef::from_coord(&p),
                "steps":route.iter().map(|(at,pose)|{
                    let mut cells:Vec<_>=footprint.cells_at(*at,*pose).collect();cells.sort_by_key(|p|(p.x,p.z));
                    json!({"cell":CellRef::from_coord(at),"heading":HexHeading::ALL[*pose],
                        "occupied_cells":cells.iter().map(CellRef::from_coord).collect::<Vec<_>>()})
                }).collect::<Vec<_>>()})));
    let mut overlaps:Vec<_>=footprint.cells_at(origin,occupancy::INITIAL_POSE)
        .filter(|p|blocked.contains(p)).collect();
    overlaps.sort_by_key(|p|(p.x,p.z));overlaps.dedup();
    let mut outside:Vec<_>=footprint.cells_at(origin,occupancy::INITIAL_POSE).filter(|p|!sim.grid.in_bounds(p)).collect();
    outside.sort_by_key(|p|(p.x,p.z));outside.dedup();
    let mut seen=HashSet::new();
    let physical_violations=members.iter().flat_map(|u|u.occupied_cells())
        .filter(|p|!sim.grid.in_bounds(p)||!seen.insert(*p)).count();
    json!({"candidate_endpoints":ranked.len(),"reachable_endpoints":reachable.len(),
        "initial_pose_fits":footprint.fits_pose(&sim.grid,origin,occupancy::INITIAL_POSE,blocked),
        "initial_blocker_overlap":overlaps.iter().map(CellRef::from_coord).collect::<Vec<_>>(),
        "initial_out_of_bounds":outside.iter().map(CellRef::from_coord).collect::<Vec<_>>(),
        "physical_violations":physical_violations,
        "direct_steps":direct_steps,"first_route":first})
}


fn rigid_body_probe(sim:&SimState,members:&[&Unit],blocked:&HashSet<CubeCoord>)->Value{
    use super::super::formation_body::{BodyPose,FormationBody};
    let body=match FormationBody::join(&sim.grid,members,blocked){
        Ok(body)=>body,Err(reason)=>return json!({"joined":false,"reason":reason,"reachable_endpoints":0}),
    };
    let zone_at=|p:CubeCoord|sim.extraction_zones.iter().find(|z|z.cells.iter().any(|c|coord(c)==p)).map(|z|z.id);
    let zone=|pose:BodyPose| {
        let zones:Vec<_>=body.member_cells(pose).into_iter().filter_map(|(_,at,cells)|
            zone_at(at).or_else(||sim.extraction_zones.iter().find(|z|z.cells.iter().any(|c|cells.contains(&coord(c)))).map(|z|z.id))).collect();
        zones.first().copied().filter(|z|zones.iter().all(|other|other==z))
    };
    let mut candidates:Vec<_>=sim.grid.cells.iter().map(|c|c.coord).filter(|&at|HexHeading::ALL.into_iter().any(|h|{
        let pose=BodyPose::at(at,h);
        zone(pose).is_some()&&body.fits(&sim.grid,pose,blocked)
    })).collect();
    candidates.sort_by_key(|p|(p.x,p.z));
    let (arrivals,previous)=body.search(&sim.grid,blocked,&candidates);
    let mut reachable=0usize;
    let mut first=None;
    for target in &candidates {
        let Some(route)=body.route_from_search(*target,&arrivals,&previous) else {continue;};
        if zone(route.last().copied().unwrap_or(body.pose())).is_none(){continue;}
        let mut replay=body.clone();
        if route.iter().all(|&p|replay.advance(&sim.grid,p,blocked)){
            reachable+=1;
            if first.is_none(){
                first=Some(json!({"target":CellRef::from_coord(target),"steps":route.iter().map(|p|json!({
                    "cell":CellRef::from_coord(&p.anchor()),"heading":p.heading,
                })).collect::<Vec<_>>() }));
            }
        }
    }
    json!({"joined":true,"pivot_id":body.pivot_id(),"initial_anchor":CellRef::from_coord(&body.pose().anchor()),
        "initial_heading":body.pose().heading,"candidate_endpoints":candidates.len(),"reachable_endpoints":reachable,"first_route":first})
}

fn replay(capture:&Capture)->Result<Value,&'static str>{
    if !(1..=32).contains(&capture.grid_radius)||capture.members.is_empty()||capture.members.len()>16
        ||capture.team>=16||capture.terminal_turn<capture.turn{return Err("invalid capture bounds");}
    let config=SimConfig{grid_radius:capture.grid_radius,team_count:usize::from(capture.team)+2,
        min_units_per_team:1,max_units_per_team:1,max_loot:0,..SimConfig::default()};
    // Fixture construction uses the same empty native state as synthetic tests.
    let mut rng=ChaCha8Rng::seed_from_u64(capture.encounter_seed);
    let mut sim=SimState::new_with_rosters_and_groups(&mut rng,config,&BTreeMap::new(),false,None,None,None);
    sim.units.clear();sim.loot.clear();sim.exits.clear();sim.rival_fleets.clear();
    let mut ids=Vec::new();
    for m in &capture.members {
        let archetype=match m.archetype.as_str(){
            "scout"=>AiArchetype::Scout,"dreadnaught"=>AiArchetype::Dreadnaught,_=>return Err("unknown capture hull")};
        let heading=match m.heading.as_str(){
            "north_east"=>HexHeading::NorthEast,"east"=>HexHeading::East,"south_east"=>HexHeading::SouthEast,
            "south_west"=>HexHeading::SouthWest,"west"=>HexHeading::West,"north_west"=>HexHeading::NorthWest,
            _=>return Err("unknown capture heading")};
        if m.team_id!=capture.team||ids.contains(&m.id)||!sim.grid.in_bounds(&m.pos.at()?) {
            return Err("invalid capture member");
        }
        let mut u=unit(m.id,m.team_id,archetype,m.pos.at()?,heading);
        u.stats.movement_range=m.movement_range;sim.units.push(u);ids.push(m.id);
    }
    sim.extraction_zones=capture.zones.iter().map(|z|{
        let cells=z.cells.iter().map(|p|{let at=p.at()?;if !sim.grid.in_bounds(&at){return Err("capture zone outside map");}Ok(CellRef::from_coord(&at))}).collect::<Result<Vec<_>,_>>()?;
        Ok(ExtractionZone{id:z.id,cells})
    }).collect::<Result<Vec<_>,&'static str>>()?;
    sim.extraction_groups=vec![ids.clone()];
    // Origin is the canonical anchor for this implementation, not necessarily
    // the source prototype's pivot. Query the actual preview, not a copy.
    let origin=coord(&sim.preview_route_for_team(&RouteRequest{unit_ids:ids.clone(),targets:vec![]},capture.team)?.origin);
    let members:Vec<_>=sim.units.iter().collect();
    let footprint=FormationFootprint::new(origin,members.iter().copied());
    let known=mask(&capture.known,&sim.grid)?;
    let actual=mask(&capture.actual,&sim.grid)?;
    let individuals:Vec<_>=members.iter().map(|&u|{
        // Freeze the other member hulls, then ask if this ship has a route alone.
        let mut blocked=actual.clone();
        blocked.extend(members.iter().copied().filter(|v|v.id!=u.id).flat_map(Unit::occupied_cells));
        let hull=FormationFootprint::new(u.pos,[u]);
        json!({"unit_id":u.id,"actual":probe(&sim,u.pos,&[u],&hull,&blocked)})
    }).collect();
    let sorted=|set:&HashSet<CubeCoord>|{
        let mut cells:Vec<_>=set.iter().collect();cells.sort_by_key(|p|(p.x,p.z));
        cells.into_iter().map(CellRef::from_coord).collect::<Vec<_>>()
    };
    Ok(json!({"schema":"navigation_capture_v1","source_commit":capture.source_commit,"start":capture.start,
        "expedition":capture.expedition,"encounter_seed":capture.encounter_seed,"turn":capture.turn,
        "terminal_turn":capture.terminal_turn,"team":capture.team,"grid_radius":capture.grid_radius,
        "source_anchor":CellRef::from_coord(&capture.anchor.at()?),"origin":CellRef::from_coord(&origin),
        "initial":snapshot(&sim.units),"zones":sim.extraction_zones,
        "known_blockers":sorted(&known),"actual_blockers":sorted(&actual),"individuals":individuals,
        "recorded":{"category":capture.category,"ranked_count":capture.ranked_count,
            "reachable_count":capture.reachable_count,"unrestricted_count":capture.unrestricted_count,
            "unrestricted_reachable":capture.unrestricted_reachable},
        "rigid_body_prototype":{"known":rigid_body_probe(&sim,&members,&known),
            "actual":rigid_body_probe(&sim,&members,&actual),"empty":rigid_body_probe(&sim,&members,&HashSet::new())},
        "known":probe(&sim,origin,&members,&footprint,&known),
        "actual":probe(&sim,origin,&members,&footprint,&actual),
        "empty":probe(&sim,origin,&members,&footprint,&HashSet::new())}))
}

pub fn run_navigation_capture(raw:&str)->Result<Vec<Value>,&'static str>{
    let captures:Vec<Capture>=serde_json::from_str(raw).map_err(|_|"invalid capture JSON")?;
    if captures.is_empty()||captures.len()>100{return Err("invalid capture count");}
    captures.iter().map(replay).collect()
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn stranded_capture_replay_is_deterministic(){
        let raw=include_str!("../../../../fixtures/navigation/stranded-rivals.json");
        let a=run_navigation_capture(raw).unwrap();
        assert_eq!(a,run_navigation_capture(raw).unwrap());
        assert!(!a.is_empty());
        for report in a{
            assert_eq!(report["terminal_turn"],60);
            assert_eq!(report["empty"]["physical_violations"],0);
            println!("RIGID_BODY_CAPTURE {}",json!({"known":report["rigid_body_prototype"]["known"]["reachable_endpoints"],
                "actual":report["rigid_body_prototype"]["actual"]["reachable_endpoints"],"empty":report["rigid_body_prototype"]["empty"]["reachable_endpoints"]}));
            for mask in ["known","actual","empty"] {
                assert!(report[mask]["reachable_endpoints"].as_u64().unwrap()>0,
                    "captured stranded fleet must retain an extraction route with {mask} blockers");
                assert_eq!(report["rigid_body_prototype"][mask]["joined"],true,"rigid join should be legal: {mask}");
                assert!(report["rigid_body_prototype"][mask]["reachable_endpoints"].as_u64().unwrap()>0,
                    "rigid body must retain an extraction route with {mask} blockers");
            }
        }
    }
}
