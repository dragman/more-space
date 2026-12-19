//! Physical occupancy is independent of anchor-based range and order semantics.
//! Footprint offsets are expressed in local east-facing coordinates.
use super::{AiArchetype, CubeCoord, Grid, HexHeading, HullDimensions, SimState, TeamId, Unit};
use crate::hex::{CELL_STEP_TICKS, TICKS_PER_REFERENCE};
use std::collections::HashSet;

fn offset(p: CubeCoord, origin: CubeCoord) -> CubeCoord {
    CubeCoord::new(p.x - origin.x, p.y - origin.y, p.z - origin.z)
}

fn add(p: CubeCoord, delta: CubeCoord) -> CubeCoord {
    CubeCoord::new(p.x + delta.x, p.y + delta.y, p.z + delta.z)
}

#[derive(Debug, Clone)]
pub(super) struct Footprint {
    offsets: Vec<CubeCoord>,
}

impl Default for Footprint {
    fn default() -> Self {
        Self { offsets: vec![CubeCoord::new(0, 0, 0)] }
    }
}

impl Footprint {
    // Require the anchor and prohibit duplicate cells in fixed hull geometry.
    pub(super) fn from_offsets(offsets: Vec<CubeCoord>) -> Option<Self> {
        let origin = CubeCoord::new(0, 0, 0);
        if !offsets.contains(&origin) ||
            offsets.iter().copied().collect::<HashSet<_>>().len() != offsets.len() {
            return None;
        }
        Some(Self { offsets })
    }

    pub(super) fn for_campaign_hull(archetype: AiArchetype) -> Self {
        Self::from_dimensions(archetype.hull_dimensions(), CELL_STEP_TICKS)
    }

    /// Rasterise a centred east-facing physical rectangle against pointy hexes.
    /// The cell circumradius is cell_ticks / TICKS_PER_REFERENCE world units.
    /// Positive-area overlap counts; mere edge/corner contact does not.
    pub(super) fn from_dimensions(dimensions: HullDimensions, cell_ticks: u64) -> Self {
        assert!(cell_ticks > 0 && dimensions.length > 0 && dimensions.width > 0);
        let cell = i128::from(cell_ticks);
        let length = i128::from(dimensions.length) * i128::from(TICKS_PER_REFERENCE);
        let width = i128::from(dimensions.width) * i128::from(TICKS_PER_REFERENCE);
        // Conservative candidate bounds, independent of lattice resolution.
        let bound = i32::try_from((length.max(width) + cell - 1) / cell + 2)
            .expect("footprint too large");

        // Compare sqrt(3)*a < b exactly, without floating-point rounding.
        let within = |a: i128, b: i128| a <= 0 || 3*a*a < b*b;
        let mut offsets = Vec::new();
        for q in -bound..=bound {
            for r in -bound..=bound {
                // Hex centre: (sqrt(3)*(2q+r)*cell/2, 3*r*cell/2).
                // Separating axes are the rectangle X/Y and the two
                // remaining hex face normals (60 and 120 degrees).
                let x = (2*i128::from(q) + i128::from(r))*cell;
                let y = 3*i128::from(r)*cell;
                if within(x.abs()-cell, length)
                    && y.abs() < width + 2*cell
                    && within((x+y).abs()-width-2*cell, length)
                    && within((x-y).abs()-width-2*cell, length)
                {
                    offsets.push(CubeCoord::new(q, -q-r, r));
                }
            }
        }
        // Preserve the original anchor/rear/front order at reference scale.
        offsets.sort_by_key(|p| (p.distance_from_origin(), p.x, p.z));
        Self::from_offsets(offsets).expect("valid rasterised footprint")
    }
    pub(super) fn is_extended(&self)->bool {self.offsets.len()>1}
    pub(super) fn cells_at(&self,anchor:CubeCoord,heading:HexHeading)->impl Iterator<Item=CubeCoord>+'_ {
        let turns=(heading_index(heading)+5)%6;
        self.offsets.iter().map(move |&delta|{
            let mut p=delta;
            for _ in 0..turns {p=CubeCoord::new(-p.y,-p.z,-p.x);}
            add(anchor,p)
        })
    }
    pub(super) fn fits(&self,grid:&Grid,anchor:CubeCoord,heading:HexHeading,blocked:&HashSet<CubeCoord>)->bool {
        self.cells_at(anchor,heading).all(|p|grid.in_bounds(&p)&&!blocked.contains(&p))
    }
}

