import fs from "node:fs";
import ts from "typescript";
import assert from "node:assert/strict";

const compile=name=>ts.transpileModule(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=source=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const headingUrl=url(compile("ship-heading"));
const {headingYaw}=await import(headingUrl);
const spatialUrl=url(compile("spatial"));
const {hullCentre}=await import(spatialUrl);
const {buildMovementTracks,movementDuration,observableMovementDuration,movementStepDuration,sampleMovement,sampleShipMotion,playbackContactVisible,completedRouteSteps,coverageChanges,MOVE_STEP_MS}=await import(url(compile("movement-playback").replace('"./ship-heading"',JSON.stringify(headingUrl)).replace('"./spatial"',JSON.stringify(spatialUrl))));
const cell=(q,r)=>({id:q+","+r,q,r});
const near=(a,b,tolerance=1e-8)=>assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);
const a=cell(0,0),b=cell(0,-1),c=cell(1,-2);
const ship={id:1,team_id:0,hp:10,pos:a,heading:"south_east"};
const first={type:"unit_moved",unit_id:1,from:a,to:b,from_heading:"south_east",to_heading:"south_west"};
const second={type:"unit_moved",unit_id:1,from:b,to:c,from_heading:"south_west",to_heading:"south_east"};
const all=new Set([a.id,b.id,c.id]);
const [track]=buildMovementTracks([first,{type:"attack"},second],[ship],all,all);
assert.equal(movementDuration([track]),2*MOVE_STEP_MS);
assert.deepEqual(sampleMovement(track,0),{q:0,r:0,yaw:headingYaw(ship.heading)});
assert.deepEqual(sampleMovement(track,MOVE_STEP_MS),{q:0,r:-1,yaw:headingYaw("south_west")});
assert.deepEqual(sampleMovement(track,2*MOVE_STEP_MS),{q:1,r:-2,yaw:headingYaw("south_east")});
const mid=sampleMovement(track,MOVE_STEP_MS/2);
assert.ok(mid.r<0&&mid.r>-1);
assert.ok(Number.isFinite(mid.yaw));
assert.deepEqual(sampleMovement(track,0,0),sampleMovement(track,2*MOVE_STEP_MS));
// Cruise interpolation has a constant linear velocity across adjacent turns.
const straight={...first,to:cell(1,0),to_heading:first.from_heading};
const next={...straight,from:straight.to,to:cell(2,0)};
const t1={unitId:1,steps:[straight]},t2={unitId:1,steps:[next]};
near(sampleMovement(t1,MOVE_STEP_MS/4,MOVE_STEP_MS,true).q,.25);
near(sampleMovement(t1,MOVE_STEP_MS/4).q,.15625);
assert.equal(sampleMovement(t1,MOVE_STEP_MS,MOVE_STEP_MS,true).q,sampleMovement(t2,0,MOVE_STEP_MS,true).q);
near(sampleMovement(t1,MOVE_STEP_MS*.75,MOVE_STEP_MS,true).q,.75);
near(sampleMovement(t2,MOVE_STEP_MS*.25,MOVE_STEP_MS,true).q,1.25);
const planned={unitIds:[1],route:{origin:a,movement_range:2,legs:[{target:c,steps:[{cell:b},{cell:c}]}]}};
assert.equal(completedRouteSteps(planned,[track],MOVE_STEP_MS-1),0);
assert.equal(completedRouteSteps(planned,[track],MOVE_STEP_MS),1);
assert.equal(completedRouteSteps(planned,[track],2*MOVE_STEP_MS),2);
assert.equal(completedRouteSteps(planned,[t1],2*MOVE_STEP_MS),0);
assert.equal(completedRouteSteps({...planned,unitIds:[1,2]},[track],2*MOVE_STEP_MS),0);
assert.equal(buildMovementTracks([second],[ship],all,all).length,0);
assert.equal(buildMovementTracks([],[ship],all,all).length,0);
const enemy={...ship,team_id:1};
assert.equal(buildMovementTracks([first,second],[enemy],all,all).length,1);
assert.equal(buildMovementTracks([first,second],[enemy],all,new Set([a.id,b.id])).length,1);
assert.equal(buildMovementTracks([first,second],[enemy],new Set([a.id,c.id]),all).length,1);
assert.equal(buildMovementTracks([first,second],[enemy],new Set([c.id]),new Set([c.id])).length,1);
assert.equal(buildMovementTracks([first,second],[enemy],new Set([b.id]),new Set([b.id])).length,1);
// A stationary contact is revealed by a moving observer, and a moving contact
// is revealed by a stationary observer. Both use the same playback clock.
const sensor={...ship,visible_radius:1};
const arrival={...enemy,id:2,pos:cell(3,0),heading:"east"};
const route={...first,from:a,to:cell(3,0),from_heading:"east",to_heading:"east"};
const approach={unitId:1,steps:[route]};
assert.equal(playbackContactVisible(arrival,[sensor],[approach],0,MOVE_STEP_MS,true,false),false);
assert.equal(playbackContactVisible(arrival,[sensor],[approach],MOVE_STEP_MS*.75,MOVE_STEP_MS,true,false),true);
const incoming={unitId:2,steps:[{...route,unit_id:2,from:arrival.pos,to:a}]};
assert.equal(playbackContactVisible(arrival,[sensor],[incoming],0,MOVE_STEP_MS,true,false),false);
assert.equal(playbackContactVisible(arrival,[sensor],[incoming],MOVE_STEP_MS*.75,MOVE_STEP_MS,true,false),true);
assert.equal(playbackContactVisible(arrival,[sensor],[incoming],0,0,true,false),true);
const outgoing={unitId:2,steps:[{...route,unit_id:2}]};
const departing={...arrival,pos:a};
assert.equal(playbackContactVisible(departing,[sensor],[outgoing],0,MOVE_STEP_MS,true,false),true);
assert.equal(playbackContactVisible(departing,[sensor],[outgoing],MOVE_STEP_MS,MOVE_STEP_MS,true,false),false);
assert.equal(playbackContactVisible(departing,[sensor],[approach],MOVE_STEP_MS,MOVE_STEP_MS,true,false),false);
// Hidden movement must not extend the presentation clock.
const distant={...arrival,pos:cell(30,0)};
const distantTrack={unitId:2,archetype:"dreadnaught",steps:[{...route,unit_id:2,from:distant.pos,to:cell(35,0)}]};
const durationFor=(tracks,units,reveal=false,step=MOVE_STEP_MS)=>observableMovementDuration(tracks,units,step,true,false,reveal);
assert.ok(movementDuration([distantTrack])>movementDuration([approach]));
assert.equal(durationFor([approach,distantTrack],[sensor,distant]),movementDuration([approach]));
assert.equal(durationFor([distantTrack],[sensor,distant]),0);
assert.equal(durationFor([distantTrack],[sensor,distant],true),movementDuration([distantTrack]));
assert.equal(durationFor([incoming],[sensor,arrival]),movementDuration([incoming]));
assert.ok(durationFor([outgoing],[sensor,departing])>0);
assert.ok(durationFor([outgoing],[sensor,departing])<movementDuration([outgoing]));
assert.equal(durationFor([incoming],[sensor,arrival],false,0),0);
assert.deepEqual(coverageChanges(new Set([a.id,b.id]),new Set([b.id,c.id])),{common:new Set([b.id]),leaving:new Set([a.id]),entering:new Set([c.id])});
export function verifyMovementPlayback(previous,resolved,before,after,scout){
 const tracks=buildMovementTracks(resolved.events,previous.units,before,after);
 const track=tracks.find(t=>t.unitId===scout.id);
 assert.ok(track);
 const start=sampleMovement(track,0);
 assert.deepEqual(start,{q:scout.pos.q,r:scout.pos.r,yaw:headingYaw(scout.heading)});
 for(const t of tracks){
  const unit=resolved.units.find(u=>u.id===t.unitId);
  const end=sampleMovement(t,movementDuration(tracks));
  assert.deepEqual(end,{...hullCentre(unit.pos,unit.hull_dimensions?.length??1,headingYaw(unit.heading)),yaw:headingYaw(unit.heading)});
 }
 const changes=coverageChanges(before,after);
 assert.deepEqual(new Set([...changes.common,...changes.leaving]),before);
 assert.deepEqual(new Set([...changes.common,...changes.entering]),after);
 console.log("Movement playback reconciles with canonical WASM snapshot and coverage");
}
console.log("Movement interpolation, wraparound, visibility and reduced motion checks passed");

