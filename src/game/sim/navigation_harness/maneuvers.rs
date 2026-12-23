//! Diagnostic physical playback of canonical body poses. Floats and sampled
//! clearance are deliberately confined to the native test harness.
use super::*;
use super::super::formation_body::{BodyPose, FormationBody};
use crate::hex::{CELL_STEP_TICKS, TICKS_PER_REFERENCE};
use std::f64::consts::PI;

const SAMPLES: usize = 30; // per phase; sampled evidence, not a continuous proof
const EPS: f64 = 1e-8;
type Point = [f64; 2];

#[derive(Clone, Copy)]
struct Hull {
    id: u32,
    centre: Point,
    angle: f64,
    length: f64,
    width: f64,
}

fn scale() -> f64 { CELL_STEP_TICKS as f64 / TICKS_PER_REFERENCE as f64 }
fn xy(p: CubeCoord) -> Point {
    let q = f64::from(p.x);
    let r = f64::from(p.z);
    [3f64.sqrt() * (q + r / 2.0) * scale(), 1.5 * r * scale()]
}
fn add(a: Point, b: Point) -> Point { [a[0]+b[0], a[1]+b[1]] }
fn sub(a: Point, b: Point) -> Point { [a[0]-b[0], a[1]-b[1]] }
fn mul(a: Point, t: f64) -> Point { [a[0]*t, a[1]*t] }
fn dot(a: Point, b: Point) -> f64 { a[0]*b[0]+a[1]*b[1] }
fn turn(p: Point, angle: f64) -> Point {
    let (s,c) = angle.sin_cos();
    [p[0]*c-p[1]*s,p[0]*s+p[1]*c]
}
fn angle(h: HexHeading) -> f64 { (1.0-occupancy::heading_index(h) as f64)*PI/3.0 }
fn delta(from: HexHeading, to: HexHeading) -> f64 {
    let n = (occupancy::heading_index(to)+6-occupancy::heading_index(from))%6;
    -(if n<=3 { n as f64 } else { n as f64-6.0 })*PI/3.0
}
impl Hull {
    fn of(u: &Unit) -> Self {
        let d = u.archetype.hull_dimensions();
        Self { id:u.id, centre:add(xy(u.pos),turn([3f64.sqrt()*d.centre_offset_ticks() as f64/TICKS_PER_REFERENCE as f64,0.0],angle(occupancy::axis_heading(u.heading)))), angle:angle(u.heading),
            length:f64::from(d.length), width:f64::from(d.width) }
    }
    fn centre_offset(self, heading:HexHeading) -> Point { turn([3f64.sqrt()*(self.length-1.0)/2.0,0.0],angle(occupancy::axis_heading(heading))) }
    fn corners(self) -> [Point;4] {
        [[-self.length/2.0,-self.width/2.0],[self.length/2.0,-self.width/2.0],
         [self.length/2.0,self.width/2.0],[-self.length/2.0,self.width/2.0]]
            .map(|p| add(self.centre,turn(p,self.angle)))
    }
    fn json(self) -> Value {
        json!({"id":self.id,"centre":self.centre,"angle":self.angle,"length":self.length,"width":self.width})
    }
}

// SAT on rectangles or hexes; touching is permitted, as in native occupancy.
fn overlap(a: &[Point], b: &[Point]) -> bool {
    for poly in [a,b] {
        for i in 0..poly.len() {
            let edge=sub(poly[(i+1)%poly.len()],poly[i]);
            let axis=[-edge[1],edge[0]];
            let project=|p:&[Point]|p.iter().map(|&v|dot(v,axis))
                .fold((f64::INFINITY,f64::NEG_INFINITY),|(lo,hi),v|(lo.min(v),hi.max(v)));
            let (lo,hi)=project(a);
            let (other_lo,other_hi)=project(b);
            if hi<=other_lo+EPS||other_hi<=lo+EPS { return false; }
        }
    }
    true
}
fn hex(p: CubeCoord) -> [Point;6] {
    std::array::from_fn(|i|add(xy(p),turn([scale(),0.0],PI/6.0+i as f64*PI/3.0)))
}
fn intersects_pair(h: [Hull;2]) -> bool { overlap(&h[0].corners(),&h[1].corners()) }

