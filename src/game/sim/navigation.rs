//! Deterministic routing over formation anchors and extended hull poses. A node is traversable only if
//! every member's translated footprint fits. Planning never consults hidden
//! contacts; execution checks actual occupancy before committing each step.
use super::{formation, BlockerKnowledge, CellRef, CubeCoord, FormationFootprint, Grid, HexHeading, SimState, Unit, cube_distance};
use super::formation_body::{BodyPose,FormationBody};
use crate::hex::{travel_ticks, CELL_STEP_TICKS};
use super::occupancy::INITIAL_POSE;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

#[derive(Debug, Deserialize)]
pub struct RouteRequest {
    pub unit_ids: Vec<u32>,
    pub targets: Vec<u64>,
}

#[derive(Debug, Deserialize)]
pub struct SalvageApproachRequest {
    pub unit_ids: Vec<u32>,
    pub target_cell_id: u64,
}
#[derive(Debug, Serialize)]
pub struct SalvageApproach {
    pub unit_id: u32,
    pub target: Option<CellRef>,
}
#[derive(Debug, Serialize)]
pub struct RouteStep {
    pub cell: CellRef,
    pub uncertain: bool,
    // Canonical arrival pose for multi-cell formations.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heading: Option<HexHeading>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub occupied_cells: Option<Vec<CellRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_after_move: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct RouteLeg {
    pub target: CellRef,
    // Excludes the starting anchor; None means no route fits.
    pub steps: Option<Vec<RouteStep>>,
}

#[derive(Debug, Serialize)]
pub struct RoutePreview {
    pub origin: CellRef,
    pub movement_range: u32,
    pub legs: Vec<RouteLeg>,
}

pub(super) fn path(grid: &Grid, origin: CubeCoord, target: CubeCoord, fits: impl Fn(CubeCoord) -> bool) -> Option<Vec<CubeCoord>> {
    if origin == target { return Some(Vec::new()); }
    if !fits(target) { return None; }
    let mut open = BinaryHeap::new();
    let mut costs = HashMap::from([(origin, 0u64)]);
    let mut previous = HashMap::new();
    let h = travel_ticks(&origin, &target);
    open.push(Reverse((h, h, origin.x, origin.z, 0u64)));
    while let Some(Reverse((_, _, x, z, cost))) = open.pop() {
        let current = CubeCoord::new(x, -x-z, z);
        if costs.get(&current) != Some(&cost) { continue; }
        if current == target {
            let mut route = Vec::new();
            let mut node = target;
            while node != origin {
                route.push(node);
                node = previous[&node];
            }
            route.reverse();
            return Some(route);
        }
        for next in grid.neighbors(&current) {
            let g = cost + CELL_STEP_TICKS;
            if !fits(next) || costs.get(&next).is_some_and(|old| *old <= g) { continue; }
            costs.insert(next, g);
            previous.insert(next, current);
            let h = travel_ticks(&next, &target);
            // Prefer progress towards the goal, then stable axial ordering.
            open.push(Reverse((g+h, h, next.x, next.z, g)));
        }
    }
    None
}