// Movement profiles are visual archetype settings, not occupancy rules.
const [large]=buildMovementTracks([first],[{...ship,archetype:"dreadnaught",occupied_cells:[a,b,c]}],all,all);
const [small]=buildMovementTracks([first],[{...ship,archetype:"scout"}],all,all);
assert.equal(large.archetype,"dreadnaught");
assert.equal(small.archetype,"scout");
const earlyLarge=sampleMovement(large,MOVE_STEP_MS*.2);
const earlySmall=sampleMovement(small,MOVE_STEP_MS*.2);
assert.ok(earlyLarge.r!==0||earlyLarge.q!==0,"no rotation-only pause");
assert.notDeepEqual(earlyLarge,earlySmall,"archetypes have different animation curves");
assert.notEqual(earlySmall.yaw,earlyLarge.yaw,"class-specific flight orientation");
assert.ok(movementDuration([large])>movementDuration([small]));
assert.deepEqual(sampleMovement(large,movementDuration([large])),sampleMovement(small,movementDuration([small])));

// Formation members arrive independently on their own clocks. Pivot metadata
// is for route retirement only.
const pivotFrom=cell(0,0),pivotTo=cell(1,-1);
const motion={pivot_from:pivotFrom,pivot_to:pivotTo,aligned_heading:"east",assemble:true};
const leader={type:"unit_moved",unit_id:1,from:pivotFrom,to:pivotTo,from_heading:"east",to_heading:"south_east",formation_motion:motion};
const wing={...leader,unit_id:2,from:cell(0,2),to:cell(3,-1),from_heading:"west"};
const bodyTracks=[leader,wing].map((s,i)=>({unitId:s.unit_id,steps:[s],archetype:i?"scout":"dreadnaught"}));
const bodyDuration=movementDuration(bodyTracks);
const at=f=>bodyTracks.map(t=>sampleMovement(t,f*bodyDuration));
const [leadEarly,wingEarly]=at(.2);
assert.ok(leadEarly.q!==0||leadEarly.r!==0,"leader must move during the turn");
assert.ok(wingEarly.q!==0||wingEarly.r!==2,"wing must move during the turn");
assert.notEqual(leadEarly.yaw,headingYaw(leader.from_heading));
assert.notEqual(wingEarly.yaw,headingYaw(wing.from_heading));
assert.deepEqual(at(1),[leader,wing].map(s=>({q:s.to.q,r:s.to.r,yaw:headingYaw(s.to_heading)})));
const bodyPlan={unitIds:[1,2],route:{origin:pivotFrom,movement_range:1,legs:[{target:pivotTo,steps:[{cell:pivotTo}]}]}};
assert.equal(completedRouteSteps(bodyPlan,bodyTracks,bodyDuration-1),0);
assert.equal(completedRouteSteps(bodyPlan,bodyTracks,bodyDuration),1);
assert.equal(completedRouteSteps(bodyPlan,[bodyTracks[0],{unitId:2,steps:[{...wing,formation_motion:{...motion,pivot_to:cell(0,1)}} ]}],bodyDuration),0);

