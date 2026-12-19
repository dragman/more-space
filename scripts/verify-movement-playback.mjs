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

 // Two ships turn about one pivot. Separation is constant throughout the
 // visual rotation, not merely at the canonical start and end points.
 const pivotFrom=cell(0,0),pivotTo=cell(1,-1);
 const wingFrom=cell(2,0),wingTo=cell(3,-3);
 const formation_from=pivotFrom,formation_to=pivotTo;
 const lead={type:"unit_moved",unit_id:1,from:pivotFrom,to:pivotTo,from_heading:"east",to_heading:"south_east",formation_from,formation_to,formation_aligned_heading:"east"};
 const wing={type:"unit_moved",unit_id:2,from:wingFrom,to:wingTo,from_heading:"north_east",to_heading:"south_east",formation_from,formation_to,formation_aligned_heading:"east"};
 const formationTracks=[{unitId:1,steps:[lead]},{unitId:2,steps:[wing]}];
 for(let i=0;i<=20;i++){
    const [a,b]=formationTracks.map(t=>sampleMovement(t,MOVE_STEP_MS*i/20));
    const q=b.q-a.q,r=b.r-a.r;
    assert.ok(Math.abs(q*q+q*r+r*r-4)<1e-9);
 }
 const alignedPoses=formationTracks.map(t=>sampleMovement(t,MOVE_STEP_MS*.25));
 assert.ok(Math.abs(alignedPoses[1].q-wingFrom.q)<1e-9);
 assert.ok(Math.abs(alignedPoses[1].r-wingFrom.r)<1e-9);
 assert.ok(Math.abs(alignedPoses[0].yaw-alignedPoses[1].yaw)<1e-9);
 for(let i=5;i<=20;i++){
    const [a,b]=formationTracks.map(t=>sampleMovement(t,MOVE_STEP_MS*i/20));
    assert.ok(Math.abs(Math.sin(a.yaw)-Math.sin(b.yaw))<1e-9);
    assert.ok(Math.abs(Math.cos(a.yaw)-Math.cos(b.yaw))<1e-9);
 }
 const formationPlan={unitIds:[1,2],route:{origin:pivotFrom,movement_range:1,legs:[{target:pivotTo,steps:[{cell:pivotTo}]}]}};
 assert.equal(completedRouteSteps(formationPlan,formationTracks,MOVE_STEP_MS),1);
 console.log("Rigid formation interpolation preserves spacing and retires the shared route");
