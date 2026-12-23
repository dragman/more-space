//! Shared formation geometry for canonical campaign navigation.
//! The pose and member offsets use fixed world ticks in a 60-degree basis.
//! Only the external map adapter projects them onto the navigation lattice.
use super::{CubeCoord, Grid, HexHeading, HullDimensions, Unit, Footprint};
use super::occupancy::{heading_index, axis_heading, rotation_path};
use crate::hex::{CELL_STEP_TICKS,TICKS_PER_REFERENCE};
use std::collections::HashSet;
use std::sync::Arc;

#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub(super) struct WorldTicks { q:i64, r:i64 }
impl WorldTicks {
    fn from_cell(p:CubeCoord)->Self {
        let s=CELL_STEP_TICKS as i64;
        Self{q:i64::from(p.x)*s,r:i64::from(p.z)*s}
    }
    fn cell(self)->Option<CubeCoord>{
        let s=CELL_STEP_TICKS as i64;
        if self.q%s!=0||self.r%s!=0{return None;}
        let q=i32::try_from(self.q/s).ok()?;
        let r=i32::try_from(self.r/s).ok()?;
        Some(CubeCoord::new(q,-q-r,r))
    }
    fn add(self,other:Self)->Self {Self{q:self.q+other.q,r:self.r+other.r}}
    fn sub(self,other:Self)->Self {Self{q:self.q-other.q,r:self.r-other.r}}
    fn rotated(mut self,turns:usize)->Self {
        for _ in 0..turns%6 {self=Self{q:self.q+self.r,r:-self.q};}
        self
    }
    #[cfg(test)]
    fn squared_distance(self,other:Self)->i128 {
        let d=self.sub(other);let q=i128::from(d.q);let r=i128::from(d.r);
        q*q+q*r+r*r
    }
}
// Minimise squared Cartesian distance to the exact centroid, with stable
// lexicographic tie breaking. The nearest lattice point lies among the
// floor/ceiling combinations of its two axial coordinates.
fn nearest_centroid_cell(centres:&[WorldTicks])->WorldTicks {
    let n=centres.len() as i128;
    let step=i128::from(CELL_STEP_TICKS);
    let denominator=n*step;
    let q:i128=centres.iter().map(|p|i128::from(p.q)).sum();
    let r:i128=centres.iter().map(|p|i128::from(p.r)).sum();
    let a=q.div_euclid(denominator);
    let b=r.div_euclid(denominator);
    let (_,x,z)=[a,a+1].into_iter().flat_map(|x|[b,b+1].into_iter().map(move |z|{
        let dq=x*denominator-q;
        let dr=z*denominator-r;
        (dq*dq+dq*dr+dr*dr,x,z)
    })).min().unwrap();
    WorldTicks{q:i64::try_from(x*step).unwrap(),r:i64::try_from(z*step).unwrap()}
}
fn turns(h:HexHeading)->usize {(heading_index(h)+5)%6} // East is the local +q axis.
fn centre_offset(dimensions:HullDimensions,heading:HexHeading)->WorldTicks {
    WorldTicks{q:dimensions.centre_offset_ticks(),r:0}.rotated(turns(axis_heading(heading)))
}

#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub(super) struct BodyPose {
    pub(super) position:WorldTicks,
    pub(super) heading:HexHeading,
}
impl BodyPose {
    pub(super) fn at(anchor:CubeCoord,heading:HexHeading)->Self{
        Self{position:WorldTicks::from_cell(anchor),heading}
    }
    pub(super) fn anchor(self)->CubeCoord {
        self.position.cell().expect("prototype navigation anchor on lattice")
    }
}

#[derive(Debug,Clone)]
struct MemberGeometry {
    id:u32,
    local:WorldTicks,
    dimensions:HullDimensions,
    raster:Footprint,
}

/// Stable local geometry plus one mutable pose; never rebuild a body during a route.
/// Members share the same heading. On joining, alignment is resolved once at
/// the current anchors. If no common orientation is legal, reject the join.
#[derive(Debug,Clone)]
pub(super) struct FormationBody {
    geometry:Arc<BodyGeometry>,
    pose:BodyPose,
}

#[derive(Debug,Clone)]
struct BodyGeometry {
    members:Vec<MemberGeometry>,
    // Relative external occupancy, shared by all previews of the same body.
    occupied_offsets:[Vec<CubeCoord>;6],
}