// No velocity discontinuity or forced stop at an intermediate waypoint.
// A finite difference in axial space suffices: the world transform is linear.
for(const archetype of ["scout","dreadnaught"])for(const cruising of [true,false]){
 const multi={unitId:1,steps:[first,{...second,to:cell(2,-3)}],archetype};
 const dt=.001, boundary=movementStepDuration(multi,0);
 const left=sampleMovement(multi,boundary-dt,MOVE_STEP_MS,cruising);
 const centre=sampleMovement(multi,boundary,MOVE_STEP_MS,cruising);
 const right=sampleMovement(multi,boundary+dt,MOVE_STEP_MS,cruising);
 const velocityBefore=[(centre.q-left.q)/dt,(centre.r-left.r)/dt];
 const velocityAfter=[(right.q-centre.q)/dt,(right.r-centre.r)/dt];
 assert.ok(Math.hypot(...velocityBefore)>.001);
 velocityBefore.forEach((v,i)=>near(v,velocityAfter[i],1e-6));
 for(const f of [.999,1.001]){
   const p=sampleMovement(multi,f*boundary);
   near(Math.cos(p.yaw-centre.yaw),1,1e-5);
 }
}

// Every resolved heading pair and both profiles remain finite and reach the
// exact canonical endpoint, including a half turn and an in-place turn.
const headings=["north_east","east","south_east","south_west","west","north_west"];
const dirs=[[0,1],[1,0],[1,-1],[0,-1],[-1,0],[-1,1]];
for(let from=0;from<6;from++)for(let to=0;to<6;to++){
 const origin=cell(2,-3),target=cell(origin.q+dirs[to][0],origin.r+dirs[to][1]);
 const step={...leader,from:origin,to:target,from_heading:headings[from],to_heading:headings[to]};
 for(const archetype of ["scout","dreadnaught"])for(const end of [target,origin]){
   const track={unitId:1,steps:[{...step,to:end}],archetype};
   const duration=movementDuration([track]);
   let previous;
   for(let i=0;i<=100;i++){
     const p=sampleMovement(track,i*duration/100);
     assert.ok([p.q,p.r,p.yaw].every(Number.isFinite));
     // Compare physical attitude, not Euler yaw at the vertical pitch pole.
     const m=sampleShipMotion(track,i*duration/100);
     const cy=Math.cos(m.yaw/2),sy=Math.sin(m.yaw/2);
     const cp=Math.cos(m.pitch/2),sp=Math.sin(m.pitch/2);
     const cr=Math.cos(m.roll/2),sr=Math.sin(m.roll/2);
     const attitude=[cy*sp*cr+sy*cp*sr,sy*cp*cr-cy*sp*sr,cy*cp*sr-sy*sp*cr,cy*cp*cr+sy*sp*sr];
     if(previous){
       const dot=Math.abs(attitude.reduce((sum,v,j)=>sum+v*previous[j],0));
       assert.ok(2*Math.acos(Math.min(1,dot))<.35,"continuous physical orientation");
     }
     previous=attitude;
     if(end===origin){near(p.q,origin.q);near(p.r,origin.r);}
   }
   assert.deepEqual(sampleMovement(track,duration),{q:end.q,r:end.r,yaw:headingYaw(headings[to])});
 }
}
console.log("Independent curves, archetype profiles, continuous waypoint velocity and canonical arrivals passed");

