//! Deterministic routing over formation anchors and extended hull poses. A node is traversable only if
//! every member's translated footprint fits. Planning never consults hidden
//! contacts; execution checks actual occupancy before committing each step.
use super::{formation, BlockerKnowledge, CellRef, CubeCoord, FormationFootprint, Grid, HexHeading, SimState};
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retain_heading: Option<bool>,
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
type Pose=(CubeCoord,usize);
fn search_poses(grid:&Grid,footprint:&FormationFootprint,blocked:&HashSet<CubeCoord>,
    origin:CubeCoord,start_pose:usize,targets:&[CubeCoord])
    ->(HashMap<CubeCoord,usize>,HashMap<Pose,Pose>){
    let mut remaining:HashSet<_>=targets.iter().copied()
        .filter(|&p|p==origin||footprint.fits_any(grid,p,blocked)).collect();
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
            let forward=FormationFootprint::step_pose(current,next);
            // First try to face travel, before or after translation. Only if
            // neither is safe, retain the current per-member headings.
            let next_pose=if footprint.transition_fits(grid,current,pose,next,forward,blocked){forward}
                else if footprint.can_retain_heading()&&footprint.transition_fits(grid,current,pose,next,pose,blocked){pose}
                else{continue;};
            let node=(next,next_pose);
            if visited.contains(&node){continue;}
            visited.insert(node);
            previous.insert(node,(current,pose));
            queue.push_back(node);
        }
    }
    (arrivals,previous)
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

impl SimState {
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
        let visible = |p: CubeCoord| self.is_directly_visible(team, p);
        let occupied = self.movement_blockers(&request.unit_ids, BlockerKnowledge::Preview(team));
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
                let retain=next!=FormationFootprint::step_pose(from,anchor);
                from=anchor;pose=next;
                RouteStep{cell:CellRef::from_coord(&anchor),uncertain,
                    heading:if footprint.is_extended(){HexHeading::ALL.get(next).copied()}else{None},
                    occupied_cells:footprint.is_extended().then(||footprint.cells_at(anchor,next).map(|p|CellRef::from_coord(&p)).collect()),
                    turn_after_move:after.then_some(true),retain_heading:retain.then_some(true)}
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