impl FormationBody {
    pub(super) fn pose(&self)->BodyPose{self.pose}
    pub(super) fn matches_members(&self,members:&[&Unit])->bool {
        self.geometry.members.len()==members.len() &&
            self.member_positions(self.pose).iter().all(|(id,at)|
                members.iter().any(|u|u.id==*id&&Some(u.pos)==at.cell()&&u.heading==self.pose.heading))
            && self.geometry.members.iter().all(|m|
                members.iter().any(|u|u.id==m.id&&u.hull_dimensions==m.dimensions))
    }
    pub(super) fn retain_members(&mut self,live:&HashSet<u32>){
        Arc::make_mut(&mut self.geometry).members.retain(|m|live.contains(&m.id));
        self.cache_occupancy();
    }
    fn cache_occupancy(&mut self){
        let zero=CubeCoord::new(0,0,0);
        let offsets=std::array::from_fn(|i|{
            self.member_cells(BodyPose::at(zero,HexHeading::ALL[i])).into_iter()
                .flat_map(|(_,_,cells)|cells).collect()
        });
        Arc::make_mut(&mut self.geometry).occupied_offsets=offsets;
    }
    pub(super) fn join(grid:&Grid,members:&[&Unit],blocked:&HashSet<CubeCoord>)->Result<Self,&'static str>{
        if members.is_empty(){return Err("body requires at least one member");}
        let mut sorted=members.to_vec();
        sorted.sort_by_key(|u|u.id);
        if sorted.windows(2).any(|p|p[0].id==p[1].id){return Err("duplicate member");}
        if sorted.iter().any(|u|u.hp<=0||u.team_id!=sorted[0].team_id){return Err("invalid member");}
        // Stable ID only breaks the initial alignment preference.
        let base=heading_index(sorted[0].heading);
        // Nearest legal common orientation first.
        let alignments: &[usize] = if sorted.len()==1 { &[0] } else { &[0,1,5,2,4,3] };
        for &delta in alignments {
            let heading=HexHeading::ALL[(base+delta)%6];
            let orientation=turns(heading);
            // Choose the lattice pivot nearest the physical centroid after alignment.
            let centres:Vec<_>=sorted.iter().map(|u|WorldTicks::from_cell(u.pos)
                .add(centre_offset(u.hull_dimensions,heading))).collect();
            let origin=nearest_centroid_cell(&centres);
            // Store physical centres relative to the virtual origin.
            let geometry=sorted.iter().map(|u|MemberGeometry{
                id:u.id,local:WorldTicks::from_cell(u.pos).add(centre_offset(u.hull_dimensions,heading)).sub(origin).rotated((6-orientation)%6),
                dimensions:u.hull_dimensions,
                raster:Footprint::from_dimensions(u.hull_dimensions,CELL_STEP_TICKS),
            }).collect();
            let mut body=Self{geometry:Arc::new(BodyGeometry{members:geometry,
                occupied_offsets:Default::default()}),pose:BodyPose{position:origin,heading}};
            let mut occupied = HashSet::new();
            if body.physically_disjoint()&&body.member_cells(body.pose).iter().all(|(_,_,cells)|
                cells.iter().all(|p|grid.in_bounds(p)&&!blocked.contains(p)&&occupied.insert(*p))) {
                body.cache_occupancy();
                // A rigid body must have exclusive raster occupancy in every
                // orientation. Translation cannot change relative occupancy.
                if body.geometry.occupied_offsets.iter().all(|cells|
                    cells.iter().copied().collect::<HashSet<_>>().len() == cells.len()) {
                    return Ok(body);
                }
            }
        }
        Err("no legal common orientation at member anchors")
    }
    // Local rectangles are axis-aligned, so exact separating-axis tests
    // suffice. Cartesian centre delta: (sqrt(3)*(2q+r)/2, 3r/2).
    // Boundary contact is legal. World dimensions are independent of cell size.
    pub(super) fn physically_disjoint(&self)->bool{
        self.geometry.members.iter().enumerate().all(|(i,a)|self.geometry.members[i+1..].iter().all(|b|
            hulls_disjoint(a.dimensions,b.dimensions,b.local.sub(a.local))))
    }
    /// Exact geometric centroid of member hull centres, independent of the
    /// lattice navigation reference. Return summed world ticks and divisor
    /// rather than rounding a potentially fractional centroid onto a hex.
    #[cfg(test)]
    fn physical_centroid(&self,pose:BodyPose)->(WorldTicks,usize){
        let sum=self.geometry.members.iter().fold(WorldTicks{q:0,r:0},|sum,m|
            sum.add(pose.position.add(m.local.rotated(turns(pose.heading)))));
        (sum,self.geometry.members.len())
    }
    pub(super) fn member_positions(&self,pose:BodyPose)->Vec<(u32,WorldTicks)>{
        // Rotate physical centres around the virtual origin. Rebase each
        // member's hull reference cell onto its undirected occupied axis.
        self.geometry.members.iter().map(|m|(m.id,pose.position.add(m.local.rotated(turns(pose.heading))).sub(centre_offset(m.dimensions,pose.heading)))).collect()
    }
    /// Adapter for existing hex obstacles and extraction cells. Individual
    /// masks must be disjoint in legal poses.
    /// Do not rasterise gaps in a convex envelope as solid map blockers.
    pub(super) fn member_cells(&self,pose:BodyPose)->Vec<(u32,CubeCoord,Vec<CubeCoord>)>{
        self.geometry.members.iter().zip(self.member_positions(pose)).map(|(m,(_,p))|{
            let at=p.cell().expect("member anchors on lattice");
            let cells=m.raster.cells_at(at,pose.heading).collect();
            (m.id,at,cells)
        }).collect()
    }
    pub(super) fn fits(&self,grid:&Grid,pose:BodyPose,blocked:&HashSet<CubeCoord>)->bool{
        let anchor=pose.anchor();
        self.geometry.occupied_offsets[heading_index(pose.heading)].iter().all(|p|{
            let cell=CubeCoord::new(anchor.x+p.x,anchor.y+p.y,anchor.z+p.z);
            grid.in_bounds(&cell)&&!blocked.contains(&cell)
        })
    }
    pub(super) fn fits_any(&self,grid:&Grid,anchor:CubeCoord,blocked:&HashSet<CubeCoord>)->bool{
        HexHeading::ALL.into_iter().any(|h|self.fits(grid,BodyPose::at(anchor,h),blocked))
    }
    /// Rotate the entire body, then move. This first experiment checks the
    /// discrete 60-degree poses only; continuous external sweeps must be
    /// validated before enabling live campaign resolution.
    pub(super) fn transition_fits(&self,grid:&Grid,from:BodyPose,to:BodyPose,blocked:&HashSet<CubeCoord>)->bool{
        if HexHeading::from_step(&from.anchor(),&to.anchor())!=Some(to.heading){return false;}
        rotation_path(from.heading,to.heading).into_iter().all(|heading|
            self.fits(grid,BodyPose{position:from.position,heading},blocked))
            &&self.fits(grid,to,blocked)
    }
    // Same deterministic pose search as the live resolver, with a different
    // geometry adapter. A route refers only to body poses, never member paths.
    pub(super) fn search(&self,grid:&Grid,blocked:&HashSet<CubeCoord>,targets:&[CubeCoord])
        ->(std::collections::HashMap<CubeCoord,usize>,std::collections::HashMap<super::navigation::Pose,super::navigation::Pose>){
        super::navigation::search_poses_with(grid,self.pose.anchor(),heading_index(self.pose.heading),targets,
            |p|self.fits_any(grid,p,blocked),
            |a,h,b,k|self.transition_fits(grid,BodyPose::at(a,HexHeading::ALL[h]),BodyPose::at(b,HexHeading::ALL[k]),blocked))
    }
    pub(super) fn reachable_poses(&self,grid:&Grid,blocked:&HashSet<CubeCoord>,budget:u32)
        ->std::collections::HashMap<super::navigation::Pose,u32>{
        super::navigation::reachable_poses_with(grid,self.pose.anchor(),heading_index(self.pose.heading),budget,
            |a,h,b,k|self.transition_fits(grid,BodyPose::at(a,HexHeading::ALL[h]),BodyPose::at(b,HexHeading::ALL[k]),blocked))
    }
    pub(super) fn route_from_search(&self,target:CubeCoord,arrivals:&std::collections::HashMap<CubeCoord,usize>,
        previous:&std::collections::HashMap<super::navigation::Pose,super::navigation::Pose>)->Option<Vec<BodyPose>>{
        let mut node=(target,*arrivals.get(&target)?);
        let start=(self.pose.anchor(),heading_index(self.pose.heading));
        let mut route=Vec::new();
        while node!=start {
            route.push(BodyPose::at(node.0,HexHeading::ALL[node.1]));
            node=*previous.get(&node)?;
        }
        route.reverse();Some(route)
    }
    pub(super) fn advance(&mut self,grid:&Grid,to:BodyPose,blocked:&HashSet<CubeCoord>)->bool{
        if !self.transition_fits(grid,self.pose,to,blocked){return false;}
        self.pose=to;
        true
    }
    #[cfg(test)]
    pub(super) fn separation_signature(&self,pose:BodyPose)->Vec<i128>{
        let positions:Vec<_>=self.geometry.members.iter().map(|m|(m.id,pose.position.add(m.local.rotated(turns(pose.heading))))).collect();
        positions.iter().enumerate().flat_map(|(i,(_,a))|
            positions[i+1..].iter().map(move |(_,b)|a.squared_distance(*b))).collect()
    }
}