pub(super) fn heading_index(h:HexHeading)->usize {
    HexHeading::ALL.iter().position(|&v|v==h).expect("canonical heading")
}
pub(super) fn rotation_path(from:HexHeading,to:HexHeading)->Vec<HexHeading>{
    let a=heading_index(from) as i32;
    let b=heading_index(to) as i32;
    let clockwise=(b-a).rem_euclid(6);
    let delta=if clockwise<=3 {1} else {-1};
    let count=clockwise.min(6-clockwise);
    (0..=count).map(|i|HexHeading::ALL[(a+i*delta).rem_euclid(6) as usize]).collect()
}

impl Unit {
    pub(super) fn occupied_cells(&self)->impl Iterator<Item=CubeCoord>+'_ {
        self.footprint.cells_at(self.pos,self.heading)
    }
    pub(super) fn occupies(&self,cell:CubeCoord)->bool{self.occupied_cells().any(|p|p==cell)}
}

/// Formation member anchors translate rigidly; each member rotates about its
/// own anchor. State 6 is the original (possibly mixed-heading) pose.
pub(super) const INITIAL_POSE:usize=6;
pub(super) struct FormationFootprint {
    poses: Vec<Vec<CubeCoord>>,
    disjoint: Vec<bool>,
    swept: Vec<Vec<Option<Vec<CubeCoord>>>>,
    extended: bool,
    formation: bool,
}
impl FormationFootprint {
    pub(super) fn new<'a>(origin:CubeCoord,members:impl IntoIterator<Item=&'a Unit>)->Self{
        let members:Vec<_>=members.into_iter().map(|u|(offset(u.pos,origin),&u.footprint,u.heading)).collect();
        let extended=members.iter().any(|(_,f,_)|f.is_extended());
        let poses:Vec<Vec<_>>=(0..=6).map(|i|members.iter().flat_map(|(p,f,h)|
            f.cells_at(*p,if i==INITIAL_POSE{*h}else{HexHeading::ALL[i]})).collect()).collect();
        let disjoint=poses.iter().map(|cells|cells.iter().copied().collect::<HashSet<_>>().len()==cells.len()).collect();
        // Cache the discrete swept cells for each possible rotation. Check a
        // union of consecutive 60° poses per member to prevent crossing.
        let swept=if extended {(0..=6).map(|from|(0..6).map(|to|{
            let paths:Vec<_>=members.iter().map(|(_,_,h)|rotation_path(if from==INITIAL_POSE{*h}else{HexHeading::ALL[from]},HexHeading::ALL[to])).collect();
            let phases=paths.iter().map(Vec::len).max().unwrap_or(1);
            let mut all=HashSet::new();
            for phase in 0..phases {
                let mut phase_cells=HashSet::new();
                for ((p,f,_),path) in members.iter().zip(&paths){
                    let current=path[phase.min(path.len()-1)];
                    let previous=path[phase.saturating_sub(1).min(path.len()-1)];
                    let own:HashSet<_>=f.cells_at(*p,current).chain(f.cells_at(*p,previous)).collect();
                    if own.iter().any(|c|phase_cells.contains(c)){return None;}
                    phase_cells.extend(own);
                }
                all.extend(phase_cells);
            }
            Some(all.into_iter().collect())
        }).collect()).collect()}else{Vec::new()};
        Self{poses,disjoint,swept,extended,formation:members.len()>1}
    }
    pub(super) fn is_extended(&self)->bool{self.extended}
    pub(super) fn cells_at(&self,anchor:CubeCoord,pose:usize)->impl Iterator<Item=CubeCoord>+'_ {
        self.poses[pose].iter().map(move |&p|add(anchor,p))
    }
    pub(super) fn fits_pose(&self,grid:&Grid,anchor:CubeCoord,pose:usize,blocked:&HashSet<CubeCoord>)->bool{
        self.disjoint[pose]&&self.cells_at(anchor,pose).all(|p|grid.in_bounds(&p)&&!blocked.contains(&p))
    }
    pub(super) fn fits(&self,grid:&Grid,anchor:CubeCoord,blocked:&HashSet<CubeCoord>)->bool{
        self.fits_pose(grid,anchor,INITIAL_POSE,blocked)
    }
    pub(super) fn fits_any(&self,grid:&Grid,anchor:CubeCoord,blocked:&HashSet<CubeCoord>)->bool{
        (0..6).any(|h|self.fits_pose(grid,anchor,h,blocked))
            || (self.can_retain_heading()&&self.fits_pose(grid,anchor,INITIAL_POSE,blocked))
    }
    pub(super) fn can_retain_heading(&self)->bool {self.formation&&self.extended}
    pub(super) fn step_pose(from:CubeCoord,to:CubeCoord)->usize {
        heading_index(HexHeading::from_step(&from,&to).expect("adjacent formation step"))
    }
    pub(super) fn transition_fits(&self,grid:&Grid,from:CubeCoord,pose:usize,to:CubeCoord,next:usize,blocked:&HashSet<CubeCoord>)->bool{
        self.transition_order(grid,from,pose,to,next,blocked).is_some()
    }
    // Keep the existing heading/anchor search. Prefer the normal turn-before
    // step; only formations may instead translate at the original headings
    // and turn locally at the destination. Both poses must fit actual hulls.
    pub(super) fn transition_order(&self,grid:&Grid,from:CubeCoord,pose:usize,to:CubeCoord,next:usize,blocked:&HashSet<CubeCoord>)->Option<bool>{
        if self.transition_fits_order(grid,from,pose,to,next,blocked,false){Some(false)}
        else if self.formation&&self.transition_fits_order(grid,from,pose,to,next,blocked,true){Some(true)}
        else{None}
    }
    pub(super) fn transition_fits_order(&self,grid:&Grid,from:CubeCoord,pose:usize,to:CubeCoord,next:usize,blocked:&HashSet<CubeCoord>,after:bool)->bool{
        // A tightly spaced formation may translate without turning. No
        // member changes its pose, and both complete physical masks must fit.
        if next!=Self::step_pose(from,to){
            return !after&&self.can_retain_heading()&&next==pose
                &&self.fits_pose(grid,from,pose,blocked)&&self.fits_pose(grid,to,pose,blocked);
        }
        if !self.fits_pose(grid,to,next,blocked){return false;}
        if !self.extended{return !after;}
        if after&&(!self.formation||!self.fits_pose(grid,from,pose,blocked)||!self.fits_pose(grid,to,pose,blocked)){return false;}
        let pivot=if after{to}else{from};
        self.swept[pose][next].as_ref().is_some_and(|cells|cells.iter().all(|&d|{
            let p=add(pivot,d);
            grid.in_bounds(&p)&&!blocked.contains(&p)
        }))
    }
    pub(super) fn transition_visible(&self,from:CubeCoord,pose:usize,to:CubeCoord,next:usize,after:bool,visible:impl Fn(CubeCoord)->bool)->bool{
        if next!=Self::step_pose(from,to){
            return self.cells_at(from,pose).all(&visible)&&self.cells_at(to,pose).all(&visible);
        }
        let pivot=if after{to}else{from};
        self.cells_at(to,next).all(&visible)&&(!after||self.cells_at(to,pose).all(&visible))
            &&(!self.extended||self.swept[pose][next].as_ref()
            .is_some_and(|cells|cells.iter().all(|&d|visible(add(pivot,d)))))
    }
}

