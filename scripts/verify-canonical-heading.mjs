import fs from "node:fs";
import ts from "typescript";
import assert from "node:assert/strict";
const source=fs.readFileSync(new URL("../www/ship-heading.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {headingYaw,modelScale,MODEL_SCALE}=await import("data:text/javascript;base64,"+Buffer.from(outputText).toString("base64"));
const directions={
 north_east:[0,1],east:[1,0],south_east:[1,-1],
 south_west:[0,-1],west:[-1,0],north_west:[-1,1],
};
for(const [heading,[q,r]] of Object.entries(directions)){
 const x=Math.sqrt(3)*(q+r/2),z=1.5*r;
 const yaw=headingYaw(heading);
 assert.ok(Math.abs(Math.sin(yaw)-x/Math.hypot(x,z))<1e-12);
 assert.ok(Math.abs(Math.cos(yaw)-z/Math.hypot(x,z))<1e-12);
}
assert.throws(()=>headingYaw(undefined),/Invalid canonical heading/);
export function verifyCanonicalHeading(previous,resolved){
 const poses=new Map(previous.units.map(u=>[u.id,{pos:u.pos,heading:u.heading}]));
 for(const pose of poses.values())assert.ok(Object.hasOwn(directions,pose.heading));
 for(const event of resolved.events){
   if(event.type==="unit_moved"){
     const pose=poses.get(event.unit_id);
     assert.ok(pose);
     assert.equal(event.from.id,pose.pos.id);
     assert.equal(event.from_heading,pose.heading);
     if(event.formation_from&&event.formation_to){
       const headings=Object.keys(directions);
       const n=(headings.indexOf(event.to_heading)-headings.indexOf(event.formation_aligned_heading??event.from_heading)+6)%6;
       let q=event.from.q-event.formation_from.q,r=event.from.r-event.formation_from.r;
       for(let i=0;i<n;i++)[q,r]=[q+r,-q];
       assert.equal(event.to.q,event.formation_to.q+q);
       assert.equal(event.to.r,event.formation_to.r+r);
       const dq=event.formation_to.q-event.formation_from.q,dr=event.formation_to.r-event.formation_from.r;
       assert.equal(Math.max(Math.abs(dq),Math.abs(dr),Math.abs(dq+dr)),1);
     }else{
       const [dq,dr]=directions[event.to_heading];
       assert.equal(event.to.q-event.from.q,dq);
       assert.equal(event.to.r-event.from.r,dr);
     }
     poses.set(event.unit_id,{pos:event.to,heading:event.to_heading});
   }
   if(event.type==="attack"){
     const attacker=poses.get(event.attacker_id), target=poses.get(event.target_id);
     assert.ok(attacker&&target);
     assert.equal(event.attacker_pos.id,attacker.pos.id);
     assert.equal(event.attacker_heading,attacker.heading);
     assert.equal(event.target_pos.id,target.pos.id);
   }
 }
 for(const unit of resolved.units){
   const pose=poses.get(unit.id);
   assert.ok(pose);
   assert.equal(unit.pos.id,pose.pos.id);
   assert.equal(unit.heading,pose.heading);
 }
 console.log("Canonical movement/combat event replay reconciles with final snapshot");
}
console.log("All six canonical headings map correctly to Babylon's XZ plane");

// Visual scale is a standalone per-archetype setting.
assert.equal(modelScale("scout"),MODEL_SCALE.scout);
assert.equal(modelScale("dreadnaught"),MODEL_SCALE.dreadnaught);
assert.ok(Object.values(MODEL_SCALE).every(s=>Number.isFinite(s)&&s>0));