/// Deployment-only layout in relative lattice coordinates. Larger hulls are
/// placed first; IDs break ties. Candidate berths minimise the enclosing
/// anchor radius, then distance to existing hulls. Physical overlap uses
/// the same exact separating-axis predicate as rigid-body navigation.
/// Translate a compact layout as a whole, preserving relative berths.
/// Search orderable anchors nearest the preferred deployment point first.
#[allow(dead_code)]
pub(super) fn fit_deployment_layout(
    grid: &Grid,
    members: &[(u32, HullDimensions)],
    heading: HexHeading,
    preferred: CubeCoord,
    blocked: &HashSet<CubeCoord>,
) -> Option<Vec<(u32, CubeCoord)>> {
    let layout = deployment_layout(members, heading, grid.radius as i32)?;
    let mut anchors: Vec<_> = grid.cells.iter().map(|c| c.coord).collect();
    anchors.sort_by_key(|c| (super::cube_distance(c, &preferred), c.x, c.z));
    for anchor in anchors {
        let translated: Vec<_> = layout.iter().map(|(id, p)| {
            (*id, CubeCoord::new(p.x+anchor.x, p.y+anchor.y, p.z+anchor.z))
        }).collect();
        if translated.iter().all(|(id, at)| {
            let dimensions = members.iter().find(|(member, _)| member == id).unwrap().1;
            grid.orderable(at) && Footprint::from_dimensions(dimensions, CELL_STEP_TICKS)
                .fits(grid, *at, heading, blocked)
        }) {
            return Some(translated);
        }
    }
    None
}