// Outside dreadnaughts have more time in proportion to their actual chord.
const outerDread={...bodyTracks[1],archetype:"dreadnaught"};
assert.ok(movementDuration([outerDread])>movementDuration([bodyTracks[0]])*2);
const mixed=[bodyTracks[0],outerDread],mixedDuration=movementDuration(mixed);
assert.equal(completedRouteSteps(bodyPlan,mixed,movementDuration([bodyTracks[0]])),0);
assert.equal(completedRouteSteps(bodyPlan,mixed,mixedDuration),1);
assert.deepEqual(sampleShipMotion(outerDread,mixedDuration),{q:wing.to.q,r:wing.to.r,yaw:headingYaw(wing.to_heading),height:0,pitch:0,roll:0});

// Both ships stay level in the navigation plane throughout their flight.
// Class-specific banking is retained, with exact canonical arrivals.
const scoutTrack=bodyTracks[1];
const scoutTime=movementDuration([scoutTrack]),heavyTime=movementDuration([outerDread]);
for(const [track,duration,maxBank] of [[scoutTrack,scoutTime,.55],[outerDread,heavyTime,.28]]){
 for(let i=0;i<=200;i++){
   const p=sampleShipMotion(track,duration*i/200);
   assert.equal(p.height,0);
   assert.equal(p.pitch,0);
   assert.ok(Math.abs(p.roll)<=maxBank);
 }
}
assert.deepEqual(sampleShipMotion(scoutTrack,scoutTime),{q:wing.to.q,r:wing.to.r,yaw:headingYaw(wing.to_heading),height:0,pitch:0,roll:0});
assert.deepEqual(sampleShipMotion(scoutTrack,0,0),sampleShipMotion(scoutTrack,scoutTime));
console.log("Class-specific travel time, banking and planar flight passed");

