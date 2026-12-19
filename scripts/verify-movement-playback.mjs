import fs from "node:fs";
import ts from "typescript";
import assert from "node:assert/strict";

const compile=name=>ts.transpileModule(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=source=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const headingUrl=url(compile("ship-heading"));
const {headingYaw}=await import(headingUrl);
const {buildMovementTracks,movementDuration,sampleMovement,completedRouteSteps,coverageChanges,MOVE_STEP_MS}=await import(url(compile("movement-playback").replace('"./ship-heading"',JSON.stringify(headingUrl))));
const cell=(q,r)=>({id:q+","+r,q,r});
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
assert.equal(mid.r,-0.5);
assert.ok(Math.abs(Math.abs(mid.yaw)-Math.PI)<1e-10);
assert.deepEqual(sampleMovement(track,0,0),sampleMovement(track,2*MOVE_STEP_MS));
// Cruise interpolation has a constant linear velocity across adjacent turns.
const straight={...first,to:cell(1,0),to_heading:first.from_heading};
const next={...straight,from:straight.to,to:cell(2,0)};
const t1={unitId:1,steps:[straight]},t2={unitId:1,steps:[next]};
assert.equal(sampleMovement(t1,MOVE_STEP_MS/4,MOVE_STEP_MS,true).q,.25);
assert.equal(sampleMovement(t1,MOVE_STEP_MS/4).q,.15625);
assert.equal(sampleMovement(t1,MOVE_STEP_MS,MOVE_STEP_MS,true).q,sampleMovement(t2,0,MOVE_STEP_MS,true).q);
assert.equal(sampleMovement(t1,MOVE_STEP_MS*.75,MOVE_STEP_MS,true).q,.75);
assert.equal(sampleMovement(t2,MOVE_STEP_MS*.25,MOVE_STEP_MS,true).q,1.25);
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

const [large]=buildMovementTracks([first],[{...ship,occupied_cells:[a,b,c]}],all,all);
assert.ok(large.extended);
const turning=sampleMovement(large,MOVE_STEP_MS*.2,MOVE_STEP_MS,true);
assert.equal(turning.q,a.q);assert.equal(turning.r,a.r);
const departed=sampleMovement(large,MOVE_STEP_MS*.7,MOVE_STEP_MS,true);
assert.ok(Math.abs(departed.r+.5)<1e-10);
assert.ok(Math.abs(Math.cos(departed.yaw)-Math.cos(headingYaw(first.to_heading)))<1e-10);
assert.deepEqual(sampleMovement(large,MOVE_STEP_MS),{q:b.q,r:b.r,yaw:headingYaw(first.to_heading)});

 // Formation members share the same timed translation, even when one is a
 // scout or already facing forward. A destination pivot starts after travel.
 for(const after of [false,true]){
   const leader={...first,formation_turn_after_move:after};
   const wing={...leader,unit_id:2,from:cell(2,0),to:cell(2,-1),from_heading:leader.to_heading};
   const leadTrack={unitId:1,steps:[leader],extended:true};
   const wingTrack={unitId:2,steps:[wing]};
   for(let i=0;i<=20;i++){
     const [a,b]=[leadTrack,wingTrack].map(t=>sampleMovement(t,MOVE_STEP_MS*i/20));
     assert.ok(Math.abs(b.q-a.q-2)<1e-9);
     assert.ok(Math.abs(b.r-a.r)<1e-9);
   }
   const mid=sampleMovement(leadTrack,MOVE_STEP_MS*.3);
   if(after){assert.ok(mid.r<0);assert.ok(Math.abs(mid.yaw-headingYaw(first.from_heading))<1e-9);}
   else{assert.equal(mid.r,0);}
 }
 console.log("Shared formation phase timing preserves relative positions");

// Follow the canonical common pose, not the individual displacement chords.
// East -> south_east rotates axial (q,r) to (q+r,-q).
const pivotFrom=cell(0,0),pivotTo=cell(1,-1);
const motion={pivot_from:pivotFrom,pivot_to:pivotTo,aligned_heading:"east",assemble:true};
const leader={type:"unit_moved",unit_id:1,from:pivotFrom,to:pivotTo,from_heading:"east",to_heading:"south_east",formation_motion:motion};
const wing={...leader,unit_id:2,from:cell(0,2),to:cell(3,-1),from_heading:"west"};
const bodyTracks=[leader,wing].map(s=>({unitId:s.unit_id,steps:[s]}));
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
const at=f=>bodyTracks.map(t=>sampleMovement(t,f*MOVE_STEP_MS));
const distanceSquared=([a,b])=>{const q=b.q-a.q,r=b.r-a.r;return q*q+q*r+r*r;};
const [leadAlign,wingAlign]=at(.125);
near(leadAlign.q,0);near(wingAlign.r,2);
assert.notEqual(wingAlign.yaw,headingYaw("east"));
for(let i=0;i<=100;i++){
 const f=i/100, poses=at(f);
 near(distanceSquared(poses),4);
 if(f>=.25)near(Math.cos(poses[0].yaw-poses[1].yaw),1);
}
const [leadOrbit,wingOrbit]=at(.425);
near(leadOrbit.q,0);near(leadOrbit.r,0);
assert.ok(wingOrbit.q>0&&wingOrbit.r>0,"wing must orbit, not translate");
const [leadTravel,wingTravel]=at(.8);
near(wingTravel.q-leadTravel.q,2);near(wingTravel.r-leadTravel.r,0);
assert.deepEqual(at(1),[leader,wing].map(s=>({q:s.to.q,r:s.to.r,yaw:headingYaw(s.to_heading)})));
const bodyPlan={unitIds:[1,2],route:{origin:pivotFrom,movement_range:1,legs:[{target:pivotTo,steps:[{cell:pivotTo}]}]}};
assert.equal(completedRouteSteps(bodyPlan,bodyTracks,MOVE_STEP_MS),1);
assert.equal(completedRouteSteps(bodyPlan,[bodyTracks[0],{unitId:2,steps:[{...wing,formation_motion:{...motion,pivot_to:cell(0,1)}}]}],MOVE_STEP_MS),0);

// An already aligned, straight formation step cruises from the first frame.
const straightBody={...leader,from:pivotTo,to:cell(2,-2),from_heading:"south_east",formation_motion:{pivot_from:pivotTo,pivot_to:cell(2,-2),aligned_heading:"south_east",assemble:false}};
near(sampleMovement({unitId:1,steps:[straightBody]},MOVE_STEP_MS/4,MOVE_STEP_MS,true).q,1.25);

// Check every canonical heading pair, including the clockwise 180° tie.
const headings=["north_east","east","south_east","south_west","west","north_west"];
const dirs=[[0,1],[1,0],[1,-1],[0,-1],[-1,0],[-1,1]];
for(let from=0;from<6;from++)for(let to=0;to<6;to++){
 const origin=cell(2,-3),target=cell(origin.q+dirs[to][0],origin.r+dirs[to][1]);
 let q=1,r=2;for(let n=0;n<(to-from+6)%6;n++)[q,r]=[q+r,-q];
 const fm={pivot_from:origin,pivot_to:target,aligned_heading:headings[from],assemble:false};
 const l={...leader,from:origin,to:target,from_heading:headings[from],to_heading:headings[to],formation_motion:fm};
 const w={...l,unit_id:2,from:cell(origin.q+1,origin.r+2),to:cell(target.q+q,target.r+r)};
 const tracks=[l,w].map(s=>({unitId:s.unit_id,steps:[s]}));
 for(let i=0;i<=100;i++){
   const p=tracks.map(t=>sampleMovement(t,i*MOVE_STEP_MS/100));
   near(distanceSquared(p),7);
   near(Math.cos(p[0].yaw-p[1].yaw),1);
 }
 // Both sides of the rotation/translation boundary must agree.
 if(from!==to){
   const p=sampleMovement(tracks[1],MOVE_STEP_MS*.4-1e-5);
   near(p.q,origin.q+q);near(p.r,origin.r+r);
 }
}
console.log("Canonical assembly, shared pivot orbit, rigid spacing and route retirement passed");