#[allow(dead_code)]
pub(super) fn deployment_layout(
    members: &[(u32, HullDimensions)],
    heading: HexHeading,
    max_radius: i32,
) -> Option<Vec<(u32, CubeCoord)>> {
    if max_radius < 0 { return None; }
    let mut sorted = members.to_vec();
    sorted.sort_by_key(|(id, d)| (std::cmp::Reverse(i64::from(d.length) * i64::from(d.width)), *id));
    let mut ids = HashSet::new();
    if sorted.iter().any(|(id, _)| !ids.insert(*id)) { return None; }
    let mut placed: Vec<(u32, CubeCoord, HullDimensions, WorldTicks)> = Vec::new();
    let mut occupied = HashSet::<CubeCoord>::new();
    let orientation = turns(heading);
    for (id, dimensions) in sorted {
        let raster = Footprint::from_dimensions(dimensions, CELL_STEP_TICKS);
        let mut best = None;
        for radius in 0..=max_radius {
            for q in -radius..=radius {
                for r in -radius..=radius {
                    if q.abs().max(r.abs()).max((q+r).abs()) != radius { continue; }
                    let at = CubeCoord::new(q, -q-r, r);
                    let centre = WorldTicks::from_cell(at)
                        .add(centre_offset(dimensions, heading))
                        .rotated((6-orientation)%6);
                    if !placed.iter().all(|(_, _, d, c)| hulls_disjoint(*d, dimensions, centre.sub(*c))) { continue; }
                    // Require exclusive occupancy and adjacency to the existing union.
                    if raster.cells_at(at, heading).any(|p| occupied.contains(&p)) { continue; }
                    if !occupied.is_empty() && !raster.cells_at(at, heading).any(|p| {
                        occupied.contains(&p) || [(1,-1,0),(1,0,-1),(0,1,-1),(-1,1,0),(-1,0,1),(0,-1,1)]
                            .iter().any(|&(x,y,z)| occupied.contains(&CubeCoord::new(p.x+x,p.y+y,p.z+z)))
                    }) { continue; }
                    let distance: i128 = placed.iter().map(|(_, _, _, c)| {
                        let delta = centre.sub(*c);
                        let q = i128::from(delta.q);
                        let r = i128::from(delta.r);
                        q*q+q*r+r*r
                    }).sum();
                    // Prefer a centroid near the initial hull centre among
                    // equally compact candidates. Use physical centres, not anchors.
                    let origin = placed.first().map(|(_, _, _, c)| *c).unwrap_or(centre);
                    let sum = placed.iter().fold(centre.sub(origin), |sum, (_, _, _, c)| sum.add(c.sub(origin)));
                    let x = i128::from(sum.q);
                    let y = i128::from(sum.r);
                    let imbalance = x*x+x*y+y*y;
                    let key = (distance, imbalance, q, r);
                    if best.as_ref().map_or(true, |(old, _, _)| key < *old) {
                        best = Some((key, at, centre));
                    }
                }
            }
            if best.is_some() { break; }
        }
        let (_, at, centre) = best?;
        occupied.extend(raster.cells_at(at, heading));
        placed.push((id, at, dimensions, centre));
    }
    let mut result: Vec<_> = placed.into_iter().map(|(id, at, _, _)| (id, at)).collect();
    result.sort_by_key(|(id, _)| *id);
    Some(result)
}