// A formation scout does not chase intermediate orbital positions, reverse
// its yaw or restart a roll at each hex. One animation reaches the final berth.
const zig={...scoutTrack,steps:[
 {...wing,from:cell(0,0),to:cell(0,3),from_heading:"east",to_heading:"north_west"},
 {...wing,from:cell(0,3),to:cell(2,0),from_heading:"north_west",to_heading:"south_east"}
]};
const zigTime=movementDuration([zig]);
const intermediate=sampleShipMotion(zig,movementStepDuration(zig,0));
assert.ok(intermediate.r<1,"scout must not chase orbital waypoint");
let previous=null;
for(let i=0;i<=200;i++){
 const p=sampleShipMotion(zig,zigTime*i/200);
 if(previous){
   const yawChange=Math.atan2(Math.sin(p.yaw-previous.yaw),Math.cos(p.yaw-previous.yaw));
   assert.ok(Math.abs(yawChange)<.2,"heading must not jump between frames");
 }
 assert.ok(Math.abs(p.roll)<=.55);
 assert.equal(p.height,0);
 assert.equal(p.pitch,0);
 previous=p;
}
assert.deepEqual(sampleShipMotion(zig,zigTime),{q:2,r:0,yaw:headingYaw("south_east"),height:0,pitch:0,roll:0});
console.log("Formation scout flies one bounded continuous arc to its final berth");

// Measure the rendered flight itself, not just its endpoints. A 90-degree
// approach must bow away from its chord, face the instantaneous tangent and
// bank with the signed curvature. Both classes use the same geometric rule.
const xy=p=>[Math.sqrt(3)*(p.q+p.r/2),1.5*p.r];
for(const archetype of ["scout","dreadnaught"]){
 const arc={unitId:1,archetype,hullLength:archetype==="dreadnaught"?2:1,steps:[{...leader,from:cell(0,0),to:cell(3,0),from_heading:"north_east",to_heading:"east"}]};
 const duration=movementDuration([arc]),sample=f=>sampleShipMotion(arc,duration*f);
 const p=sample(.4),left=xy(sample(.399)),right=xy(sample(.401));
 const dx=right[0]-left[0],dz=right[1]-left[1];
 assert.ok(Math.abs(xy(p)[1])>.45,"visible lateral arc instead of a straight chord");
 near(Math.cos(p.yaw-Math.atan2(dx,dz)),1,1e-5);
 assert.ok(Math.abs(p.roll)>.05,"actual curve produces bank");
 const centre=xy(p),before=[centre[0]-left[0],centre[1]-left[1]],after=[right[0]-centre[0],right[1]-centre[1]];
 const turn=before[1]*after[0]-before[0]*after[1];
 assert.ok(p.roll*turn<0,"bank into the actual turn");
 const straight={...arc,steps:[{...arc.steps[0],from_heading:"east"}]};
 near(sampleShipMotion(straight,movementDuration([straight])*.5).roll,0);
}
console.log("Visible flight arcs, tangent-facing orientation and curvature-driven bank passed");

// Fast members of a real formation stretch their animation across the slow
// member's travel time, instead of sitting still at the destination.
const slow={...leader,unit_id:1,from:cell(0,2),to:cell(3,-1)};
const fast={...leader,unit_id:2,from:pivotFrom,to:pivotTo};
const unrelated={...first,unit_id:3};
const ships=[
 {...ship,id:1,pos:slow.from,heading:slow.from_heading,archetype:"dreadnaught"},
 {...ship,id:2,pos:fast.from,heading:fast.from_heading,archetype:"scout"},
 {...ship,id:3,pos:unrelated.from,heading:unrelated.from_heading,archetype:"scout"}
];
const matched=buildMovementTracks([slow,fast,unrelated],ships,all,all);
const [heavyTrack,fastTrack,soloTrack]=matched;
const heavyNatural=movementDuration([{unitId:1,steps:[slow],archetype:"dreadnaught"}]);
const fastNatural=movementDuration([{unitId:2,steps:[fast],archetype:"scout"}]);
near(movementDuration([heavyTrack]),heavyNatural);
near(movementDuration([fastTrack]),heavyNatural);
near(movementDuration([soloTrack]),fastNatural);
assert.ok(fastNatural<heavyNatural);
const before=sampleMovement(fastTrack,heavyNatural*.9),after=sampleMovement(fastTrack,heavyNatural*.95);
assert.notDeepEqual(before,after,"scout still moving rather than waiting");
assert.notDeepEqual(after,{q:fast.to.q,r:fast.to.r,yaw:headingYaw(fast.to_heading)});
assert.deepEqual(sampleMovement(fastTrack,heavyNatural),{q:fast.to.q,r:fast.to.r,yaw:headingYaw(fast.to_heading)});
console.log("Formation members pace to the slowest visual manoeuvre without idle time");

