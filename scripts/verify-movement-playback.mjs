import fs from "node:fs";
import ts from "typescript";
import assert from "node:assert/strict";

const compile=name=>ts.transpileModule(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=source=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const headingUrl=url(compile("ship-heading"));
const {headingYaw}=await import(headingUrl);
const {buildMovementTracks,movementDuration,sampleMovement,coverageChanges,MOVE_STEP_MS}=await import(url(compile("movement-playback").replace('"./ship-heading"',JSON.stringify(headingUrl))));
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