#[derive(Clone, Copy)]
struct Sample { phase: &'static str, hulls: [Hull;2] }
fn assembly(units: [&Unit;2], heading: HexHeading, order: [usize;2]) -> Vec<Sample> {
    let mut hulls=units.map(Hull::of);
    let mut out=vec![Sample{phase:"unformed",hulls}];
    for i in order {
        let a=hulls[i].angle;
        let start=hulls[i].centre;
        let anchor=sub(start,hulls[i].centre_offset(units[i].heading));
        let finish=add(anchor,hulls[i].centre_offset(heading));
        let d=delta(units[i].heading,heading);
        for step in 1..=SAMPLES {
            hulls[i].angle=a+d*step as f64/SAMPLES as f64;
            hulls[i].centre=add(start,mul(sub(finish,start),step as f64/SAMPLES as f64));
            out.push(Sample{phase:"independent alignment",hulls});
        }
    }
    out
}
fn rigid(mut hulls:[Hull;2], from:BodyPose, to:BodyPose) -> Vec<Sample> {
    let pivot=xy(from.anchor());
    let translation=sub(xy(to.anchor()),pivot);
    let d=delta(from.heading,to.heading);
    let original=hulls;
    let mut out=Vec::new();
    for step in 1..=SAMPLES {
        let a=d*step as f64/SAMPLES as f64;
        hulls=original.map(|mut h|{h.centre=add(pivot,turn(sub(h.centre,pivot),a));h.angle+=a;h});
        out.push(Sample{phase:"shared rotation",hulls});
    }
    let rotated=hulls;
    for step in 1..=SAMPLES {
        hulls=rotated.map(|mut h|{h.centre=add(h.centre,mul(translation,step as f64/SAMPLES as f64));h});
        out.push(Sample{phase:"forward translation",hulls});
    }
    out
}
fn trace(label:&str, samples:&[Sample], blocker:Option<CubeCoord>) -> Value {
    json!({"schema":2,"scenario":label,"seed":0,"cell_scale":scale(),
        "blockers":blocker.into_iter().map(|p|hex(p)).collect::<Vec<_>>(),
        "frames":samples.iter().map(|s|json!({"phase":s.phase,
            "hulls":s.hulls.map(Hull::json),"internal_overlap":intersects_pair(s.hulls),
            "external_overlap":blocker.is_some_and(|p|s.hulls.iter().any(|h|overlap(&h.corners(),&hex(p))))
        })).collect::<Vec<_>>()})
}

#[test]
fn navigation_traces_are_repeatable_and_safe_sampled_manoeuvres() {
    let grid=Grid::new(8);
    let empty=HashSet::new();
    let dirs=[c(1,0),c(0,1),c(-1,1),c(-1,0),c(0,-1),c(1,-1)];
    let mut joins=0;
    let mut initial_overlap=0;
    let mut blocked_alignments=0;
    let mut moves=0;
    let mut examples=Vec::new();
    let mut external_witness=false;
    for dh in HexHeading::ALL {
        let dread=unit(1,0,AiArchetype::Dreadnaught,c(0,0),dh);
        let footprint:HashSet<_>=dread.occupied_cells().collect();
        let mut perimeter:Vec<_>=footprint.iter().flat_map(|p|grid.neighbors(p))
            .filter(|p|!footprint.contains(p)).collect::<HashSet<_>>().into_iter().collect();
        perimeter.sort_by_key(|p|(p.x,p.z));
        for pos in perimeter {
            for sh in HexHeading::ALL {
                let scout=unit(2,0,AiArchetype::Scout,pos,sh);
                let body=FormationBody::join(&grid,&[&dread,&scout],&empty).unwrap();
                let first=assembly([&dread,&scout],body.pose().heading,[0,1]);
                let second=assembly([&dread,&scout],body.pose().heading,[1,0]);
                joins+=1;
                if intersects_pair(first[0].hulls) { initial_overlap+=1; }
                let clear=|s:&Vec<Sample>|!s.iter().any(|s|intersects_pair(s.hulls));
                let a=if clear(&first) { &first } else { &second };
                if !clear(a) {
                    blocked_alignments+=1;
                    if !examples.iter().any(|v:&Value|v["scenario"]=="Alignment needs clearance") {
                        examples.push(trace("Alignment needs clearance",a,None));
                    }
                }
                let aligned=a.last().unwrap().hulls;
                assert!(!intersects_pair(aligned),"canonical common heading must be physically disjoint");
                let separation=dot(sub(aligned[0].centre,aligned[1].centre),sub(aligned[0].centre,aligned[1].centre));
                let origin=body.pose().anchor();
                for d in dirs {
                    let target=c(origin.x+d.x,origin.z+d.z);
                    let heading=HexHeading::from_step(&origin,&target).unwrap();
                    let to=BodyPose::at(target,heading);
                    assert!(body.transition_fits(&grid,body.pose(),to,&empty));
                    let travel=rigid(aligned,body.pose(),to);
                    for s in &travel {
                        let x=sub(s.hulls[0].centre,s.hulls[1].centre);
                        assert!((dot(x,x)-separation).abs()<EPS,"rigid spacing");
                        assert!(!intersects_pair(s.hulls),"rigid body self overlap");
                    }
                    let arrived=travel.last().unwrap().hulls;
                    for ((id,at,_),h) in body.member_cells(to).iter().zip(arrived) {
                        assert_eq!(*id,h.id);
                        let error=sub(add(xy(*at),h.centre_offset(heading)),h.centre);
                        assert!(dot(error,error)<EPS,"canonical endpoint");
                        assert!((h.angle-angle(heading)).cos()>1.0-EPS,"common heading");
                    }
                    moves+=1;
                    if !external_witness {
                        // Find a physical blocker missed by the discrete adapter,
                        // if one exists. A diagnostic, not a new game rule.
                        for q in -4..=4 {
                            for r in -4..=4 {
                                let p=c(q,r);
                                if !grid.in_bounds(&p) || !body.transition_fits(&grid,body.pose(),to,&HashSet::from([p])) {continue;}
                                let polygon=hex(p);
                                let hit=|hulls:[Hull;2]|hulls.iter().any(|h|overlap(&h.corners(),&polygon));
                                if !hit(aligned)&&!hit(arrived)&&travel.iter().any(|s|hit(s.hulls)) {
                                    let mut all=a.clone(); all.extend(travel.iter().copied());
                                    examples.push(trace("External sweep witness",&all,Some(p)));
                                    external_witness=true;break;
                                }
                            }
                            if external_witness {break;}
                        }
                    }
                    if !examples.iter().any(|v|v["scenario"]=="Clear rigid manoeuvre") && clear(a) && heading!=body.pose().heading {
                        let mut all=a.clone();all.extend(travel);
                        if clear(a) {examples.push(trace("Clear rigid manoeuvre",&all,None));}
                    }
                }
            }
        }
    }
    assert_eq!(joins,288);
    assert_eq!(moves,1728);
    println!("SAMPLED_MANOEUVRES {}",json!({"joins":joins,"initial_physical_overlaps":initial_overlap,
        "no_clear_fixed_centre_alignment_order":blocked_alignments,"rigid_moves":moves,
        "external_sweep_witness":external_witness,"samples_per_phase":SAMPLES}));
    if let Ok(path)=std::env::var("NAVIGATION_MANOEUVRE_TRACE") {
        let lines=examples.iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
        std::fs::write(path,lines+"\n").unwrap();
    }
}

#[test]
fn navigation_traces_are_repeatable_and_safe_disband_singleton() {
    let config=SimConfig{grid_radius:8,team_count:2,min_units_per_team:1,max_units_per_team:1,max_loot:0,..SimConfig::default()};
    let mut rng=ChaCha8Rng::seed_from_u64(0);
    let mut sim=SimState::new_with_rosters_and_groups(&mut rng,config,&BTreeMap::new(),false,None,None,None);
    sim.loot.clear();sim.exits.clear();sim.rival_fleets.clear();
    sim.units=vec![unit(1,0,AiArchetype::Dreadnaught,c(0,0),HexHeading::East),
        unit(2,0,AiArchetype::Scout,c(0,2),HexHeading::East)];
    // Order a forward translation of the virtual body, not of its first hull.
    let origin=sim.formation_origin(&[1,2]).unwrap();
    let target=c(origin.q+1,origin.r);
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![1,2],to_cell_id:pack_id(target.x,target.z)}];
    sim.move_formations(&mut Vec::new());
    assert_eq!(sim.units[0].pos,c(1,0));
    assert_eq!(sim.units[1].pos,c(1,2));
    let stationary=(sim.units[0].pos,sim.units[0].heading);
    let grouped=[Hull::of(&sim.units[0]),Hull::of(&sim.units[1])];
    let old_heading=sim.units[1].heading;
    // Disband in the harness by replacing the group order with a singleton.
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:vec![2],to_cell_id:pack_id(1,3)}];
    sim.move_formations(&mut Vec::new());
    assert_eq!((sim.units[0].pos,sim.units[0].heading),stationary);
    assert_eq!(sim.units[1].pos,c(1,3));
    assert_ne!(sim.units[1].heading,stationary.1);
    assert_eq!(collisions(&sim.grid,&sim.units),0);
    let final_hull=Hull::of(&sim.units[1]);
    let mut frames=vec![Sample{phase:"disbanded",hulls:grouped}];
    let mut scout=grouped[1];
    for i in 1..=SAMPLES {
        scout.angle=grouped[1].angle+delta(old_heading,sim.units[1].heading)*i as f64/SAMPLES as f64;
        frames.push(Sample{phase:"independent turn",hulls:[grouped[0],scout]});
    }
    for i in 1..=SAMPLES {
        scout.centre=add(grouped[1].centre,mul(sub(final_hull.centre,grouped[1].centre),i as f64/SAMPLES as f64));
        frames.push(Sample{phase:"independent travel",hulls:[grouped[0],scout]});
    }
    assert!(frames.iter().all(|s|!intersects_pair(s.hulls)));
    if let Ok(path)=std::env::var("NAVIGATION_MANOEUVRE_TRACE") {
        std::fs::write(format!("{path}.disband.jsonl"),trace("Disband to independent travel",&frames,None).to_string()+"\n").unwrap();
    }
}

