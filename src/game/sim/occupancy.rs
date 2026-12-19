//! Physical occupancy is independent of anchor-based range and order semantics.
//! Footprint offsets are expressed in local east-facing coordinates.
use super::{AiArchetype, CubeCoord, Grid, HexHeading, HullDimensions, SimState, TeamId, Unit};
use crate::hex::{CELL_STEP_TICKS, TICKS_PER_REFERENCE};
use std::collections::HashSet;

pub(super) fn offset(p: CubeCoord, origin: CubeCoord) -> CubeCoord {
    CubeCoord::new(p.x - origin.x, p.y - origin.y, p.z - origin.z)
}

pub(super) fn rotate_offset(mut p: CubeCoord, turns: usize) -> CubeCoord {
    for _ in 0..turns%6 { p=CubeCoord::new(-p.y,-p.z,-p.x); }
    p
}

pub(super) fn add(p: CubeCoord, delta: CubeCoord) -> CubeCoord {
    CubeCoord::new(p.x + delta.x, p.y + delta.y, p.z + delta.z)
}


// Exact coordinates in Q(sqrt(3)). All vertices are expressed in four
// times physical ticks, avoiding fractions at every 60-degree orientation.
// Keep the geometry independent of the renderer and of the hex resolution.
mod convex {
    use super::{CubeCoord, HexHeading, HullDimensions, TICKS_PER_REFERENCE, CELL_STEP_TICKS, Unit, heading_index, offset};
    use std::cmp::Ordering;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct Exact(i128, i128);