// The real two-cell hull uses its physical centre as the playback position.
// Opposite headings use the same two cells, so the physical centre is
// stationary for a fixed-reference half turn.
const turn={...first,from:a,to:a,from_heading:"east",to_heading:"west"};
const [turnTrack]=buildMovementTracks([turn],[{...ship,heading:"east",archetype:"dreadnaught",hull_dimensions:{length:2}}],all,all);
assert.equal(turnTrack.hullLength,2);
const turnDuration=movementDuration([turnTrack]);
const start=sampleShipMotion(turnTrack,0),finish=sampleShipMotion(turnTrack,turnDuration);
near(start.q,.5);near(start.r,0);near(finish.q,.5);near(finish.r,0);
for(let i=0;i<=100;i++){
 const p=sampleShipMotion(turnTrack,turnDuration*i/100);
 near(p.q,.5);near(p.r,0);
 assert.ok(p.height>=0);
}
assert.ok(sampleShipMotion(turnTrack,turnDuration*.32).height>.5);
near(sampleShipMotion(turnTrack,turnDuration*.48).roll,Math.PI);
// All real hull endpoint combinations reconcile exactly with the idle renderer.
for(const from of headings)for(const to of headings)for(const end of [a,cell(2,-1)]){
 const turn={...leader,from:a,to:end,from_heading:from,to_heading:to};
 const track={unitId:1,steps:[turn],archetype:"dreadnaught",hullLength:2};
 const duration=movementDuration([track]);
 const p=sampleShipMotion(track,0),q=sampleShipMotion(track,duration);
 assert.deepEqual(p,{...hullCentre(a,2,headingYaw(from)),yaw:headingYaw(from),height:0,pitch:0,roll:0});
 assert.deepEqual(q,{...hullCentre(end,2,headingYaw(to)),yaw:headingYaw(to),height:0,pitch:0,roll:0});
}
console.log("Two-cell hull centre travels independently of reference-cell yaw");

// Reversing direction must not oversteer or unwind. The previous tangent
// blend travelled almost a full revolution for a requested half turn.
for(let i=0;i<6;i++)for(const [dq,dr] of [...dirs,[0,0]])for(const archetype of ["scout","dreadnaught"]){
 const from=cell(0,0),to=cell(dq,dr);
 const track={unitId:1,archetype,hullLength:archetype==="dreadnaught"?2:1,
   steps:[{...leader,from,to,from_heading:headings[i],to_heading:headings[(i+3)%6]}]};
 const duration=movementDuration([track]);
 const start=sampleShipMotion(track,0),end=sampleShipMotion(track,duration);
 for(let j=1;j<=200;j++){
   const p=sampleShipMotion(track,duration*j/200);
   assert.ok([p.pitch,p.roll,p.yaw,p.height].every(Number.isFinite));
   near((p.q-start.q)*(end.r-start.r)-(p.r-start.r)*(end.q-start.q),0);
 }
 near(end.yaw,headingYaw(headings[(i+3)%6]));
 near(end.height,0);near(end.pitch,0);near(end.roll,0);
}
for(const archetype of ["scout","dreadnaught"]){
 const track={unitId:1,archetype,hullLength:archetype==="dreadnaught"?2:1,
    steps:[{...leader,from:a,to:cell(-1,0),from_heading:"east",to_heading:"west"}]};
 const duration=movementDuration([track]),mid=sampleShipMotion(track,duration/2);
 near(mid.r,0);
 assert.ok(mid.height>0,"reversal climbs above the navigation plane");
}
console.log("180-degree reversals use straight translation and vertical recovery");