#[test]
fn map_edge_clearance_keeps_orders_inside_and_allows_rigid_turns() {
    let config=SimConfig{grid_radius:8,team_count:2,min_units_per_team:1,max_units_per_team:1,max_loot:0,..SimConfig::default()};
    let mut rng=ChaCha8Rng::seed_from_u64(0);
    let mut sim=SimState::new_with_rosters_and_groups(&mut rng,config,&BTreeMap::new(),false,None,None,None);
    sim.units=vec![unit(1,0,AiArchetype::Dreadnaught,c(7,0),HexHeading::East),
        unit(2,0,AiArchetype::Scout,c(7,1),HexHeading::East)];
    sim.loot.clear();sim.exits.clear();sim.rival_fleets.clear();
    let original_cells=sim.grid.cells.len();
    let blocked=HashSet::new();
    let body=FormationBody::join(&sim.grid,&[&sim.units[0],&sim.units[1]],&blocked).unwrap();
    sim.grid.enable_manoeuvre_clearance();
    assert_eq!(sim.grid.cells.len(),original_cells);
    assert!(sim.grid.in_bounds(&c(9,0)));
    assert!(!sim.grid.orderable(&c(9,0)));
    assert!(sim.grid.cell_index(pack_id(9,0)).is_none());
    assert!(!sim.grid.in_bounds(&c(15,0)));
    let origin=body.pose().anchor();
    // Every in-map adjacent direction is available in empty space.
    for target in sim.grid.neighbors(&origin).into_iter().filter(|p|sim.grid.orderable(p)) {
        let heading=HexHeading::from_step(&origin,&target).unwrap();
        let pose=BodyPose::at(target,heading);
        assert!(body.transition_fits(&sim.grid,body.pose(),pose,&blocked));
    }
    let request=RouteRequest{arrival_heading:None,unit_ids:vec![1,2],targets:vec![pack_id(9,0)]};
    assert!(sim.preview_route(&request).is_err());
    let order=Order{ids:vec![1,2],target:c(6,1),extraction:false};
    let before=spacings(&sim.units,&[order.clone()]);
    let plan=preview(&sim,&order);
    assert!(plan.legs[0].steps.as_ref().is_some_and(|steps|!steps.is_empty()));
    sim.formation_moves=vec![FormationMove{arrival_heading:None,unit_ids:order.ids.clone(),to_cell_id:pack_id(6,1)}];
    sim.move_formations(&mut Vec::new());
    assert_eq!(before,spacings(&sim.units,&[order]));
    assert!(sim.units.iter().flat_map(Unit::occupied_cells).all(|p|sim.grid.in_bounds(&p)));
}