fn hulls_disjoint(a: HullDimensions, b: HullDimensions, d: WorldTicks) -> bool {
    let reference = i128::from(TICKS_PER_REFERENCE);
    let x = 2*i128::from(d.q)+i128::from(d.r);
    let y = 3*i128::from(d.r);
    let length = (i128::from(a.length)+i128::from(b.length))*reference;
    let width = (i128::from(a.width)+i128::from(b.width))*reference;
    3*x*x >= length*length || y.abs() >= width
}


#[cfg(test)]
mod deployment_layout_tests {
    use super::*;
    use super::super::AiArchetype;

    #[test]
    fn singleton_and_empty_layouts() {
        let scout = AiArchetype::Scout.hull_dimensions();
        for heading in HexHeading::ALL {
            assert_eq!(deployment_layout(&[], heading, 0), Some(vec![]));
            assert_eq!(deployment_layout(&[(7, scout)], heading, 0),
                Some(vec![(7, CubeCoord::new(0, 0, 0))]));
            assert!(deployment_layout(&[(7, scout), (7, scout)], heading, 20).is_none());
            assert!(deployment_layout(&[(7, scout), (8, scout)], heading, 0).is_none());
        }
    }

    #[test]
    fn deployment_fits_edges_and_external_blockers() {
        let grid = Grid::new(24);
        let members = [(1, AiArchetype::Dreadnaught.hull_dimensions()),
                       (2, AiArchetype::Scout.hull_dimensions())];
        let preferred = CubeCoord::new(24, -24, 0);
        for heading in HexHeading::ALL {
            let empty = HashSet::new();
            let first = fit_deployment_layout(&grid, &members, heading, preferred, &empty)
                .expect("room near edge");
            let blocked: HashSet<_> = first.iter().flat_map(|(id, at)| {
                let d = members.iter().find(|(member, _)| member == id).unwrap().1;
                Footprint::from_dimensions(d, CELL_STEP_TICKS).cells_at(*at, heading).collect::<Vec<_>>()
            }).collect();
            let second = fit_deployment_layout(&grid, &members, heading, preferred, &blocked)
                .expect("room away from blocker");
            assert_ne!(first, second);
            assert_eq!(Some(second.clone()), fit_deployment_layout(&grid, &members, heading, preferred, &blocked));
            for (id, at) in second {
                let d = members.iter().find(|(member, _)| *member == id).unwrap().1;
                assert!(grid.orderable(&at));
                assert!(Footprint::from_dimensions(d, CELL_STEP_TICKS).cells_at(at, heading)
                    .all(|p| grid.in_bounds(&p) && !blocked.contains(&p)));
            }
            let full: HashSet<_> = grid.cells.iter().map(|c| c.coord).collect();
            assert!(fit_deployment_layout(&grid, &members, heading, preferred, &full).is_none());
            assert!(fit_deployment_layout(&Grid::new(0), &members, heading,
                CubeCoord::new(0,0,0), &empty).is_none());
        }
    }

