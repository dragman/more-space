//! Deterministic routing over formation anchors and extended hull poses. A node is traversable only if
//! every member's translated footprint fits. Planning never consults hidden
//! contacts; execution checks actual occupancy before committing each step.
use super::{BlockerKnowledge, CellRef, CubeCoord, Grid, HexHeading, SimState, Unit, cube_distance};
use super::formation_body::{BodyPose,FormationBody};
use super::occupancy::heading_index;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Deserialize)]
pub struct RouteRequest {
    #[serde(default)]
    pub arrival_heading: Option<HexHeading>,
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

#[derive(Debug, Deserialize)]
pub struct ReachabilityRequest {
    pub unit_ids: Vec<u32>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct FootprintDestination {
    pub cell: CellRef,
    pub pose_indices: Vec<u32>,
}

// Geometry is invariant under translation for each arrival heading.
// Offsets are axial coordinates relative to the canonical body pivot.
#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct AxialOffset {
    pub q: i32,
    pub r: i32,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ReachableMemberGeometry {
    pub unit_id: u32,
    pub cell: AxialOffset,
    pub occupied_cells: Vec<AxialOffset>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ReachableHeadingGeometry {
    pub heading: HexHeading,
    pub members: Vec<ReachableMemberGeometry>,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ReachablePose {
    pub pivot: CellRef,
    pub heading: HexHeading,
    pub steps: u32,
    pub uncertain: bool,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ReachabilityPreview {
    pub origin: ReachablePose,
    pub movement_range: u32,
    pub step_budget: u32,
    pub geometry: Vec<ReachableHeadingGeometry>,
    pub poses: Vec<ReachablePose>,
    pub destinations: Vec<FootprintDestination>,
}

// Index moving poses by their final occupied cells. Keep the pose geometry
// in one place and rank candidates deterministically for hover selection.
fn footprint_destinations(poses:&[ReachablePose],geometry:&[ReachableHeadingGeometry],heading:HexHeading)->Vec<FootprintDestination>{
    let mut cells=std::collections::BTreeMap::<(i32,i32),(CellRef,Vec<u32>)>::new();
    for (index,pose) in poses.iter().enumerate().filter(|(_,p)|p.steps>0){
        for offset in geometry[heading_index(pose.heading)].members.iter().flat_map(|m|m.occupied_cells.iter()){
            let q=pose.pivot.q+offset.q;let r=pose.pivot.r+offset.r;
            let (_,indices)=cells.entry((q,r)).or_insert_with(||(CellRef::from_coord(&CubeCoord::new(q,-q-r,r)),Vec::new()));
            if indices.last()!=Some(&(index as u32)){indices.push(index as u32);}
        }
    }
    cells.into_values().map(|(cell,mut pose_indices)|{
        pose_indices.sort_by_key(|&index|{
            let p=&poses[index as usize];
            let delta=heading_index(p.heading).abs_diff(heading_index(heading));
            (p.steps,delta.min(6-delta),index)
        });
        FootprintDestination{cell,pose_indices}
    }).collect()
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
    let (arrivals,previous,_)=traverse_poses(grid,origin,start_pose,Some(targets),None,None, fits_any,transition_fits);
    (arrivals,previous)
}

/// Bounded traversal uses the same transitions and ordering as route search.
/// Return every arrival heading and its minimum step cost, including the start.
pub(super) fn reachable_poses_with(grid:&Grid,origin:CubeCoord,start_pose:usize,budget:u32,
    transition_fits:impl Fn(CubeCoord,usize,CubeCoord,usize)->bool)->HashMap<Pose,u32>{
    traverse_poses(grid,origin,start_pose,None,None,Some(budget), |_|true,transition_fits).2
}

/// Find a route to one exact arrival pose, using the same traversal as
/// ordinary routing and bounded reachability.
pub(super) fn search_exact_pose_with(grid:&Grid,origin:Pose,target:Pose,
    transition_fits:impl Fn(CubeCoord,usize,CubeCoord,usize)->bool)->Option<Vec<Pose>>{
    let (_,previous,costs)=traverse_poses(grid,origin.0,origin.1,None,Some(target),None, |_|true,transition_fits);
    if !costs.contains_key(&target){return None;}
    let mut node=target;
    let mut route=Vec::new();
    while node!=origin{
        route.push(node);
        node=*previous.get(&node)?;
    }
    route.reverse();
    Some(route)
}

fn pose_index((p,heading):Pose,radius:usize)->usize {
    let side=2*radius+1;
    let x=(p.x+radius as i32) as usize;
    let z=(p.z+radius as i32) as usize;
    (x*side+z)*6+heading
}

fn traverse_poses(grid:&Grid,origin:CubeCoord,start_pose:usize,targets:Option<&[CubeCoord]>,exact:Option<Pose>,budget:Option<u32>,
    fits_any:impl Fn(CubeCoord)->bool,transition_fits:impl Fn(CubeCoord,usize,CubeCoord,usize)->bool)
    ->(HashMap<CubeCoord,usize>,HashMap<Pose,Pose>,HashMap<Pose,u32>){
    let mut remaining=targets.map(|targets|targets.iter().copied()
        .filter(|&p|p==origin||fits_any(p)).collect::<HashSet<_>>());
    let start=(origin,start_pose);
    let radius=grid.clearance_radius.max(origin.distance_from_origin()) as usize;
    let side=2*radius+1;
    let mut costs=vec![u32::MAX;side*side*6];
    let index=|p:Pose|pose_index(p,radius);
    costs[index(start)]=0;
    let mut reached=if budget.is_some(){vec![start]}else{Vec::new()};
    let mut queue=std::collections::VecDeque::from([start]);
    let mut arrivals=HashMap::new();
    let mut previous=HashMap::new();
    while remaining.as_ref().is_none_or(|r|!r.is_empty()){
        let Some((current,pose))=queue.pop_front() else{break;};
        if exact==Some((current,pose)){break;}
        if let Some(remaining)=remaining.as_mut(){
            if remaining.remove(&current){
                arrivals.insert(current,pose);
                if remaining.is_empty(){break;}
            }
        }
        let cost=costs[index((current,pose))];
        if budget.is_some_and(|limit|cost>=limit){continue;}
        for next in grid.ordered_neighbors(current){
            let next_pose=heading_index(HexHeading::from_step(&current,&next).expect("adjacent body step"));
            let node=(next,next_pose);
            if costs[index(node)]!=u32::MAX
                ||!transition_fits(current,pose,next,next_pose){continue;}
            costs[index(node)]=cost+1;
            if budget.is_some(){reached.push(node);}
            if targets.is_some()||exact.is_some(){previous.insert(node,(current,pose));}
            queue.push_back(node);
        }
    }
    if let Some(target)=exact {
        if target.0.distance_from_origin() as usize<=radius && costs[index(target)]!=u32::MAX {reached.push(target);}
    }
    (arrivals,previous,reached.into_iter().map(|p|(p,costs[index(p)])).collect())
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
    let radius=i32::try_from(reach).expect("interaction range fits coordinate space");
    let mut berths=Vec::new();
    for dx in -radius..=radius {
        for dz in (-radius).max(-radius-dx)..=radius.min(radius-dx) {
            let p=CubeCoord::new(target.x+dx,target.y-dx-dz,target.z+dz);
            if grid.in_bounds(&p) { berths.push(p); }
        }
    }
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
    pub(crate) fn preview_reachability(&self,request:&ReachabilityRequest)->Result<ReachabilityPreview,&'static str>{
        self.preview_reachability_with_horizon(request,0,true)
    }

    pub(super) fn preview_reachability_for_team(&self,request:&ReachabilityRequest,team:super::TeamId)
        ->Result<ReachabilityPreview,&'static str>{
        self.preview_reachability_with_horizon(request,team,false)
    }

    pub(super) fn preview_reachability_with_horizon(&self,request:&ReachabilityRequest,team:super::TeamId,visible_planning:bool)
        ->Result<ReachabilityPreview,&'static str>{
        let ids:HashSet<_>=request.unit_ids.iter().copied().collect();
        let members:Vec<_>=self.units.iter().filter(|u|ids.contains(&u.id)&&u.team_id==team&&u.hp>0).collect();
        if ids.is_empty()||ids.len()!=request.unit_ids.len()||members.len()!=ids.len(){
            return Err("invalid route members");
        }
        let movement_range=members.iter().map(|u|u.stats.movement_range).min().unwrap_or(0);
        let step_budget=if movement_range==0 {0} else {super::movement_steps(movement_range) as u32};
        let blocked=self.movement_blockers(&request.unit_ids,BlockerKnowledge::Preview(team));
        let body=self.body_for_members(&members,&blocked)?;
        let geometry:Vec<_>=HexHeading::ALL.into_iter().map(|heading|{
            let pivot=body.pose().anchor();
            let offset=|c:CubeCoord|AxialOffset{q:c.x-pivot.x,r:c.z-pivot.z};
            ReachableHeadingGeometry{heading,members:body.member_cells(BodyPose::at(pivot,heading)).into_iter()
                .map(|(unit_id,at,cells)|ReachableMemberGeometry{unit_id,cell:offset(at),
                    occupied_cells:cells.into_iter().map(offset).collect()}).collect()}
        }).collect();
        let describe=|pose:BodyPose,steps:u32|{
            let pivot=pose.anchor();
            let uncertain=geometry[heading_index(pose.heading)].members.iter().flat_map(|m|m.occupied_cells.iter())
                .any(|c|{let q=pivot.x+c.q;let r=pivot.z+c.r;!self.is_directly_visible(team,CubeCoord::new(q,-q-r,r))});
            ReachablePose{pivot:CellRef::from_coord(&pivot),heading:pose.heading,steps,uncertain}
        };
        let origin=describe(body.pose(),0);
        // Keep the movement budget independent of the planning horizon. Allow
        // a turn of detour beyond the furthest visible orderable pivot.
        let horizon=if visible_planning&&step_budget>0 {
            self.grid.cells.iter().filter(|c|self.is_directly_visible(team,c.coord))
                .map(|c|cube_distance(&body.pose().anchor(),&c.coord))
                .max().unwrap_or(0).saturating_add(step_budget).max(step_budget)
        } else {step_budget};
        let mut reachable:Vec<_>=body.reachable_poses(&self.grid,&blocked,horizon).into_iter()
            .filter(|((p,_),_)|self.grid.orderable(p)).collect();
        reachable.sort_by_key(|((p,h),cost)|(*cost,p.x,p.z,*h));
        let poses:Vec<_>=reachable.into_iter().map(|((p,h),cost)|describe(BodyPose::at(p,HexHeading::ALL[h]),cost))
            .filter(|p|p.steps<=step_budget||!p.uncertain).collect();
        let destinations=footprint_destinations(&poses,&geometry,origin.heading);
        Ok(ReachabilityPreview{origin,movement_range,step_budget,geometry,poses,destinations})
    }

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
        let body=self.body_for_members(&members,&occupied).ok();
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
        let movement_range = members.iter().map(|u| u.stats.movement_range).min().unwrap_or(0);
        // An immobile member pins the entire group. Do not search or assemble
        // a new rigid pose; only a hold at the current pivot is reachable.
        if request.arrival_heading.is_some() && request.targets.len()!=1 {return Err("exact pose requires one target");}
        if movement_range==0 {
            let origin=self.formation_origin(&request.unit_ids).ok_or("invalid route members")?;
            let mut blocked=false;
            let mut legs=Vec::new();
            for &id in &request.targets {
                let target=CellRef::from_coord(&self.grid.cells[self.grid.cell_index(id).ok_or("invalid route target")?].coord);
                blocked|=target.id!=origin.id||request.arrival_heading.is_some();
                legs.push(RouteLeg{target,steps:(!blocked).then(Vec::new)});
            }
            return Ok(RoutePreview{origin,movement_range,legs});
        }
        let visible = |p: CubeCoord| self.is_directly_visible(team, p);
        let occupied = self.movement_blockers(&request.unit_ids, BlockerKnowledge::Preview(team));
        {
            let mut body=self.body_for_members(&members,&occupied)?;
            let origin=body.pose().anchor();
            let mut legs=Vec::new();
            let mut failed=false;
            for &id in &request.targets {
                let target=self.grid.cells[self.grid.cell_index(id).ok_or("invalid route target")?].coord;
                let steps=if failed {None} else {
                    let route=if let Some(heading)=request.arrival_heading {
                        body.route_to_pose(&self.grid,&occupied,BodyPose::at(target,heading))
                    } else {
                        let (arrivals,previous)=body.search(&self.grid,&occupied,&[target]);
                        body.route_from_search(target,&arrivals,&previous)
                    };
                    route.map(|route|route.into_iter().map(|pose|{
                        let cells:Vec<_>=body.member_cells(pose).into_iter().flat_map(|(_,_,cells)|cells).collect();
                        let uncertain=cells.iter().any(|&p|!visible(p));
                        assert!(body.advance(&self.grid,pose,&occupied));
                        RouteStep{cell:CellRef::from_coord(&pose.anchor()),uncertain,heading:Some(pose.heading),occupied_cells:Some(cells.iter().map(CellRef::from_coord).collect())}
                    }).collect())
                };
                failed|=steps.is_none();
                legs.push(RouteLeg{target:CellRef::from_coord(&target),steps});
            }
            Ok(RoutePreview{origin:CellRef::from_coord(&origin),movement_range,legs})
        }

    }
}


#[cfg(test)]
#[test]
fn indexed_poses_are_unique_within_clearance() {
    let mut grid=Grid::new(3);
    grid.enable_manoeuvre_clearance();
    let radius=grid.clearance_radius as usize;
    let side=2*radius+1;
    let mut seen=HashSet::new();
    for x in -(radius as i32)..=radius as i32 {
        for z in -(radius as i32)..=radius as i32 {
            let p=CubeCoord::new(x,-x-z,z);
            if !grid.in_bounds(&p){continue;}
            for h in 0..6 {
                let i=pose_index((p,h),radius);
                assert!(i<side*side*6);
                assert!(seen.insert(i));
            }
        }
    }
    assert_eq!(seen.len(),6*(1+3*radius*(radius+1)));
}