    impl Exact {
        fn sub(self, rhs: Self) -> Self { Self(self.0-rhs.0, self.1-rhs.1) }
        fn add(self, rhs: Self) -> Self { Self(self.0+rhs.0, self.1+rhs.1) }
        fn mul(self, rhs: Self) -> Self {
            Self(self.0*rhs.0+3*self.1*rhs.1, self.0*rhs.1+self.1*rhs.0)
        }
        fn scale(self, n: i128) -> Self { Self(self.0*n,self.1*n) }
        fn half(self) -> Self {
            debug_assert!(self.0%2==0 && self.1%2==0);
            Self(self.0/2,self.1/2)
        }
        fn sign(self) -> Ordering {
            match (self.0.signum(), self.1.signum()) {
                (0, _) => self.1.cmp(&0),
                (_, 0) => self.0.cmp(&0),
                (a, b) if a == b => a.cmp(&0),
                (a, _) => {
                    let magnitude=(self.0*self.0).cmp(&(3*self.1*self.1));
                    if a>0 { magnitude } else { magnitude.reverse() }
                }
            }
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct Point { x: Exact, y: Exact }

    impl Point {
        fn plus(self, rhs: Self) -> Self {
            Self { x:self.x.add(rhs.x), y:self.y.add(rhs.y) }
        }
        fn scale(self,n:i128)->Self { Self{x:self.x.scale(n),y:self.y.scale(n)} }
        fn clockwise(self)->Self {
            let root=Exact(0,1);
            Self{x:self.x.add(self.y.mul(root)).half(),
                y:self.y.sub(self.x.mul(root)).half()}
        }
    }

    fn centre(p: CubeCoord, cell: i128) -> Point {
        Point { x: Exact(0,2*(2*i128::from(p.x)+i128::from(p.z))*cell),
                y: Exact(6*i128::from(p.z)*cell,0) }
    }

    fn cross(a: Point, b: Point, c: Point) -> Ordering {
        b.x.sub(a.x).mul(c.y.sub(a.y))
            .sub(b.y.sub(a.y).mul(c.x.sub(a.x))).sign()
    }

    fn rectangle(p: CubeCoord, d: HullDimensions, heading: HexHeading, cell: i128) -> [Point;4] {
        let (cos,sin)=match (heading_index(heading)+5)%6 {
            0 => (Exact(2,0),Exact(0,0)),
            1 => (Exact(1,0),Exact(0,-1)),
            2 => (Exact(-1,0),Exact(0,-1)),
            3 => (Exact(-2,0),Exact(0,0)),
            4 => (Exact(-1,0),Exact(0,1)),
            _ => (Exact(1,0),Exact(0,1)),
        };
        let length=i128::from(d.length)*i128::from(TICKS_PER_REFERENCE);
        let width=i128::from(d.width)*i128::from(TICKS_PER_REFERENCE);
        let origin=centre(p,cell);
        [(-length,-width),(length,-width),(length,width),(-length,width)].map(|(x,y)|{
            origin.plus(Point { x:cos.scale(x).sub(sin.scale(y)), y:sin.scale(x).add(cos.scale(y)) })
        })
    }

    fn hexagon(p: CubeCoord, cell: i128) -> [Point;6] {
        let origin=centre(p,cell);
        [(0,-4),(2,-2),(2,2),(0,4),(-2,2),(-2,-2)].map(|(x,y)|{
            origin.plus(Point { x:Exact(0,x*cell), y:Exact(y*cell,0) })
        })
    }

    fn hull(mut points: Vec<Point>) -> Vec<Point> {
        points.sort_by(|a,b|a.x.sub(b.x).sign().then_with(||a.y.sub(b.y).sign()));
        points.dedup();
        fn half(points: impl Iterator<Item=Point>) -> Vec<Point> {
            let mut result=Vec::new();
            for p in points {
                while result.len()>=2 && cross(result[result.len()-2],result[result.len()-1],p)!=Ordering::Greater {
                    result.pop();
                }
                result.push(p);
            }
            result
        }
        let mut lower=half(points.iter().copied());
        let mut upper=half(points.iter().rev().copied());
        lower.pop();
        upper.pop();
        lower.extend(upper);
        lower
    }

    // Both polygons are convex and consistently wound. An edge that has no
    // strictly interior vertex of the other polygon separates their interiors.
    fn separated(a: &[Point], b: &[Point]) -> bool {
        a.iter().zip(a.iter().cycle().skip(1)).any(|(&p,&q)|
            b.iter().all(|&r|cross(p,q,r)!=Ordering::Greater))
    }

    /// Rasterise the convex hull of physical rectangles, not the convex hull
    /// of their already rasterised cells. This avoids compounding cell-size
    /// approximation when several ships form a single navigation body.
    /// Contact at just an edge or vertex does not occupy a cell.
    pub(super) fn envelope(members: &[(CubeCoord,HullDimensions,HexHeading)], cell_ticks:u64) -> Vec<CubeCoord> {
        assert!(cell_ticks>0 && !members.is_empty());
        let cell=i128::from(cell_ticks);
        let mut vertices=Vec::new();
        let mut min_q=i32::MAX;
        let mut max_q=i32::MIN;
        let mut min_r=i32::MAX;
        let mut max_r=i32::MIN;
        for &(p,d,h) in members {
            assert!(d.length>0 && d.width>0);
            let extent=i128::from(d.length.max(d.width))*i128::from(TICKS_PER_REFERENCE);
            let bound=i32::try_from((extent+cell-1)/cell+2).expect("footprint too large");
            min_q=min_q.min(p.x-bound);
            max_q=max_q.max(p.x+bound);
            min_r=min_r.min(p.z-bound);
            max_r=max_r.max(p.z+bound);
            vertices.extend(rectangle(p,d,h,cell));
        }
        let polygon=hull(vertices);
        let mut cells=Vec::new();
        for q in min_q..=max_q {
            for r in min_r..=max_r {
                let p=CubeCoord::new(q,-q-r,r);
                let hex=hexagon(p,cell);
                if !separated(&polygon,&hex) && !separated(&hex,&polygon) {
                    cells.push(p);
                }
            }
        }
        cells
    }
    // Compute one physical envelope and one conservative 60° turning mask.
    // For every corner p, its circular arc to q lies inside the triangle
    // (p, q, 2*(p+q)/3). Tripling coordinates keeps this exact. Taking the
    // convex hull of all those triangles bounds the entire rotating body.
    // Rotation of the resulting cells gives the other five masks for free.
    pub(super) fn formation_masks(origin:CubeCoord,members:&[&Unit],include_sweep:bool)->(Vec<CubeCoord>,Vec<CubeCoord>){
        let cell=i128::from(CELL_STEP_TICKS);
        let mut vertices=Vec::new();
        let mut radius=0u32;
        let mut qmin=i32::MAX;
        let mut qmax=i32::MIN;
        let mut rmin=i32::MAX;
        let mut rmax=i32::MIN;
        for &u in members {
            let p=offset(u.pos,origin);
            for c in u.footprint.cells_at(p,u.heading) {
                radius=radius.max(c.distance_from_origin());
                qmin=qmin.min(c.x);qmax=qmax.max(c.x);
                rmin=rmin.min(c.z);rmax=rmax.max(c.z);
                if u.footprint.dimensions.is_none(){vertices.extend(hexagon(c,cell));}
            }
            if let Some(d)=u.footprint.dimensions {
                vertices.extend(rectangle(p,d,u.heading,cell));
            }
        }
        let polygon=hull(vertices);
        let mut occupied=Vec::new();
        // Physical corners lie inside their occupied hexes. A one-cell
        // margin around the axial bounds covers any intermediate gap.
        for q in qmin-1..=qmax+1 {
            for r in rmin-1..=rmax+1 {
                let p=CubeCoord::new(q,-q-r,r);
                let hex=hexagon(p,cell);
                if !separated(&polygon,&hex) && !separated(&hex,&polygon) {occupied.push(p);}
            }
        }
        let mut turning=Vec::new();
        if include_sweep {
            let mut turn_points=Vec::new();
            for &p in &polygon {
                let q=p.clockwise();
                turn_points.extend([p.scale(3),q.scale(3),p.plus(q).scale(2)]);
            }
            let sweep=hull(turn_points);
            // Axial components of tangent vertices cannot exceed four thirds
            // of the endpoint bound. Allow space for the hex corners.
            let bound=i32::try_from((4*(radius+1)+2)/3+2).expect("formation too large");
            for q in -bound..=bound {
                for r in -bound..=bound {
                    let p=CubeCoord::new(q,-q-r,r);
                    let scaled=hexagon(p,cell).map(|p|p.scale(3));
                    if !separated(&sweep,&scaled) && !separated(&scaled,&sweep) {turning.push(p);}
                }
            }
        }
        (occupied,turning)
    }

}

#[derive(Debug, Clone)]
pub(super) struct Footprint {
    offsets: Vec<CubeCoord>,
    dimensions: Option<HullDimensions>,
}

impl Default for Footprint {
    fn default() -> Self {
        Self { offsets: vec![CubeCoord::new(0, 0, 0)], dimensions: None }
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
        Some(Self { offsets, dimensions: None })
    }