    #[test]
    fn mixed_hulls_are_disjoint_and_order_independent() {
        let scout = AiArchetype::Scout.hull_dimensions();
        let dread = AiArchetype::Dreadnaught.hull_dimensions();
        let members = [(3, scout), (1, dread), (4, dread), (2, scout)];
        let reversed = [members[3], members[2], members[1], members[0]];
        for heading in HexHeading::ALL {
            let layout = deployment_layout(&members, heading, 100).expect("mixed fleet fits");
            assert_eq!(Some(layout.clone()), deployment_layout(&reversed, heading, 100));
            assert_eq!(layout.len(), members.len());
            let orientation = turns(heading);
            let centres: Vec<_> = layout.iter().map(|(id, at)| {
                let dimensions = members.iter().find(|(member, _)| member == id).unwrap().1;
                let centre = WorldTicks::from_cell(*at)
                    .add(centre_offset(dimensions, heading))
                    .rotated((6-orientation)%6);
                (dimensions, centre)
            }).collect();
            let occupied: HashSet<_> = layout.iter().flat_map(|(id, at)| {
                let dimensions = members.iter().find(|(member, _)| member == id).unwrap().1;
                Footprint::from_dimensions(dimensions, CELL_STEP_TICKS)
                    .cells_at(*at, heading).collect::<Vec<_>>()
            }).collect();
            let start = *occupied.iter().next().unwrap();
            let mut visited = HashSet::from([start]);
            let mut pending = vec![start];
            while let Some(p) = pending.pop() {
                for (x,y,z) in [(1,-1,0),(1,0,-1),(0,1,-1),(-1,1,0),(-1,0,1),(0,-1,1)] {
                    let next = CubeCoord::new(p.x+x,p.y+y,p.z+z);
                    if occupied.contains(&next) && visited.insert(next) {
                        pending.push(next);
                    }
                }
            }
            assert_eq!(visited, occupied, "formation footprint must be connected");
            for (i, (a, ca)) in centres.iter().enumerate() {
                for (b, cb) in &centres[i+1..] {
                    assert!(hulls_disjoint(*a, *b, cb.sub(*ca)));
                }
            }
        }
    }
}

#[cfg(test)]
#[test]
fn navigation_traces_are_repeatable_and_safe_large_deployment() {
    let grid = Grid::new(24);
    let members = [
        (1, HullDimensions { length: 4, width: 3 }),
        (2, super::AiArchetype::Dreadnaught.hull_dimensions()),
        (3, super::AiArchetype::Scout.hull_dimensions()),
    ];
    let empty = HashSet::new();
    for heading in HexHeading::ALL {
        let layout = fit_deployment_layout(&grid, &members, heading,
            CubeCoord::new(0, 0, 0), &empty).expect("capital and escorts fit");
        assert_eq!(layout.len(), members.len());
        let orientation = turns(heading);
        let mut centres = Vec::new();
        let mut occupied = HashSet::new();
        for (id, at) in layout {
            let dimensions = members.iter().find(|m| m.0 == id).unwrap().1;
            let hull = Footprint::from_dimensions(dimensions, CELL_STEP_TICKS);
            assert!(grid.orderable(&at));
            assert!(hull.cells_at(at, heading).all(|cell| grid.in_bounds(&cell)));
            let centre = WorldTicks::from_cell(at)
                .add(centre_offset(dimensions, heading))
                .rotated((6-orientation)%6);
            assert!(hull.cells_at(at, heading).all(|cell| occupied.insert(cell)),
                "shared deployment cell at {heading:?}");
            // Physical rectangles must also be disjoint.
            for &(other, other_centre) in &centres {
                assert!(hulls_disjoint(other, dimensions, centre.sub(other_centre)),
                    "physical deployment hulls overlap at {heading:?}");
            }
            centres.push((dimensions, centre));
        }
    }
}