/// A deterministic shortest-path traversal of (anchor, arrival heading).
/// All steps cost the same. Target-independent ordering lets extraction
/// evaluate multiple destinations with the same traversal that movement uses.
pub(super) type Pose=(CubeCoord,usize);
// The search depends on a geometry adapter, not a particular footprint.
// Keep ordering and travel-heading semantics identical for the live resolver.
pub(super) fn search_poses_with(grid:&Grid,origin:CubeCoord,start_pose:usize,targets:&[CubeCoord],
    fits_any:impl Fn(CubeCoord)->bool,transition_fits:impl Fn(CubeCoord,usize,CubeCoord,usize)->bool)
    ->(HashMap<CubeCoord,usize>,HashMap<Pose,Pose>){
    let mut remaining:HashSet<_>=targets.iter().copied()
        .filter(|&p|p==origin||fits_any(p)).collect();
    let start=(origin,start_pose);
    let mut visited=HashSet::from([start]);
    let mut queue=std::collections::VecDeque::from([start]);
    let mut arrivals=HashMap::new();
    let mut previous=HashMap::new();
    while !remaining.is_empty(){
        let Some((current,pose))=queue.pop_front() else{break;};
        if remaining.remove(&current){
            arrivals.insert(current,pose);
            if remaining.is_empty(){break;}
        }
        let mut neighbors=grid.neighbors(&current);
        neighbors.sort_by_key(|p|(p.x,p.z));
        for next in neighbors{
            let next_pose=FormationFootprint::step_pose(current,next);
            let node=(next,next_pose);
            if visited.contains(&node)
                ||!transition_fits(current,pose,next,next_pose){continue;}
            visited.insert(node);
            previous.insert(node,(current,pose));
            queue.push_back(node);
        }
    }
    (arrivals,previous)
}

fn search_poses(grid:&Grid,footprint:&FormationFootprint,blocked:&HashSet<CubeCoord>,
    origin:CubeCoord,start_pose:usize,targets:&[CubeCoord])
    ->(HashMap<CubeCoord,usize>,HashMap<Pose,Pose>){
    search_poses_with(grid,origin,start_pose,targets,|p|footprint.fits_any(grid,p,blocked),
        |a,pose,b,next|footprint.transition_fits(grid,a,pose,b,next,blocked))
}

pub(super) fn pose_arrivals(grid:&Grid,footprint:&FormationFootprint,blocked:&HashSet<CubeCoord>,
    origin:CubeCoord,targets:&[CubeCoord])->HashMap<CubeCoord,usize>{
    search_poses(grid,footprint,blocked,origin,INITIAL_POSE,targets).0
}

pub(super) fn pose_path(grid:&Grid, footprint:&FormationFootprint, blocked:&HashSet<CubeCoord>,
    origin:CubeCoord, start_pose:usize,target:CubeCoord)->Option<Vec<(CubeCoord,usize)>>{
    if !footprint.is_extended(){
        let route=path(grid,origin,target,|p|footprint.fits(grid,p,blocked))?;
        let mut from=origin;
        return Some(route.into_iter().map(|p|{let h=FormationFootprint::step_pose(from,p);from=p;(p,h)}).collect());
    }
    let (arrivals,previous)=search_poses(grid,footprint,blocked,origin,start_pose,&[target]);
    let mut node=(target,*arrivals.get(&target)?);
    let mut route=Vec::new();
    while node!=(origin,start_pose){route.push(node);node=previous[&node];}
    route.reverse();Some(route)
}

// Shared interaction planner. Reach is a property of the resolved group
// pose, not of the member chosen to open a container or store cargo.
fn immediate_approach(members:&[&Unit],anchor:CubeCoord,target:CubeCoord,reach:u32,
    valid:&impl Fn(CubeCoord)->bool)->Option<(u32,CubeCoord)> {
    if !valid(anchor) { return None; }
    members.iter().filter(|u|cube_distance(&u.pos,&target)<=reach)
        .min_by_key(|u|u.id).map(|u|(u.id,anchor))
}

fn body_approach_targets(grid:&Grid,body:&FormationBody,target:CubeCoord,reach:u32,
    valid:&impl Fn(CubeCoord)->bool)->Vec<CubeCoord> {
    let anchor=body.pose().anchor();
    let berths:Vec<_>=grid.cells.iter().map(|c|c.coord).filter(|p|cube_distance(p,&target)<=reach).collect();
    let mut candidates=HashSet::new();
    for heading in HexHeading::ALL {
        for (_,at,_) in body.member_cells(BodyPose::at(anchor,heading)) {
            candidates.extend(berths.iter().map(|&p|CubeCoord::new(p.x+anchor.x-at.x,p.y+anchor.y-at.y,p.z+anchor.z-at.z)));
        }
    }
    candidates.into_iter().filter(|&p|grid.orderable(&p)&&valid(p)).collect()
}