// Every opposing heading pair keeps its centre fixed, even when translating.
for(let i=0;i<6;i++){
 const from=headings[i],to=headings[(i+3)%6];
 const stationary=hullCentre(a,2,headingYaw(from));
 const reversed=hullCentre(a,2,headingYaw(to));
 near(stationary.q,reversed.q);near(stationary.r,reversed.r);
 const end=cell(...dirs[(i+3)%6]);
 const track={unitId:1,archetype:"dreadnaught",hullLength:2,
   steps:[{...leader,from:a,to:end,from_heading:from,to_heading:to}]};
 const duration=movementDuration([track]);
 const first=sampleShipMotion(track,0),last=sampleShipMotion(track,duration);
 near(last.q-first.q,end.q);near(last.r-first.r,end.r);
}
console.log("Opposing headings preserve two-cell hull centre and translation distance");

// A genuine corner should retain bank through the shared waypoint rather
// than level out and immediately roll back into the same turn.
for(const archetype of ["scout","dreadnaught"]){
 const start=cell(0,0),join=cell(1,0),end=cell(2,-1);
 const multi={unitId:1,archetype,steps:[
   {...first,from:start,to:join,from_heading:"east",to_heading:"east"},
   {...second,from:join,to:end,from_heading:"east",to_heading:"east"}
 ]};
 const boundary=movementStepDuration(multi,0),duration=movementDuration([multi]);
 const roll=t=>sampleShipMotion(multi,t).roll;
 near(roll(0),0);
 near(roll(duration),0);
 assert.ok(Math.abs(roll(boundary))>.01,"retain bank through a genuine corner");
 near(roll(boundary-.01),roll(boundary+.01),.001);
 const limit=archetype==="scout"?.25:.12;
 for(let i=0;i<=200;i++)assert.ok(Math.abs(roll(duration*i/200))<=limit+1e-8);
}
console.log("Banking remains continuous through a genuine corner");


 // Opposite formation berths must orbit, not cross at the midpoint.
 const reversalMotion={pivot_from:cell(0,0),pivot_to:cell(-1,0),aligned_heading:"east",assemble:false};
 const reversalEvents=[
  {...leader,unit_id:1,from:cell(0,2),to:cell(-1,-2),from_heading:"east",to_heading:"west",formation_motion:reversalMotion},
  {...leader,unit_id:2,from:cell(0,-2),to:cell(-1,2),from_heading:"east",to_heading:"west",formation_motion:reversalMotion}
 ];
 const reversalTracks=buildMovementTracks(reversalEvents,reversalEvents.map((e,i)=>({...ship,id:e.unit_id,pos:e.from,heading:e.from_heading,archetype:i?"scout":"dreadnaught",hull_dimensions:{length:1}})));
 assert.equal(reversalTracks.length,2);
 const reversalTime=movementDuration(reversalTracks);
 near(movementDuration([reversalTracks[0]]),movementDuration([reversalTracks[1]]));
 const separation=t=>{
  const [a,b]=reversalTracks.map(track=>sampleShipMotion(track,t));
  near(a.pitch,0);near(b.pitch,0);near(a.roll,0);near(b.roll,0);
  near(a.height,0);near(b.height,0);near(Math.cos(a.yaw-b.yaw),1);
  const p=xy(a),q=xy(b);
  return Math.hypot(p[0]-q[0],p[1]-q[1]);
 };
 const initialSeparation=separation(0);
 for(let i=0;i<=200;i++)near(separation(reversalTime*i/200),initialSeparation);
 for(const [i,track] of reversalTracks.entries()){
  const end=reversalEvents[i];
  assert.deepEqual(sampleShipMotion(track,reversalTime),{q:end.to.q,r:end.to.r,yaw:headingYaw(end.to_heading),height:0,pitch:0,roll:0});
 }
 console.log("Aligned mixed formation reversal preserves berth separation and planar attitude");