#[cfg(test)]
#[test]
fn singleton_body_preserves_initial_pose_and_checks_transitions() {
    use super::AiArchetype;
    let grid = Grid::new(24);
    let empty = HashSet::new();
    let origin = CubeCoord::new(0,0,0);
    assert!(FormationBody::join(&grid,&[],&empty).is_err());
    for archetype in [AiArchetype::Scout,AiArchetype::Dreadnaught,AiArchetype::Capital] {
        for heading in HexHeading::ALL {
            let dimensions = archetype.hull_dimensions();
            let unit = Unit {
                id:1, team_id:0, archetype, pos:origin, hull_dimensions:dimensions,
                footprint:Footprint::from_dimensions(dimensions,CELL_STEP_TICKS),
                heading, hp:24, inventory_used:0, cargo:vec![], fitted_modules:vec![],
                module_cargo:vec![], stats:super::unit_stats_for(archetype,4), active_scan_cd:0,
            };
            let body = FormationBody::join(&grid,&[&unit],&empty).unwrap();
            assert_eq!(body.pose().heading,heading);
            assert_eq!(body.pose().position,nearest_centroid_cell(&[WorldTicks::from_cell(origin).add(centre_offset(dimensions,heading))]));
            assert!(body.matches_members(&[&unit]));
            let (centre,count)=body.physical_centroid(body.pose());
            assert_eq!(count,1);
            assert_eq!(centre,WorldTicks::from_cell(origin).add(centre_offset(dimensions,heading)));
            // Physical centres need not be lattice points.
            if dimensions.centre_offset_ticks() % CELL_STEP_TICKS as i64 != 0 {
                assert!(centre.cell().is_none());
            }
            let occupied:HashSet<_> = unit.footprint.cells_at(origin,heading).collect();
            assert_eq!(body.member_cells(body.pose())[0].2.iter().copied().collect::<HashSet<_>>(),occupied);
            assert!(FormationBody::join(&grid,&[&unit],&HashSet::from([origin])).is_err());
            let pivot=body.pose().anchor();
            let start=(pivot,heading_index(heading));
            assert_eq!(body.reachable_poses(&grid,&empty,0),std::collections::HashMap::from([(start,0)]));
            let reachable=body.reachable_poses(&grid,&empty,2);
            assert!(reachable.values().all(|&cost|cost<=2));
            assert_eq!(reachable,body.reachable_poses(&grid,&empty,2));
            for (&(target,_),&cost) in &reachable {
                let (arrivals,previous)=body.search(&grid,&empty,&[target]);
                let route=body.route_from_search(target,&arrivals,&previous).unwrap();
                assert!(route.len()<=cost as usize);
            }
            for target in grid.neighbors(&pivot) {
                let next = BodyPose::at(target,HexHeading::from_step(&pivot,&target).unwrap());
                assert!(body.transition_fits(&grid,body.pose(),next,&empty));
                let mut moved = body.clone();
                assert!(moved.advance(&grid,next,&empty));
                assert_eq!(moved.pose(),next);
                let blocker = moved.member_cells(next)[0].2[0];
                assert!(!body.transition_fits(&grid,body.pose(),next,&HashSet::from([blocker])));
                assert!(!body.reachable_poses(&grid,&HashSet::from([blocker]),1).contains_key(&(target,heading_index(next.heading))));
            }
        }
    }
}

#[cfg(test)]
#[test]
fn centroid_pivot_is_translation_invariant_and_deterministic() {
    let step=CELL_STEP_TICKS as i64;
    let points=[WorldTicks{q:0,r:0},WorldTicks{q:step,r:0}];
    assert_eq!(nearest_centroid_cell(&points),WorldTicks{q:0,r:0});
    let delta=WorldTicks{q:-3*step,r:2*step};
    let shifted=points.map(|p|p.add(delta));
    assert_eq!(nearest_centroid_cell(&shifted),nearest_centroid_cell(&points).add(delta));
    assert_eq!(nearest_centroid_cell(&[points[1],points[0]]),nearest_centroid_cell(&points));
}

