//! Shared formation geometry for canonical campaign navigation.
//! The pose and member offsets use fixed world ticks in a 60-degree basis.
//! Only the external map adapter projects them onto the navigation lattice.
use super::{CubeCoord, Grid, HexHeading, HullDimensions, Unit, Footprint};
use super::occupancy::{heading_index, axis_heading, rotation_path};
use crate::hex::{CELL_STEP_TICKS,TICKS_PER_REFERENCE};
use std::collections::HashSet;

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
    pivot_id:u32,
    members:Vec<MemberGeometry>,
    pivot_dimensions:HullDimensions,
    pose:BodyPose,
}

impl FormationBody {
    pub(super) fn pose(&self)->BodyPose{self.pose}
    pub(super) fn pivot_id(&self)->u32{self.pivot_id}
    pub(super) fn join(grid:&Grid,members:&[&Unit],blocked:&HashSet<CubeCoord>)->Result<Self,&'static str>{
        if members.len()<2{return Err("body requires multiple members");}
        let mut sorted=members.to_vec();
        sorted.sort_by_key(|u|u.id);
        if sorted.windows(2).any(|p|p[0].id==p[1].id){return Err("duplicate member");}
        if sorted.iter().any(|u|u.hp<=0||u.team_id!=sorted[0].team_id){return Err("invalid member");}
        // Closest actual member to the exact centroid; tie by stable ID.
        // Keep the pivot for the body's lifetime, including across rotations.
        let pivot_id=super::formation::navigation_pivot(&sorted.iter().map(|u|(u.id,u.pos)).collect::<Vec<_>>());
        let pivot=sorted.iter().find(|u|u.id==pivot_id).expect("nonempty formation");
        let base=heading_index(pivot.heading);
        let origin=WorldTicks::from_cell(pivot.pos);
        // Nearest orientation first. No per-member hex rotation or internal
        // cell intersection is used to decide if the resolved geometry fits.
        for delta in [0usize,1,5,2,4,3] {
            let heading=HexHeading::ALL[(base+delta)%6];
            let orientation=turns(heading);
            let pivot_dimensions=pivot.archetype.hull_dimensions();
            let pivot_centre=origin.add(centre_offset(pivot_dimensions,heading));
            let geometry=sorted.iter().map(|u|MemberGeometry{
                id:u.id,local:WorldTicks::from_cell(u.pos).add(centre_offset(u.archetype.hull_dimensions(),heading)).sub(pivot_centre).rotated((6-orientation)%6),
                dimensions:u.archetype.hull_dimensions(),
                raster:Footprint::from_dimensions(u.archetype.hull_dimensions(),CELL_STEP_TICKS),
            }).collect();
            let body=Self{pivot_id:pivot.id,members:geometry,pivot_dimensions,pose:BodyPose{position:origin,heading}};
            if body.physically_disjoint()&&body.fits(grid,body.pose,blocked){return Ok(body);}
        }
        Err("no legal common orientation at member anchors")
    }
    // Local rectangles are axis-aligned, so exact separating-axis tests
    // suffice. Cartesian centre delta: (sqrt(3)*(2q+r)/2, 3r/2).
    // Boundary contact is legal. World dimensions are independent of cell size.
    pub(super) fn physically_disjoint(&self)->bool{
        let reference=i128::from(TICKS_PER_REFERENCE);
        self.members.iter().enumerate().all(|(i,a)|self.members[i+1..].iter().all(|b|{
            let d=b.local.sub(a.local);
            let x=2*i128::from(d.q)+i128::from(d.r);
            let y=3*i128::from(d.r);
            let length=(i128::from(a.dimensions.length)+i128::from(b.dimensions.length))*reference;
            let width=(i128::from(a.dimensions.width)+i128::from(b.dimensions.width))*reference;
            3*x*x>=length*length||y.abs()>=width
        }))
    }
    pub(super) fn member_positions(&self,pose:BodyPose)->Vec<(u32,WorldTicks)>{
        // Rotate physical centres around the pivot hull's centre. Rebase
        // each anchor onto its undirected occupied axis after rotation.
        let pivot_centre=pose.position.add(centre_offset(self.pivot_dimensions,pose.heading));
        self.members.iter().map(|m|(m.id,pivot_centre.add(m.local.rotated(turns(pose.heading))).sub(centre_offset(m.dimensions,pose.heading)))).collect()
    }
    /// Adapter for existing hex obstacles and extraction cells. Individual
    /// masks may overlap; they are not used to detect member collisions.
    /// Do not rasterise gaps in a convex envelope as solid map blockers.
    pub(super) fn member_cells(&self,pose:BodyPose)->Vec<(u32,CubeCoord,Vec<CubeCoord>)>{
        self.members.iter().zip(self.member_positions(pose)).map(|(m,(_,p))|{
            let at=p.cell().expect("member anchors on lattice");
            let cells=m.raster.cells_at(at,pose.heading).collect();
            (m.id,at,cells)
        }).collect()
    }
    pub(super) fn fits(&self,grid:&Grid,pose:BodyPose,blocked:&HashSet<CubeCoord>)->bool{
        self.member_cells(pose).iter().all(|(_,_,cells)|cells.iter().all(|p|grid.in_bounds(p)&&!blocked.contains(p)))
    }
    pub(super) fn fits_any(&self,grid:&Grid,anchor:CubeCoord,blocked:&HashSet<CubeCoord>)->bool{
        HexHeading::ALL.into_iter().any(|h|self.fits(grid,BodyPose::at(anchor,h),blocked))
    }
    /// Rotate the entire body, then move. This first experiment checks the
    /// discrete 60-degree poses only; continuous external sweeps must be
    /// validated before enabling live campaign resolution.
    pub(super) fn transition_fits(&self,grid:&Grid,from:BodyPose,to:BodyPose,blocked:&HashSet<CubeCoord>)->bool{
        if HexHeading::from_step(&from.anchor(),&to.anchor())!=Some(to.heading){return false;}
        // The encounter boundary is not a physical obstacle. A rigid body
        // may overhang it transiently while turning, but each translated
        // arrival must fit completely inside the encounter. External contacts
        // and salvage still block every discrete rotation pose.
        rotation_path(from.heading,to.heading).into_iter().all(|heading|
            self.member_cells(BodyPose{position:from.position,heading}).iter()
                .all(|(_,_,cells)|cells.iter().all(|p|!blocked.contains(p))))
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
        let pivot=pose.position.add(centre_offset(self.pivot_dimensions,pose.heading));
        let positions:Vec<_>=self.members.iter().map(|m|(m.id,pivot.add(m.local.rotated(turns(pose.heading))))).collect();
        positions.iter().enumerate().flat_map(|(i,(_,a))|
            positions[i+1..].iter().map(move |(_,b)|a.squared_distance(*b))).collect()
    }
}
