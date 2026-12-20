//! Turn-based gravity-drive charging in canonical deployment environments.
use super::*;
use crate::game::environment::EnvironmentKind;
use crate::game::formation::ExtractionOrder;
use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Charge {
    zone: Option<u32>,
    progress: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ExtractionStatus {
    pub unit_id: u32,
    pub zone_id: Option<u32>,
    pub progress: u32,
    pub required: u32,
}

fn required(kind: EnvironmentKind, hull: AiArchetype, cargo: u32, fitted: usize,
    improved_drive: bool, group_size: usize, partial: bool) -> u32 {
    let hull_mass = match hull { AiArchetype::Scout => 1, AiArchetype::Dreadnaught => 5 };
    let gravity = match kind { EnvironmentKind::Deep => 0, EnvironmentKind::Belt => 1, EnvironmentKind::Orbit => 1 };
    let mass = hull_mass + gravity + cargo + (fitted as u32 / 2)
        + ((group_size.saturating_sub(1)) as u32 / 2) + if partial { 2 } else { 0 };
    mass.saturating_sub(if improved_drive { 1 } else { 0 }).max(1)
}

/// Shared stall recovery for fleet and singleton movement objectives.
#[derive(Debug, Clone, Default)]
pub(crate) struct DestinationMemory {
    last_anchor: Option<CubeCoord>,
    stalled: u32,
    rejected: Option<(CubeCoord,u32)>,
}
impl DestinationMemory {
    pub(crate) fn observe(&mut self, anchor: CubeCoord, target: Option<CubeCoord>, turn: u32, allow_stall: bool) -> bool {
        if self.last_anchor == Some(anchor) && target.is_some_and(|p|p!=anchor) && allow_stall { self.stalled += 1; }
        else { self.stalled=0; }
        self.last_anchor=Some(anchor);
        if self.stalled>=2 {
            self.rejected=target.map(|p|(p,turn+5));
            self.stalled=0;
            true
        } else {false}
    }
    pub(crate) fn not_rejected(&self,p:CubeCoord,turn:u32)->bool {
        !self.rejected.is_some_and(|(old,until)|turn<until&&cube_distance(&p,&old)<=2)
    }
}
fn translated(p:CubeCoord,from:CubeCoord,to:CubeCoord)->CubeCoord {
    CubeCoord::new(p.x+to.x-from.x,p.y+to.y-from.y,p.z+to.z-from.z)
}

impl SimState {
    /// Count ships overlapping exactly one zone in the proposed arrival pose.
    fn arrival_coverage(&self,anchor:CubeCoord,members:&[&Unit],target:CubeCoord,pose:usize)->Option<usize>{
        let zones:Vec<_>=members.iter().filter_map(|u|self.unit_zone_at_pose(u,
            translated(u.pos,anchor,target),if pose==occupancy::INITIAL_POSE{u.heading}else{HexHeading::ALL[pose]})).collect();
        let z=*zones.first()?;
        zones.iter().all(|&other|other==z).then_some(zones.len())
    }

    /// Share the arrival ranking and validate rotating hulls against the same
    /// path that an actual anchor-only move will use.
    pub(super) fn ranked_extraction_targets(&self,anchor:CubeCoord,members:&[&Unit],
        footprint:&FormationFootprint,blocked:&std::collections::HashSet<CubeCoord>,
        valid:impl Fn(CubeCoord)->bool,safe:impl Fn(CubeCoord)->bool)->Vec<CubeCoord> {
        let poses:Vec<_>=if footprint.is_extended(){(0..6).collect()}else{vec![occupancy::INITIAL_POSE]};
        let occupied:Vec<_>=poses.iter().flat_map(|&h|footprint.cells_at(anchor,h)).collect();
        let candidates:std::collections::HashSet<_>=self.extraction_zones.iter()
            .flat_map(|z|z.cells.iter()).flat_map(|c|occupied.iter().map(move |&p|
                translated(anchor,p,CubeCoord::new(c.q,-c.q-c.r,c.r)))).collect();
        let mut ranked:Vec<_>=candidates.into_iter().filter(|&p|self.grid.orderable(&p)&&valid(p)).filter_map(|p|{
            let n=poses.iter().filter(|&&h|footprint.fits_pose(&self.grid,p,h,blocked))
                .filter_map(|&h|self.arrival_coverage(anchor,members,p,h)).max()?;
            Some((p,(cube_distance(&p,&anchor)+2*(members.len()-n) as u32+if safe(p){0}else{8},std::cmp::Reverse(n),p.x,p.z)))
        }).collect();
        ranked.sort_by_key(|(_,key)|*key);
        ranked.into_iter().map(|(p,_)|p).collect()
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn navigation_capture_targets(&self,anchor:CubeCoord,members:&[&Unit],
        footprint:&FormationFootprint,blocked:&std::collections::HashSet<CubeCoord>)->Vec<CubeCoord>{
        self.ranked_extraction_targets(anchor,members,footprint,blocked,
            |p|footprint.fits_any(&self.grid,p,blocked),|_|true)
    }

    pub(super) fn reachable_extraction_targets(&self,anchor:CubeCoord,members:&[&Unit],footprint:&FormationFootprint,
        blocked:&std::collections::HashSet<CubeCoord>,ranked:Vec<CubeCoord>)->Vec<CubeCoord>{
        if !footprint.is_extended(){
            return ranked.into_iter().filter(|&p|navigation::pose_path(&self.grid,footprint,blocked,anchor,occupancy::INITIAL_POSE,p).is_some()).collect();
        }
        let arrivals=navigation::pose_arrivals(&self.grid,footprint,blocked,anchor,&ranked);
        ranked.into_iter().filter(|p|arrivals.get(p).is_some_and(|&pose|self.arrival_coverage(anchor,members,*p,pose).is_some())).collect()
    }

    /// Rank reachable rigid-body arrivals, rather than translating the old
    /// member offsets or assuming a different orientation at the goal.
    pub(super) fn rigid_extraction_targets(&self,body:&super::formation_body::FormationBody,members:&[&Unit],
        blocked:&std::collections::HashSet<CubeCoord>,valid:impl Fn(CubeCoord)->bool,safe:impl Fn(CubeCoord)->bool)->Vec<CubeCoord>{
        use super::formation_body::BodyPose;
        let origin=body.pose().anchor();
        let offsets:Vec<_>=HexHeading::ALL.into_iter().flat_map(|heading|
            body.member_cells(BodyPose::at(origin,heading)).into_iter().flat_map(|(_,_,cells)|cells)).collect();
        let candidates:std::collections::HashSet<_>=self.extraction_zones.iter()
            .flat_map(|z|z.cells.iter()).flat_map(|c|offsets.iter().map(move |&p|
                translated(origin,p,CubeCoord::new(c.q,-c.q-c.r,c.r)))).filter(|&p|self.grid.orderable(&p)&&valid(p)).collect();
        let targets:Vec<_>=candidates.into_iter().collect();
        let (arrivals,_)=body.search(&self.grid,blocked,&targets);
        let mut ranked:Vec<_>=targets.into_iter().filter_map(|p|{
            let heading=HexHeading::ALL[*arrivals.get(&p)?];
            let zones:Vec<_>=body.member_cells(BodyPose::at(p,heading)).into_iter().filter_map(|(id,at,_)|{
                let u=members.iter().find(|u|u.id==id)?;
                self.unit_zone_at_pose(u,at,heading)
            }).collect();
            let z=*zones.first()?;
            if zones.iter().any(|&other|other!=z){return None;}
            let n=zones.len();
            Some((p,(cube_distance(&p,&origin)+2*(members.len()-n) as u32+if safe(p){0}else{8},std::cmp::Reverse(n),p.x,p.z)))
        }).collect();
        ranked.sort_by_key(|(_,key)|*key);
        ranked.into_iter().map(|(p,_)|p).collect()
    }

    pub(super) fn scripted_extraction_targets(&self,team:TeamId)->std::collections::BTreeMap<u32,Vec<CellRef>> {
        if self.environment.is_none(){return Default::default();}
        let visible=|p|self.is_directly_visible(team,p);
        let contacts:Vec<_>=self.units.iter().filter(|u|u.team_id!=team&&u.hp>0&&visible(u.pos)).map(|u|u.pos).collect();
        self.units.iter().filter(|u|u.team_id==team&&u.hp>0).map(|u|{
            let targets=if self.unit_zone_at(u,u.pos).is_some(){vec![CellRef::from_coord(&u.pos)]}else{
                let blocked=self.movement_blockers(&[u.id],BlockerKnowledge::Preview(team));
                let footprint=FormationFootprint::new(u.pos,[u]);
                let fits=|p|footprint.fits_any(&self.grid,p,&blocked);
                let safe=|p|contacts.iter().all(|e|cube_distance(&p,e)>3);
                let ranked=self.ranked_extraction_targets(u.pos,&[u],&footprint,&blocked,&fits,safe);
                self.reachable_extraction_targets(u.pos,&[u],&footprint,&blocked,ranked).into_iter()
                    .map(|p|CellRef::from_coord(&p)).collect()
            };
            (u.id,targets)
        }).collect()
    }

    pub(super) fn extraction_groups(&self) -> Vec<Vec<u32>> {
        let mut groups: Vec<Vec<u32>> = self.extraction_groups.iter().map(|g|
            g.iter().copied().filter(|id| self.units.iter().any(|u| u.id==*id)).collect())
            .filter(|g: &Vec<u32>| !g.is_empty()).collect();
        for unit in &self.units {
            if !groups.iter().any(|g| g.contains(&unit.id)) { groups.push(vec![unit.id]); }
        }
        groups
    }

    pub(super) fn zone_at(&self, pos: CubeCoord) -> Option<u32> {
        self.extraction_zones.iter().find(|z| z.cells.iter().any(|c| c.q==pos.x && c.r==pos.z)).map(|z|z.id)
    }

    // Prefer an anchor's existing zone when present, otherwise the first
    // overlapping zone in canonical order. A singleton is unchanged.
    pub(super) fn unit_zone_at(&self, unit: &Unit, anchor: CubeCoord) -> Option<u32> {
        self.unit_zone_at_pose(unit,anchor,unit.heading)
    }
    fn unit_zone_at_pose(&self,unit:&Unit,anchor:CubeCoord,heading:HexHeading)->Option<u32>{
        let anchor_zone=self.zone_at(anchor);
        if anchor_zone.is_some() || !unit.footprint.is_extended() {return anchor_zone;}
        self.extraction_zones.iter().find(|zone|
            unit.footprint.cells_at(anchor,heading).any(|p| zone.cells.iter().any(|c| c.q==p.x && c.r==p.z))
        ).map(|z| z.id)
    }

    pub(crate) fn group_zone(&self, group: &[u32]) -> Option<u32> {
        let mut zones = group.iter().filter_map(|id|self.units.iter().find(|u|u.id==*id))
            .filter_map(|u|self.unit_zone_at(u,u.pos));
        let first = zones.next()?;
        zones.all(|z|z==first).then_some(first)
    }

    fn requirement(&self, unit: &Unit, group: &[u32], zone: Option<u32>) -> u32 {
        let partial = zone.is_some() && group.iter().any(|id|self.units.iter()
            .find(|u|u.id==*id).is_some_and(|u|self.unit_zone_at(u,u.pos)!=zone));
        required(self.environment.as_ref().expect("canonical environment").kind,
            unit.archetype, unit.inventory_used, unit.fitted_modules.len(),
            unit.fitted_modules.iter().any(|m|m.kind==equipment::ModuleKind::ImprovedPropulsion && m.integrity>0),
            group.len(), partial)
    }

    pub(super) fn extraction_status(&self) -> Vec<ExtractionStatus> {
        if self.environment.is_none() {return Vec::new();}
        self.extraction_groups().iter().flat_map(|g| {
            let zone = self.group_zone(g);
            g.iter().filter_map(move |id| {
                let unit=self.units.iter().find(|u|u.id==*id)?;
                let c=self.charges.get(id).copied().unwrap_or_default();
                Some(ExtractionStatus{unit_id:*id,zone_id:c.zone,progress:c.progress,
                    required:self.requirement(unit,g,zone)})
            })
        }).collect()
    }

    pub(super) fn begin_extraction_turn(&mut self, orders: Vec<ExtractionOrder>) {
        if self.environment.is_none() {return;}
        for order in orders {
            let zone=if order.start {self.group_zone(&order.unit_ids)} else {None};
            for id in order.unit_ids {
                self.charges.entry(id).or_default().zone=zone;
            }
        }
    }

    pub(super) fn resolve_charging<R:Rng>(&mut self, rng:&mut R, events:&mut Vec<SimEvent>) {
        let groups=self.extraction_groups();
        self.charges.retain(|id,_|self.units.iter().any(|u|u.id==*id));
        let mut exited=Vec::new();
        let mut signatures=std::collections::BTreeSet::new();
        for group in groups {
            let zone=self.group_zone(&group);
            // Check the complete recorded route, not merely the final tile.
            // Losing hull overlap with the active zone interrupts the ship's
            // charge, even if it returns this turn.
            let left:std::collections::BTreeSet<_>=events.iter().filter_map(|e|match e {
                SimEvent::UnitMoved{unit_id,from,to,from_heading,to_heading,formation_turn_after_move,..} if group.contains(unit_id) => {
                    let active=self.charges.get(unit_id).and_then(|c|c.zone)?;
                    let unit=self.units.iter().find(|u|u.id==*unit_id)?;
                    let origin=CubeCoord::new(from.q,-from.q-from.r,from.r);
                    let destination=CubeCoord::new(to.q,-to.q-to.r,to.r);
                    let mut previous=self.unit_zone_at_pose(unit,origin,*from_heading);
                    let after=formation_turn_after_move==&Some(true);
                    if after {
                        let zone=self.unit_zone_at_pose(unit,destination,*from_heading);
                        if previous==Some(active)&&zone!=Some(active){return Some(*unit_id);}
                        previous=zone;
                    }
                    let pivot=if after{destination}else{origin};
                    for heading in occupancy::rotation_path(*from_heading,*to_heading).into_iter().skip(1){
                        let zone=self.unit_zone_at_pose(unit,pivot,heading);
                        if previous==Some(active)&&zone!=Some(active){return Some(*unit_id);}
                        previous=zone;
                    }
                    (previous==Some(active)&&self.unit_zone_at_pose(unit,destination,*to_heading)!=Some(active)).then_some(*unit_id)
                },_=>None
            }).collect();
            let mut all_ready=zone.is_some();
            for id in &group {
                let unit=self.units.iter().find(|u|u.id==*id).expect("live group member");
                let need=self.requirement(unit,&group,zone);
                let c=self.charges.entry(*id).or_default();
                if c.zone.is_some() && (c.zone!=zone || left.contains(id)) {c.zone=None;}
                if let Some(active)=c.zone {
                    c.progress=c.progress.saturating_add(1).min(need);
                    signatures.insert((unit.team_id,active));
                    all_ready &= c.progress>=need;
                } else {
                    c.progress=c.progress.saturating_sub(1);
                    all_ready=false;
                }
            }
            if all_ready {
                for id in group {exited.push((id,zone.expect("ready zone")));}
            }
        }
        // One detection roll per emitting team and zone, based on nearest
        // observer. Only a zone-level clue is emitted; no ship ID or progress.
        for (source,zone) in signatures {
            let cells=&self.extraction_zones.iter().find(|z|z.id==zone).expect("known zone").cells;
            for team in self.teams.iter().map(|t|t.view.id).filter(|&t|t!=source) {
                let distance=self.units.iter().filter(|u|u.team_id==team).flat_map(|u|
                    cells.iter().map(move |c|spatial_distance(&u.pos,&CubeCoord::new(c.q,-c.q-c.r,c.r)))).min_by(f64::total_cmp);
                let Some(distance)=distance else {continue;};
                if distance>22.0 {continue;}
                let probability=(0.85*(-distance/10.0).exp()).clamp(0.03,0.85);
                if rng.gen_bool(probability) {
                    events.push(SimEvent::ExtractionSignature{team_id:team,zone_id:zone});
                    for cell in cells {
                        if let Ok(id)=cell.id.parse::<u64>() {
                            if let Some(index)=self.grid.cell_index(id) {
                                let belief=&mut self.knowledge[team as usize].beliefs[index];
                                belief.enemy=belief.enemy.max(0.25);
                            }
                        }
                    }
                }
            }
        }
        for &(unit_id,exit_id) in &exited {events.push(SimEvent::UnitExited{unit_id,exit_id});self.charges.remove(&unit_id);}
        self.units.retain(|u|!exited.iter().any(|(id,_)|*id==u.id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (SimState,ChaCha8Rng) {
        use rand::SeedableRng;
        let mut rng=ChaCha8Rng::seed_from_u64(17);
        let mut state=SimState::new(&mut rng,SimConfig::default());
        state.units.clear();state.loot.clear();state.next_unit_id=1;
        state.environment=Some(DeploymentEnvironment::for_encounter(42,43));
        let positions=[CubeCoord::new(0,0,0),CubeCoord::new(1,-1,0),CubeCoord::new(2,-2,0)];
        state.extraction_zones=vec![ExtractionZone{id:1,cells:positions.iter().map(CellRef::from_coord).collect()}];
        state.spawn_unit(0,AiArchetype::Scout,positions[0],unit_stats_for(AiArchetype::Scout,4));
        state.spawn_unit(0,AiArchetype::Dreadnaught,positions[1],unit_stats_for(AiArchetype::Dreadnaught,4));
        state.extraction_groups=vec![vec![1,2]];
        (state,rng)
    }
    use rand_chacha::ChaCha8Rng;

    #[test]
    fn formation_waits_for_slowest_and_can_detach_ready_scout() {
        let (mut state,mut rng)=fixture();
        let mut events=Vec::new();
        // Merely entering the zone doesn't extract or charge a player ship.
        state.resolve_charging(&mut rng,&mut events);
        assert_eq!(state.units.len(),2);
        assert!(state.extraction_status().iter().all(|c|c.zone_id.is_none()));
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![1,2],start:true}]);
        for _ in 0..2 {state.resolve_charging(&mut rng,&mut events);}
        assert_eq!(state.units.len(),2);
        assert_eq!(state.charges[&1].progress,2);
        state.extraction_groups=vec![vec![1],vec![2]];
        state.resolve_charging(&mut rng,&mut events);
        assert_eq!(state.units.len(),1);
        assert!(events.iter().any(|e|matches!(e,SimEvent::UnitExited{unit_id:1,..})));
        for _ in 0..3 {state.resolve_charging(&mut rng,&mut events);}
        assert!(state.units.is_empty());
    }

    #[test]
    fn coordinated_departure_is_atomic() {
        let (mut state,mut rng)=fixture();
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![1,2],start:true}]);
        for _ in 0..5 {
            let mut events=Vec::new();state.resolve_charging(&mut rng,&mut events);
            assert_eq!(state.units.len(),2);
            assert!(!events.iter().any(|e|matches!(e,SimEvent::UnitExited{..})));
        }
        let mut events=Vec::new();state.resolve_charging(&mut rng,&mut events);
        assert!(state.units.is_empty());
        assert_eq!(events.iter().filter(|e|matches!(e,SimEvent::UnitExited{exit_id:1,..})).count(),2);
    }

    #[test]
    fn manoeuvring_and_boundary_interruption_preserve_residual_charge() {
        let (mut state,mut rng)=fixture();
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![1,2],start:true}]);
        state.resolve_charging(&mut rng,&mut Vec::new());
        state.units[1].pos=CubeCoord::new(2,-2,0);
        state.resolve_charging(&mut rng,&mut Vec::new());
        assert_eq!(state.charges[&2].progress,2);
        let from=state.units[1].pos;let to=CubeCoord::new(3,-3,0);
        state.units[1].pos=to;
        let mut events=vec![SimEvent::UnitMoved{unit_id:2,from:CellRef::from_coord(&from),
            to:CellRef::from_coord(&to),from_heading:HexHeading::East,to_heading:HexHeading::East,movement_range:1,formation_turn_after_move:None,formation_motion:None}];
        state.resolve_charging(&mut rng,&mut events);
        assert_eq!(state.charges[&2].zone,None);
        assert_eq!(state.charges[&2].progress,1);
        // The remaining member anchors the group, so a fresh order may
        // charge an outside member with the partial-coverage penalty.
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![1,2],start:true}]);
        state.resolve_charging(&mut rng,&mut Vec::new());
        let c=state.extraction_status().into_iter().find(|c|c.unit_id==2).unwrap();
        assert_eq!(c.progress,2);assert_eq!(c.required,8);
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![2],start:false}]);
        state.resolve_charging(&mut rng,&mut Vec::new());
        assert_eq!(state.charges[&2].progress,1);
        assert_eq!(state.units.len(),2);
    }

    #[test]
    fn detection_reports_only_the_observed_zone() {
        let (mut state,mut rng)=fixture();
        state.spawn_unit(1,AiArchetype::Scout,CubeCoord::new(0,1,-1),unit_stats_for(AiArchetype::Scout,4));
        state.units[1].inventory_used=10; // sustain the emission for the fixture
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![1,2],start:true}]);
        let mut events=Vec::new();
        for _ in 0..8 {state.resolve_charging(&mut rng,&mut events);}
        assert!(events.iter().any(|e|matches!(e,SimEvent::ExtractionSignature{team_id:1,zone_id:1})));
        assert!(!events.iter().any(|e|matches!(e,SimEvent::ExtractionSignature{team_id:0,..})));
    }

    #[test]
    fn load_gravity_drive_and_partial_coverage_change_charge_time() {
        assert_eq!(required(EnvironmentKind::Deep,AiArchetype::Scout,0,0,false,1,false),1);
        assert_eq!(required(EnvironmentKind::Orbit,AiArchetype::Scout,0,0,false,1,false),2);
        assert!(required(EnvironmentKind::Orbit,AiArchetype::Dreadnaught,3,0,false,3,true)>=10);
        assert_eq!(required(EnvironmentKind::Orbit,AiArchetype::Scout,0,1,true,1,false),1);
    }
    #[test]
    fn extended_hull_extracts_with_only_a_body_cell_in_zone() {
        let (mut state,mut rng)=fixture();
        state.units.retain(|u|u.id==2);
        state.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
        state.units[0].heading=HexHeading::East;
        state.extraction_groups=vec![vec![2]];
        let anchor=state.units[0].pos;
        state.extraction_zones[0].cells=vec![CellRef::from_coord(&CubeCoord::new(anchor.x+1,anchor.y-1,anchor.z))];
        assert_eq!(state.zone_at(anchor),None);
        assert_eq!(state.unit_zone_at(&state.units[0],anchor),Some(1));
        assert_eq!(state.units[0].occupied_cells().filter(|&p|state.zone_at(p)==Some(1)).count(),1);
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![2],start:true}]);
        let required=state.extraction_status()[0].required;
        let mut events=Vec::new();
        for _ in 0..required {state.resolve_charging(&mut rng,&mut events);}
        assert!(state.units.is_empty());
        assert!(events.iter().any(|e|matches!(e,SimEvent::UnitExited{unit_id:2,exit_id:1})));
    }

    #[test]
    fn extended_charge_continues_until_last_overlapping_cell_leaves_even_if_returning() {
        let (mut state,mut rng)=fixture();
        state.units.retain(|u|u.id==2);
        state.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
        state.units[0].heading=HexHeading::East;
        state.extraction_groups=vec![vec![2]];
        let at=|x| CubeCoord::new(x,-x,0);
        state.extraction_zones[0].cells=vec![CellRef::from_coord(&at(2))];
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![2],start:true}]);
        state.resolve_charging(&mut rng,&mut Vec::new());
        let moved=|from,to| SimEvent::UnitMoved{unit_id:2,from:CellRef::from_coord(&at(from)),
            to:CellRef::from_coord(&at(to)),from_heading:HexHeading::East,to_heading:HexHeading::East,movement_range:1,formation_turn_after_move:None,formation_motion:None};
        state.units[0].pos=at(2);
        state.resolve_charging(&mut rng,&mut vec![moved(1,2)]);
        assert_eq!(state.charges[&2].zone,Some(1));
        assert_eq!(state.charges[&2].progress,2);
        state.resolve_charging(&mut rng,&mut vec![moved(2,3),moved(3,2)]);
        assert_eq!(state.charges[&2].zone,None);
        assert_eq!(state.charges[&2].progress,1);
    }

    #[test]
    fn destination_turn_checks_charge_overlap_in_movement_order() {
        let (mut state,mut rng)=fixture();
        state.units.retain(|u|u.id==2);
        let origin=CubeCoord::new(0,0,0);
        let destination=CubeCoord::new(0,-1,1);
        state.units[0].pos=origin;
        state.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
        state.units[0].heading=HexHeading::East;
        state.extraction_groups=vec![vec![2]];
        state.extraction_zones[0].cells=vec![CellRef::from_coord(&origin),CellRef::from_coord(&CubeCoord::new(0,-2,2))];
        state.begin_extraction_turn(vec![ExtractionOrder{unit_ids:vec![2],start:true}]);
        state.resolve_charging(&mut rng,&mut Vec::new());
        assert_eq!(state.charges[&2].progress,1);
        state.units[0].pos=destination;
        state.units[0].heading=HexHeading::NorthEast;
        assert_eq!(state.unit_zone_at(&state.units[0],destination),Some(1));
        let moved=SimEvent::UnitMoved{unit_id:2,from:CellRef::from_coord(&origin),
            to:CellRef::from_coord(&destination),from_heading:HexHeading::East,
            to_heading:HexHeading::NorthEast,movement_range:1,formation_turn_after_move:Some(true),formation_motion:None};
        state.resolve_charging(&mut rng,&mut vec![moved]);
        assert_eq!(state.charges[&2].zone,None);
        assert_eq!(state.charges[&2].progress,0);
    }

    #[test]
    fn group_overlap_counts_each_ship_once_and_preserves_partial_penalty() {
        let (mut state,_)=fixture();
        state.units[1].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
        state.units[1].heading=HexHeading::West;
        // The west-facing hull uses the same two cells as east-facing;
        // only its second cell overlaps this zone.
        state.extraction_zones[0].cells=vec![CellRef::from_coord(&CubeCoord::new(0,0,0)),CellRef::from_coord(&CubeCoord::new(2,-2,0))];
        state.units[1].pos=CubeCoord::new(1,-1,0);
        assert_eq!(state.group_zone(&[1,2]),Some(1));
        assert_eq!(state.requirement(&state.units[1],&[1,2],Some(1)),6);
        state.units[1].pos=CubeCoord::new(3,-3,0);
        assert_eq!(state.group_zone(&[1,2]),Some(1));
        assert_eq!(state.requirement(&state.units[1],&[1,2],Some(1)),8);
    }

    #[test]
    fn shared_destination_memory_rejects_and_expires_stalled_goals() {
        let a=CubeCoord::new(0,0,0);
        let target=CubeCoord::new(5,-5,0);
        let mut m=DestinationMemory::default();
        assert!(!m.observe(a,Some(target),1,true));
        assert!(!m.observe(a,Some(target),2,true));
        assert!(m.observe(a,Some(target),3,true));
        assert!(!m.not_rejected(target,7));
        assert!(m.not_rejected(target,8));
        assert!(!m.observe(a,Some(a),9,true));
    }

    #[test]
    fn scripted_arrival_uses_body_overlap_and_known_occupancy() {
        let (mut state,_)=fixture();
        state.units.retain(|u|u.id==2);
        state.units[0].footprint=Footprint::for_campaign_hull(AiArchetype::Dreadnaught);
        state.units[0].heading=HexHeading::East;
        let at=|x|CubeCoord::new(x,-x,0);
        state.extraction_zones[0].cells=vec![CellRef::from_coord(&at(5))];
        let candidates=state.scripted_extraction_targets(0);
        assert_eq!(candidates[&2][0].q,4);
        state.spawn_unit(0,AiArchetype::Scout,at(4),unit_stats_for(AiArchetype::Scout,4));
        let candidates=state.scripted_extraction_targets(0);
        assert!(candidates[&2].iter().all(|p|p.q!=4));
        state.units.retain(|u|u.id==2);
        state.units[0].pos=at(4);
        let candidates=state.scripted_extraction_targets(0);
        assert_eq!(candidates[&2].len(),1);
        assert_eq!(candidates[&2][0].q,4);
    }
}