#[cfg(test)]
#[test]
#[ignore = "informational release-mode benchmark"]
fn benchmark_sparse_exclusion_masks() {
    use std::{hint::black_box,time::Instant};
    use super::AiArchetype;
    let empty=HashSet::new();
    for map_radius in [24,48,96] {
    let mut grid=Grid::new(map_radius);
    grid.enable_manoeuvre_clearance();
    for hulls in [vec![AiArchetype::Scout],vec![AiArchetype::Capital],
        vec![AiArchetype::Capital,AiArchetype::Dreadnaught,AiArchetype::Scout,AiArchetype::Scout]] {
        let dimensions:Vec<_>=hulls.iter().enumerate().map(|(i,h)|(i as u32+1,h.hull_dimensions())).collect();
        let layout=deployment_layout(&dimensions,HexHeading::East,48).unwrap();
        let units:Vec<_>=layout.iter().map(|&(id,pos)|{
            let archetype=hulls[id as usize-1];
            let hull_dimensions=archetype.hull_dimensions();
            Unit{id,team_id:0,archetype,pos,hull_dimensions,
                footprint:Footprint::from_dimensions(hull_dimensions,CELL_STEP_TICKS),
                heading:HexHeading::East,hp:24,inventory_used:0,cargo:vec![],fitted_modules:vec![],
                module_cargo:vec![],stats:super::unit_stats_for(archetype,4),active_scan_cd:0}
        }).collect();
        let body=FormationBody::join(&grid,&units.iter().collect::<Vec<_>>(),&empty).unwrap();
        let offsets=&body.geometry.occupied_offsets;
        let radius=grid.clearance_radius as i32;
        let extents:[[(i32,i32);3];6]=std::array::from_fn(|h|std::array::from_fn(|axis|{
            let values=offsets[h].iter().map(|p|[p.x,p.y,p.z][axis]);
            (values.clone().min().unwrap(),values.max().unwrap())
        }));
        let probes:Vec<_>=(-radius..=radius).flat_map(|q|(-radius..=radius).filter_map(move |r|{
            let p=CubeCoord::new(q,-q-r,r);
            (p.distance_from_origin()<=radius as u32).then_some(p)
        })).flat_map(|p|HexHeading::ALL.map(|h|BodyPose::at(p,h))).collect();
        for density_per_mille in [0,1,5,20] {
            let count=grid.cells.len()*density_per_mille/1000;
            let mut candidates:Vec<_>=grid.cells.iter().map(|c|c.coord)
                .filter(|p|p.distance_from_origin()>8).collect();
            // Deterministic spatial mixing, independent of grid iteration order.
            candidates.sort_by_key(|p|{
                let key=crate::hex::pack_id(p.x,p.z);
                let z=(key^(key>>30)).wrapping_mul(0xbf58476d1ce4e5b9);
                let z=(z^(z>>27)).wrapping_mul(0x94d049bb133111eb);
                (z^(z>>31),key)
            });
            let blocked:HashSet<_>=candidates.into_iter().take(count).collect();
            let start=Instant::now();
            let masks:[HashSet<CubeCoord>;6]=std::array::from_fn(|h|blocked.iter().flat_map(|b|
                offsets[h].iter().map(move |o|CubeCoord::new(b.x-o.x,b.y-o.y,b.z-o.z))).collect());
            let build=start.elapsed();
            let bounds=|p:CubeCoord,h:usize| [p.x,p.y,p.z].into_iter().zip(extents[h])
                .all(|(v,(lo,hi))|v+lo>=-radius&&v+hi<=radius);
            let extent_fits=|pose:BodyPose|{
                let p=pose.anchor();let h=heading_index(pose.heading);
                bounds(p,h)&&offsets[h].iter().all(|o|!blocked.contains(&CubeCoord::new(p.x+o.x,p.y+o.y,p.z+o.z)))
            };
            let fast=|pose:BodyPose|{
                let p=pose.anchor();let h=heading_index(pose.heading);
                bounds(p,h)&&!masks[h].contains(&p)
            };
            for &p in &probes {
                assert_eq!(body.fits(&grid,p,&blocked),fast(p));
                assert_eq!(body.fits(&grid,p,&blocked),extent_fits(p));
            }
            for budget in [2,8,24] {
                let baseline=body.reachable_poses(&grid,&blocked,budget);
                let mut samples=[[0u128;5];5];
                for repeat in 0..5 {
                    for offset in 0..5 {
                        let variant=(repeat+offset)%5;
                        let cache=std::cell::RefCell::new(std::collections::HashMap::new());
                        let start=Instant::now();
                        let result=if variant==0 {
                            body.reachable_poses(&grid,&blocked,budget)
                        } else {
                            super::navigation::reachable_poses_with(&grid,body.pose.anchor(),heading_index(body.pose.heading),budget,
                                |a,h,b,k|{
                                    let from=BodyPose::at(a,HexHeading::ALL[h]);let to=BodyPose::at(b,HexHeading::ALL[k]);
                                    let fits=|pose:BodyPose| match variant {
                                        1=>extent_fits(pose),
                                        2|3=>*cache.borrow_mut().entry((pose.anchor(),heading_index(pose.heading))).or_insert_with(||
                                            if variant==2 {body.fits(&grid,pose,&blocked)} else {extent_fits(pose)}),
                                        _=>fast(pose),
                                    };
                                    // Preserve the production transition check order for every variant.
                                    HexHeading::from_step(&a,&b)==Some(to.heading)
                                        &&rotation_path(from.heading,to.heading).into_iter().all(|heading|fits(BodyPose{position:from.position,heading}))
                                        &&fits(to)
                                })
                        };
                        samples[variant][repeat]=start.elapsed().as_nanos();
                        assert_eq!(baseline,result);
                        black_box(&result);
                    }
                }
                for sample in &mut samples {sample.sort_unstable();}
                println!("EXCLUSION radius={} map_cells={} density_per_mille={} members={} footprint={} blockers={} mask_entries={} budget={} poses={} build_us={} direct_ns={} extent_ns={} lazy_ns={} extent_lazy_ns={} indexed_ns={}",
                    map_radius,grid.cells.len(),density_per_mille,units.len(),offsets[0].len(),blocked.len(),masks.iter().map(HashSet::len).sum::<usize>(),budget,baseline.len(),
                    build.as_micros(),samples[0][2],samples[1][2],samples[2][2],samples[3][2],samples[4][2]);
            }
        }
    }
}
}