    pub(super) fn for_campaign_hull(archetype: AiArchetype) -> Self {
        Self::from_dimensions(archetype.hull_dimensions(), CELL_STEP_TICKS)
    }

    /// Rasterise a centred east-facing physical rectangle against pointy hexes.
    /// The cell circumradius is cell_ticks / TICKS_PER_REFERENCE world units.
    /// Positive-area overlap counts; mere edge/corner contact does not.
    pub(super) fn from_dimensions(dimensions: HullDimensions, cell_ticks: u64) -> Self {
        let mut offsets=convex::envelope(&[(CubeCoord::new(0,0,0),dimensions,HexHeading::East)],cell_ticks);
        // Preserve the original anchor/rear/front order at reference scale.
        offsets.sort_by_key(|p| (p.distance_from_origin(), p.x, p.z));
        let mut footprint=Self::from_offsets(offsets).expect("valid rasterised footprint");
        footprint.dimensions=Some(dimensions);
        footprint
    }
    pub(super) fn is_extended(&self)->bool {self.offsets.len()>1}
    pub(super) fn cells_at(&self,anchor:CubeCoord,heading:HexHeading)->impl Iterator<Item=CubeCoord>+'_ {
        let turns=(heading_index(heading)+5)%6;
        self.offsets.iter().map(move |&delta|{
            add(anchor,rotate_offset(delta,turns))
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

/// The live member nearest the exact centroid is the stable lattice pivot.
/// Members align to the pivot heading before the first rigid-body turn.
/// State 6 retains the original, potentially mixed-heading pose. A singleton retains the existing individual manoeuvre rules.
pub(super) const INITIAL_POSE:usize=6;
pub(super) struct FormationFootprint {
    poses: Vec<Vec<CubeCoord>>,
    disjoint: Vec<bool>,
    swept: Vec<Vec<Option<Vec<CubeCoord>>>>,
    member_poses: Vec<Vec<(u32,CubeCoord,HexHeading)>>,
    base:usize,
    rigid:bool,
    mixed:bool,
    extended: bool,
}
impl FormationFootprint {
    pub(super) fn anchor<'a>(members:impl IntoIterator<Item=&'a Unit>)->CubeCoord {
        let members:Vec<_>=members.into_iter().collect();
        let pivot=super::formation::pivot_id(members.iter().map(|u|(u.id,u.pos)));
        members.iter().find(|u|u.id==pivot).expect("nonempty formation").pos
    }
    pub(super) fn initial_cells(members:&[&Unit])->Vec<CubeCoord>{
        if members.len()<2{return members.iter().flat_map(|u|u.occupied_cells()).collect();}
        let origin=Self::anchor(members.iter().copied());
        convex::formation_masks(origin,members,false).0.into_iter().map(|p|add(origin,p)).collect()
    }
    pub(super) fn new<'a>(origin:CubeCoord,members:impl IntoIterator<Item=&'a Unit>)->Self{
        let mut members:Vec<_>=members.into_iter().collect();
        members.sort_by_key(|u|u.id);
        let base=heading_index(members.iter().find(|u|u.pos==origin).expect("formation pivot").heading);
        let rigid=members.len()>1;
        let mixed=rigid&&members.iter().any(|u|heading_index(u.heading)!=base);
        let turns=|pose:usize|if pose==INITIAL_POSE{0}else{(pose+6-base)%6};
        let member_poses:Vec<Vec<_>>=(0..=6).map(|pose|members.iter().map(|u|{
            let n=turns(pose);
            (u.id,rotate_offset(offset(u.pos,origin),n),
                if pose==INITIAL_POSE {u.heading} else {HexHeading::ALL[pose]})
        }).collect()).collect();
        let physical:Vec<_>=members.iter().flat_map(|u|u.occupied_cells()).collect();
        let initial_disjoint=physical.iter().copied().collect::<HashSet<_>>().len()==physical.len();
        let extended=rigid||members[0].footprint.is_extended();
        // Align in place, before rotating around the shared pivot. A member's
        // local swept cells must not intersect another member's local sweep.
        let mut alignment=HashSet::new();
        let mut alignment_clear=initial_disjoint;
        if mixed {
            for &u in &members {
                let path=rotation_path(u.heading,HexHeading::ALL[base]);
                let mut local:HashSet<_>=path.iter().flat_map(|&h|u.footprint.cells_at(offset(u.pos,origin),h)).collect();
                if u.footprint.is_extended()&&path.len()>1 {
                    let (_,mask)=convex::formation_masks(u.pos,&[u],true);
                    for pair in path.windows(2) {
                        let a=heading_index(pair[0]);let b=heading_index(pair[1]);
                        let start=if (a+1)%6==b{a}else{b};
                        let n=(start+6-heading_index(u.heading))%6;
                        local.extend(mask.iter().map(|&p|add(offset(u.pos,origin),rotate_offset(p,n))));
                    }
                }
                for p in local {if !alignment.insert(p){alignment_clear=false;}}
            }
        }
        let aligned:Vec<Unit>=members.iter().map(|&u|{
            let mut unit=u.clone();unit.heading=HexHeading::ALL[base];unit
        }).collect();
        let aligned_refs:Vec<_>=aligned.iter().collect();
        let aligned_physical:Vec<_>=aligned.iter().flat_map(|u|u.occupied_cells()).collect();
        let aligned_disjoint=aligned_physical.iter().copied().collect::<HashSet<_>>().len()==aligned_physical.len();
        let (body,turn_mask)=if rigid {
            convex::formation_masks(origin,&aligned_refs,true)
        } else {
            (physical.iter().map(|&p|offset(p,origin)).collect(),Vec::new())
        };
        let initial=if mixed{convex::formation_masks(origin,&members,false).0}else{body.clone()};
        let poses:Vec<Vec<_>>=(0..=6).map(|pose|if pose==INITIAL_POSE{initial.clone()}else{
            body.iter().map(|&p|rotate_offset(p,turns(pose))).collect()
        }).collect();
        let swept=if extended {(0..=6).map(|from|(0..6).map(|to|{
            if from==INITIAL_POSE&&!alignment_clear{return None;}
            let path=rotation_path(HexHeading::ALL[if from==INITIAL_POSE{base}else{from}],HexHeading::ALL[to]);
            let mut all=HashSet::new();
            all.extend(poses[from].iter().copied());
            if from==INITIAL_POSE&&mixed {
                all.extend(alignment.iter().copied());
                all.extend(body.iter().copied());
            }
            if rigid {
                for pair in path.windows(2) {
                    let a=heading_index(pair[0]);
                    let b=heading_index(pair[1]);
                    let clockwise_start=if (a+1)%6==b{a}else{b};
                    all.extend(turn_mask.iter().map(|&p|rotate_offset(p,turns(clockwise_start))));
                }
            } else {
                for h in path {
                    all.extend(poses[heading_index(h)].iter().copied());
                }
            }
            let mut cells:Vec<_>=all.into_iter().collect();
            cells.sort_by_key(|p|(p.x,p.z));
            Some(cells)
        }).collect()).collect()}else{Vec::new()};
        let mut disjoint=vec![aligned_disjoint;7];
        disjoint[INITIAL_POSE]=initial_disjoint;
        Self{poses,disjoint,swept,member_poses,base,rigid,mixed,extended}
    }
    pub(super) fn initial_alignment_heading(&self,pose:usize)->Option<HexHeading>{
        (pose==INITIAL_POSE&&self.mixed).then(||HexHeading::ALL[self.base])
    }
    pub(super) fn member_pose(&self,id:u32,anchor:CubeCoord,pose:usize)->(CubeCoord,HexHeading){
        let &(_,p,h)=self.member_poses[pose].iter().find(|(u,_,_)|*u==id).expect("formation member");
        (add(anchor,p),h)
    }
    pub(super) fn member_cells<'a>(&'a self,anchor:CubeCoord,pose:usize)->impl Iterator<Item=CubeCoord>+'a {
        self.member_poses[pose].iter().map(move |&(_,p,_)|add(anchor,p))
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
    }
    // A formation can translate sideways instead of turning into a blocked
    // heading. Individual ships retain their existing heading-on-step rules.
    pub(super) fn step_options(&self,from:CubeCoord,pose:usize,to:CubeCoord)->Vec<usize>{
        let desired=Self::step_pose(from,to);
        let current=if pose==INITIAL_POSE{self.base}else{pose};
        if self.rigid&&current!=desired{vec![desired,current]}else{vec![desired]}
    }
    pub(super) fn step_pose(from:CubeCoord,to:CubeCoord)->usize {
        heading_index(HexHeading::from_step(&from,&to).expect("adjacent formation step"))
    }
    pub(super) fn transition_fits(&self,grid:&Grid,from:CubeCoord,pose:usize,to:CubeCoord,next:usize,blocked:&HashSet<CubeCoord>)->bool{
        if !self.fits_pose(grid,to,next,blocked){return false;}
        if !self.extended{return true;}
        self.swept[pose][next].as_ref().is_some_and(|cells|cells.iter().all(|&d|{
            let p=add(from,d);
            grid.in_bounds(&p)&&!blocked.contains(&p)
        }))
    }
    pub(super) fn transition_visible(&self,from:CubeCoord,pose:usize,to:CubeCoord,next:usize,visible:impl Fn(CubeCoord)->bool)->bool{
        self.cells_at(to,next).all(&visible)&&(!self.extended||self.swept[pose][next].as_ref()
            .is_some_and(|cells|cells.iter().all(|&d|visible(add(from,d)))))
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

        // Known members of other formations reserve their convex navigation
        // envelope. Never build the preview from an unseen enemy's position.
        let known=|u:&Unit|u.hp>0&&!excluded.contains(&u.id)&&match knowledge {
            BlockerKnowledge::Actual=>true,
            BlockerKnowledge::Preview(team)=>u.team_id==team||visible(team,u.pos),
            BlockerKnowledge::FleetAi(team)=>u.team_id!=team&&visible(team,u.pos),
        };
        let mut groups=self.extraction_groups.clone();
        for team in self.rival_fleets.keys(){
            let ids:Vec<_>=self.units.iter().filter(|u|u.team_id==*team&&u.hp>0).map(|u|u.id).collect();
            if !groups.iter().any(|g|g.iter().any(|id|ids.contains(id))){groups.push(ids);}
        }
        for group in groups {
            let members:Vec<_>=self.units.iter().filter(|u|group.contains(&u.id)&&known(u)).collect();
            if members.len()>1 {
                blocked.extend(FormationFootprint::initial_cells(&members));
            }
        }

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

#[cfg(test)]
mod convex_tests {
    use super::*;

    fn c(q:i32,r:i32)->CubeCoord { CubeCoord::new(q,-q-r,r) }

    #[test]
    fn convex_raster_matches_previous_rectangle_sat() {
        // Independent reference: the original east-facing rectangle SAT.
        for archetype in [AiArchetype::Scout,AiArchetype::Dreadnaught] {
            let dimensions=archetype.hull_dimensions();
            for cell_ticks in [15,30,60,120] {
                let cell=i128::from(cell_ticks);
                let l=i128::from(dimensions.length)*i128::from(TICKS_PER_REFERENCE);
                let w=i128::from(dimensions.width)*i128::from(TICKS_PER_REFERENCE);
                let within=|a:i128,b:i128|a<=0||3*a*a<b*b;
                let mut expected=HashSet::new();
                for q in -12..=12 {
                    for r in -12..=12 {
                        let x=(2*i128::from(q)+i128::from(r))*cell;
                        let y=3*i128::from(r)*cell;
                        if within(x.abs()-cell,l) && y.abs()<w+2*cell
                            && within((x+y).abs()-w-2*cell,l)
                            && within((x-y).abs()-w-2*cell,l) {
                            expected.insert(c(q,r));
                        }
                    }
                }
                let actual:HashSet<_>=convex::envelope(&[(c(0,0),dimensions,HexHeading::East)],cell_ticks).into_iter().collect();
                assert_eq!(actual,expected);
            }
        }
    }

    #[test]
    fn convex_envelope_fills_gap_and_is_equivariant_under_rigid_rotation() {
        let scout=AiArchetype::Scout.hull_dimensions();
        let dread=AiArchetype::Dreadnaught.hull_dimensions();
        let members=[(c(-2,0),scout,HexHeading::East),(c(2,0),dread,HexHeading::NorthWest),(c(0,2),scout,HexHeading::SouthEast)];
        for cell_ticks in [30,60] {
            let initial:HashSet<_>=convex::envelope(&members,cell_ticks).into_iter().collect();
            assert!(initial.contains(&c(0,0)));
            for turns in 0..6 {
                let rotated=members.map(|(p,d,h)|(rotate_offset(p,turns),d,HexHeading::ALL[(heading_index(h)+turns)%6]));
                let actual:HashSet<_>=convex::envelope(&rotated,cell_ticks).into_iter().collect();
                let expected:HashSet<_>=initial.iter().map(|&p|rotate_offset(p,turns)).collect();
                assert_eq!(actual,expected);
            }
        }
    }

    #[test]
    fn convex_envelope_translates_without_quantisation_drift() {
        let d=AiArchetype::Scout.hull_dimensions();
        let members=[(c(-1,0),d,HexHeading::East),(c(1,1),d,HexHeading::SouthEast)];
        let delta=c(7,-3);
        let original=convex::envelope(&members,CELL_STEP_TICKS);
        let shifted=members.map(|(p,d,h)|(add(p,delta),d,h));
        let expected:HashSet<_>=original.into_iter().map(|p|add(p,delta)).collect();
        assert_eq!(convex::envelope(&shifted,CELL_STEP_TICKS).into_iter().collect::<HashSet<_>>(),expected);
    }
}