fn body_approach_choice(body:&FormationBody,target:CubeCoord,reach:u32,targets:Vec<CubeCoord>,
    arrivals:&HashMap<CubeCoord,usize>)->Option<(u32,CubeCoord)> {
    let anchor=body.pose().anchor();
    targets.into_iter().filter_map(|p|{
        let heading=HexHeading::ALL[*arrivals.get(&p)?];
        let id=body.member_cells(BodyPose::at(p,heading)).iter().filter(|(_,at,_)|cube_distance(at,&target)<=reach)
            .map(|(id,_,_)|*id).min()?;
        Some((id,p))
    }).min_by_key(|(_,p)|(cube_distance(p,&anchor),cube_distance(p,&target),p.x,p.z))
}

pub(super) fn approach(grid:&Grid,members:&[&Unit],body:Option<&FormationBody>,
    blocked:&HashSet<CubeCoord>,target:CubeCoord,reach:u32,valid:impl Fn(CubeCoord)->bool)
    ->Option<(u32,CubeCoord)> {
    let anchor=body.map_or_else(||members.first().expect("nonempty approach").pos,|b|b.pose().anchor());
    if let Some(result)=immediate_approach(members,anchor,target,reach,&valid) {
        return Some(result);
    }
    if members.iter().any(|u|u.stats.movement_range==0){return None;}
    if let Some(b)=body {
        let targets=body_approach_targets(grid,b,target,reach,&valid);
        let (arrivals,_)=b.search(grid,blocked,&targets);
        body_approach_choice(b,target,reach,targets,&arrivals)
    } else if members.len()==1 {
        let footprint=FormationFootprint::new(anchor,members.iter().copied());
        let targets:Vec<_>=grid.cells.iter().map(|c|c.coord)
            .filter(|p|cube_distance(p,&target)<=reach)
            .filter(|&p|valid(p)&&footprint.fits_any(grid,p,blocked)).collect();
        let arrivals=pose_arrivals(grid,&footprint,blocked,anchor,&targets);
        targets.into_iter().filter(|p|arrivals.contains_key(p)).min_by_key(|p|(cube_distance(p,&anchor),cube_distance(p,&target),p.x,p.z))
            .map(|p|(members[0].id,p))
    } else {None}
}

// Evaluate competing interaction targets against one immutable fleet pose and
// blocker set. BFS visits poses in target-independent order, so the first
// arrival heading for every anchor is identical to an independent search.
// Preserve the per-target candidate sets and ranking, including immediate
// interactions; only the reachability traversal is shared.
pub(super) fn approaches(grid:&Grid,members:&[&Unit],body:Option<&FormationBody>,
    blocked:&HashSet<CubeCoord>,targets:&[CubeCoord],reach:u32,valid:impl Fn(CubeCoord)->bool)
    ->Vec<Option<(u32,CubeCoord)>> {
    let Some(body)=body.filter(|_|targets.len()>1) else {
        return targets.iter().map(|&target|approach(grid,members,body,blocked,target,reach,&valid)).collect();
    };
    let anchor=body.pose().anchor();
    let immediate:Vec<_>=targets.iter().map(|&target|immediate_approach(members,anchor,target,reach,&valid)).collect();
    if members.iter().any(|u|u.stats.movement_range==0){return immediate;}
    let candidates:Vec<_>=targets.iter().zip(&immediate).map(|(&target,result)|{
        if result.is_some() { Vec::new() } else { body_approach_targets(grid,body,target,reach,&valid) }
    }).collect();
    let union:HashSet<_>=candidates.iter().flatten().copied().collect();
    if union.is_empty() { return immediate; }
    let (arrivals,_)=body.search(grid,blocked,&union.into_iter().collect::<Vec<_>>());
    targets.iter().zip(immediate).zip(candidates).map(|((&target,result),options)|{
        result.or_else(||body_approach_choice(body,target,reach,options,&arrivals))
    }).collect()
}

