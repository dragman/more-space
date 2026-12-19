import fs from "node:fs";
import ts from "typescript";
import assert from "node:assert/strict";

const compile=name=>ts.transpileModule(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=source=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const headingUrl=url(compile("ship-heading"));
const {headingYaw}=await import(headingUrl);
const {buildMovementTracks,movementDuration,movementStepDuration,sampleMovement,sampleShipMotion,completedRouteSteps,coverageChanges,MOVE_STEP_MS}=await import(url(compile("movement-playback").replace('"./ship-heading"',JSON.stringify(headingUrl))));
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
assert.equal(buildMovementTracks([first,second],[enemy],all,new Set([a.id,b.id])).length,0);
assert.equal(buildMovementTracks([first,second],[enemy],new Set([a.id,c.id]),all).length,0);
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
  assert.deepEqual(end,{q:unit.pos.q,r:unit.pos.r,yaw:headingYaw(unit.heading)});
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
assert.ok(Math.abs(earlySmall.yaw-headingYaw(first.from_heading))>Math.abs(earlyLarge.yaw-headingYaw(first.from_heading)),"scout reorients faster");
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
   for(let i=0;i<=100;i++){
     const p=sampleMovement(track,i*duration/100);
     assert.ok([p.q,p.r,p.yaw].every(Number.isFinite));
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

// The scout climbs above and dips below the plane; the heavy ship banks
// much less. Both return to the exact, level, canonical resolved pose.
const scoutTrack=bodyTracks[1];
const scoutTime=movementDuration([scoutTrack]),heavyTime=movementDuration([outerDread]);
const up=sampleShipMotion(scoutTrack,scoutTime*.25),down=sampleShipMotion(scoutTrack,scoutTime*.75);
const heavy=sampleShipMotion(outerDread,heavyTime*.25);
assert.ok(up.height>.15&&up.height<.3&&down.height<-.15&&down.height>-.3);
assert.ok(Math.abs(heavy.height)<.03&&Math.abs(heavy.roll)<.2);
assert.ok(Math.abs(sampleShipMotion(scoutTrack,scoutTime*.5).roll)<=.4);
assert.deepEqual(sampleShipMotion(scoutTrack,scoutTime),{q:wing.to.q,r:wing.to.r,yaw:headingYaw(wing.to_heading),height:0,pitch:0,roll:0});
assert.deepEqual(sampleShipMotion(scoutTrack,0,0),sampleShipMotion(scoutTrack,scoutTime));
console.log("Class-specific travel time, heavy banking and bounded scout vertical motion passed");

// A formation scout does not chase intermediate orbital positions, reverse
// its yaw or restart a roll at each hex. One animation reaches the final berth.
const zig={...scoutTrack,steps:[
 {...wing,from:cell(0,0),to:cell(0,3),from_heading:"east",to_heading:"north_west"},
 {...wing,from:cell(0,3),to:cell(2,0),from_heading:"north_west",to_heading:"south_east"}
]};
const zigTime=movementDuration([zig]);
const intermediate=sampleShipMotion(zig,movementStepDuration(zig,0));
assert.ok(intermediate.r<1,"scout must not chase orbital waypoint");
let previousQ=-Infinity,previousYaw=headingYaw("east"),heightCrossings=0,previousSign=0;
for(let i=0;i<=200;i++){
 const p=sampleShipMotion(zig,zigTime*i/200);
 assert.ok(p.q>=previousQ-1e-8,"no backtracking along the destination chord");
 assert.ok(p.yaw>=previousYaw-1e-8,"no intermediate heading reversal");
 assert.ok(Math.abs(p.roll)<=.4&&Math.abs(p.pitch)<=.24+1e-8);
 const sign=Math.abs(p.height)<1e-8?0:Math.sign(p.height);
 if(sign&&previousSign&&sign!==previousSign)heightCrossings++;
 if(sign)previousSign=sign;
 previousQ=p.q;previousYaw=p.yaw;
}
assert.equal(heightCrossings,1);
assert.deepEqual(sampleShipMotion(zig,zigTime),{q:2,r:0,yaw:headingYaw("south_east"),height:0,pitch:0,roll:0});
console.log("Formation scout flies one bounded continuous arc to its final berth");
