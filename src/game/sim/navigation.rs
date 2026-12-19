//! Deterministic A* over formation anchors. A node is traversable only if
//! every member's translated footprint fits. Planning never consults hidden
//! contacts; execution checks actual occupancy before committing each step.
use super::{formation, CellRef, CubeCoord, Grid, SimState};
use crate::hex::{travel_ticks, CELL_STEP_TICKS};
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

fn translate(p: CubeCoord, from: CubeCoord, to: CubeCoord) -> CubeCoord {
    CubeCoord::new(p.x + to.x - from.x, p.y + to.y - from.y, p.z + to.z - from.z)
}

fn path(grid: &Grid, origin: CubeCoord, target: CubeCoord, fits: impl Fn(CubeCoord) -> bool) -> Option<Vec<CubeCoord>> {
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
        let mut occupied: HashSet<_> = self.units.iter().filter(|u| u.hp > 0 && !ids.contains(&u.id) && (u.team_id == team || visible(u.pos))).map(|u| u.pos).collect();
        if self.environment.is_some() {
            occupied.extend(self.loot.iter().filter(|l| !l.claimed && visible(l.pos)).map(|l| l.pos));
        }
        let fits = |anchor| positions.iter().all(|&p| {
            let next = translate(p, origin, anchor);
            self.grid.in_bounds(&next) && !occupied.contains(&next)
        });
        let mut start = origin;
        let mut blocked = false;
        let mut legs = Vec::new();
        for &id in &request.targets {
            let target = self.grid.cells[self.grid.cell_index(id).ok_or("invalid route target")?].coord;
            let route = if blocked { None } else { path(&self.grid, start, target, &fits) };
            let steps = route.map(|route| route.into_iter().map(|anchor| RouteStep {
                cell: CellRef::from_coord(&anchor),
                uncertain: positions.iter().any(|&p| !visible(translate(p, origin, anchor))),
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