/// Obstacle knowledge differs deliberately between execution, route preview,
/// and legacy rival policy. Visible contacts reveal their known oriented footprint.
#[derive(Clone, Copy)]
pub(super) enum BlockerKnowledge {
    Actual,
    Preview(TeamId),
    FleetAi(TeamId),
}

impl SimState {
    pub(super) fn movement_blockers(&self, excluded: &[u32], knowledge: BlockerKnowledge) -> HashSet<CubeCoord> {
        let visible = |team, pos| self.is_directly_visible(team, pos);
        let mut blocked: HashSet<_> = self.units.iter()
            .filter(|u| u.hp > 0 && !excluded.contains(&u.id))
            .filter(|u| match knowledge {
                BlockerKnowledge::Actual => true,
                BlockerKnowledge::Preview(team) => u.team_id == team || visible(team, u.pos),
                BlockerKnowledge::FleetAi(team) => u.team_id != team && visible(team, u.pos),
            })
            .flat_map(Unit::occupied_cells)
            .collect();

        // Campaign salvage physically blocks movement. Preserve the legacy
        // rival policy's avoidance of visible loot even in point-map fixtures.
        if self.environment.is_some() || matches!(knowledge, BlockerKnowledge::FleetAi(_)) {
            blocked.extend(self.loot.iter().filter(|l| !l.claimed).filter(|l| match knowledge {
                BlockerKnowledge::Actual => true,
                BlockerKnowledge::Preview(team) | BlockerKnowledge::FleetAi(team) => visible(team, l.pos),
            }).map(|l| l.pos));
        }
        blocked
    }
}