impl SimState {
    pub(crate) fn preview_salvage_approach(&self,request:&SalvageApproachRequest)->Result<Option<SalvageApproach>,&'static str>{
        let ids:HashSet<_>=request.unit_ids.iter().copied().collect();
        let members:Vec<_>=self.units.iter().filter(|u|ids.contains(&u.id)&&u.team_id==0&&u.hp>0).collect();
        if ids.is_empty()||ids.len()!=request.unit_ids.len()||members.len()!=ids.len(){return Err("invalid route members");}
        let target=if let Some(idx)=self.grid.cell_index(request.target_cell_id) {self.grid.cells[idx].coord}
            else if let Some(loot)=self.loot.iter().find(|l|super::pack_id(l.pos.x,l.pos.z)==request.target_cell_id&&self.grid.in_bounds(&l.pos)){loot.pos}
            else {return Err("invalid route target");};
        if !self.is_directly_visible(0,target)||!self.loot.iter().any(|l|!l.claimed&&l.pos==target){return Ok(None);}
        // Immediate interaction does not require a movement/assembly step.
        if let Some(u)=members.iter().filter(|u|cube_distance(&u.pos,&target)<=1).min_by_key(|u|u.id){
            return Ok(Some(SalvageApproach{unit_id:u.id,target:None}));
        }
        if members.iter().any(|u|u.stats.movement_range==0){return Ok(None);}
        let occupied=self.movement_blockers(&request.unit_ids,BlockerKnowledge::Preview(0));
        let body=if members.len()>1 {self.body_for_members(&members,&occupied).ok()}else{None};
        Ok(approach(&self.grid,&members,body.as_ref(),&occupied,target,1,|_|true)
            .map(|(unit_id,p)|SalvageApproach{unit_id,target:Some(CellRef::from_coord(&p))}))
    }

    pub(crate) fn preview_route(&self, request: &RouteRequest) -> Result<RoutePreview, &'static str> {
        self.preview_route_for_team(request, 0)
    }

    pub(super) fn preview_route_for_team(&self, request: &RouteRequest, team: super::TeamId) -> Result<RoutePreview, &'static str> {
        let ids: HashSet<_> = request.unit_ids.iter().copied().collect();
        let members: Vec<_> = self.units.iter().filter(|u| ids.contains(&u.id) && u.team_id == team && u.hp > 0).collect();
        if ids.is_empty() || ids.len() != request.unit_ids.len() || members.len() != ids.len() {
            return Err("invalid route members");
        }
        let positions: Vec<_> = members.iter().map(|u| u.pos).collect();
        let origin = formation::anchor(&positions);
        let movement_range = members.iter().map(|u| u.stats.movement_range).min().unwrap_or(0);
        // An immobile member pins the entire group. Do not search or assemble
        // a new rigid pose; only a hold at the current pivot is reachable.
        if movement_range==0 {
            let origin=self.formation_origin(&request.unit_ids).ok_or("invalid route members")?;
            let mut blocked=false;
            let mut legs=Vec::new();
            for &id in &request.targets {
                let target=CellRef::from_coord(&self.grid.cells[self.grid.cell_index(id).ok_or("invalid route target")?].coord);
                blocked|=target.id!=origin.id;
                legs.push(RouteLeg{target,steps:(!blocked).then(Vec::new)});
            }
            return Ok(RoutePreview{origin,movement_range,legs});
        }
        let visible = |p: CubeCoord| self.is_directly_visible(team, p);
        let occupied = self.movement_blockers(&request.unit_ids, BlockerKnowledge::Preview(team));
        if members.len()>1 {
            let mut body=self.body_for_members(&members,&occupied)?;
            let origin=body.pose().anchor();
            let mut legs=Vec::new();
            let mut failed=false;
            for &id in &request.targets {
                let target=self.grid.cells[self.grid.cell_index(id).ok_or("invalid route target")?].coord;
                let steps=if failed {None} else {
                    let (arrivals,previous)=body.search(&self.grid,&occupied,&[target]);
                    body.route_from_search(target,&arrivals,&previous).map(|route|route.into_iter().map(|pose|{
                        let cells:Vec<_>=body.member_cells(pose).into_iter().flat_map(|(_,_,cells)|cells).collect();
                        let uncertain=cells.iter().any(|&p|!visible(p));
                        assert!(body.advance(&self.grid,pose,&occupied));
                        RouteStep{cell:CellRef::from_coord(&pose.anchor()),uncertain,heading:Some(pose.heading),occupied_cells:Some(cells.iter().map(CellRef::from_coord).collect()),turn_after_move:None}
                    }).collect())
                };
                failed|=steps.is_none();
                legs.push(RouteLeg{target:CellRef::from_coord(&target),steps});
            }
            return Ok(RoutePreview{origin:CellRef::from_coord(&origin),movement_range,legs});
        }
        let footprint = FormationFootprint::new(origin, members.iter().copied());
        let mut start = origin;
        let mut pose=INITIAL_POSE;
        let mut blocked = false;
        let mut legs = Vec::new();
        for &id in &request.targets {
            let target = self.grid.cells[self.grid.cell_index(id).ok_or("invalid route target")?].coord;
            let route=if blocked{None}else{pose_path(&self.grid,&footprint,&occupied,start,pose,target)};
            let mut from=start;
            let steps=route.map(|route|route.into_iter().map(|(anchor,next)|{
                let after=footprint.transition_order(&self.grid,from,pose,anchor,next,&occupied).expect("validated route");
                let uncertain=!footprint.transition_visible(from,pose,anchor,next,after,&visible);
                from=anchor;pose=next;
                RouteStep{cell:CellRef::from_coord(&anchor),uncertain,
                    heading:footprint.is_extended().then(||HexHeading::ALL[next]),
                    occupied_cells:footprint.is_extended().then(||footprint.cells_at(anchor,next).map(|p|CellRef::from_coord(&p)).collect()),
                    turn_after_move:after.then_some(true)}
            }).collect());
            blocked |= steps.is_none();
            legs.push(RouteLeg { target: CellRef::from_coord(&target), steps });
            start = target;
        }
        Ok(RoutePreview { origin: CellRef::from_coord(&origin), movement_range, legs })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::cube_distance;
    fn c(q:i32,r:i32)->CubeCoord { CubeCoord::new(q,-q-r,r) }
    #[test]
    fn takes_shortest_detour_and_is_deterministic() {
        let grid=Grid::new(4);
        let fits=|p| p!=c(1,0);
        let route=path(&grid,c(0,0),c(2,0),fits).unwrap();
        assert_eq!(route.len(),3);
        assert_eq!(route.last(),Some(&c(2,0)));
        assert!(route.iter().all(|&p|fits(p)));
        assert!(std::iter::once(c(0,0)).chain(route.iter().copied()).zip(route.iter()).all(|(a,b)|cube_distance(&a,b)==1));
        assert_eq!(path(&grid,c(0,0),c(2,0),fits),Some(route));
    }
    #[test]
    fn footprint_and_unreachable_destination() {
        let grid=Grid::new(3);
        let fits=|p:CubeCoord| [p,c(p.x+1,p.z)].iter().all(|v|grid.in_bounds(v)&&*v!=c(2,0));
        assert!(path(&grid,c(0,0),c(3,0),fits).is_none());
        assert!(path(&grid,c(0,0),c(1,0),fits).is_none());
        let route=path(&grid,c(0,0),c(1,1),fits).unwrap();
        assert!(route.iter().all(|&p|fits(p)));
        assert_eq!(path(&grid,c(0,0),c(0,0),fits),Some(vec![]));
    }
}
