import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const spatialSource=fs.readFileSync(new URL("../www/spatial.ts",import.meta.url),"utf8");
const spatialUrl="data:text/javascript;base64,"+Buffer.from(ts.transpileModule(spatialSource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
const source=fs.readFileSync(new URL("../www/tactical-grid-data.ts",import.meta.url),"utf8");
const {withinSensorRange,tacticalGridData,edgeIndicator}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace('"./spatial"',JSON.stringify(spatialUrl))).toString("base64"));
const cell=(id,q)=>({id,q,r:0});
const a=cell("a",0),b=cell("b",1),c=cell("c",2),d=cell("d",3);
const snapshot={
 units:[{id:1,team_id:0,hp:10,pos:a},{id:2,team_id:1,hp:10,pos:b},{id:3,team_id:2,hp:10,pos:c},{id:4,team_id:1,hp:0,pos:d}],
 teams:[{id:0,name:"Own",color:{r:0,g:100,b:120}},{id:1,name:"Enemy",color:{r:200,g:50,b:30}}],
 beliefs:[{team_id:0,cells:[{cell_id:"a",enemy:.04,loot:.08},{cell_id:"c",enemy:.4,loot:.2}]},{team_id:1,cells:[{cell_id:"d",enemy:1,loot:1}]}]
};
const result=tacticalGridData(snapshot,new Set(["b","d"]),new Map([a,b,c,d].map(c=>[c.id,c])));
assert.deepEqual(result.occupancy.map(o=>o.unitId),[1,2]);
assert.deepEqual(result.occupancy.map(o=>o.team.color.r),[0,200]);
assert.deepEqual(result.signals.map(s=>s.cell.id),["c"]);
assert.equal(edgeIndicator(400,300,800,600,false),null);
assert.deepEqual(edgeIndicator(1000,300,800,600,false),{x:762,y:300,angle:0});
assert.ok(Math.abs(edgeIndicator(1000,300,800,600,true).x-38)<1e-8);
assert.ok(Math.abs(edgeIndicator(400,0,800,600,false).y-66)<1e-8);
console.log("Tactical grid: visible occupancy, own beliefs, faction colours and edge indicator verified");
const spatial=tacticalGridData({
 ...snapshot,turn:4,last_contacts:[{unit_id:4,team_id:1,pos:d,heading:"east",seen_turn:2}],
 beliefs:[{team_id:0,cells:[{cell_id:"b",enemy:1,loot:1},{cell_id:"c",enemy:.6,loot:0},{cell_id:"d",enemy:.7,loot:0}]}]
},new Set(["a","b"]),new Map([a,b,c,d].map(c=>[c.id,c])),true);
assert.deepEqual(spatial.signals.map(s=>s.cell.id),["c","d"]);
assert.equal(spatial.spatialSignals.length,1);
assert.equal(spatial.spatialSignals[0].center.q,2.5);
assert.equal(spatial.spatialSignals[0].kind,"enemy");
assert.equal(spatial.lastContacts[0].seen_turn,2);
console.log("Spatial sensors: direct observations excluded, neighbouring signals clustered, last contact separate");

assert.equal(withinSensorRange({q:0,r:0},{q:4,r:4},7),true);
assert.equal(withinSensorRange({q:0,r:0},{q:8,r:0},7),false);

const spatialConversions=await import(spatialUrl);
for(let q=-30;q<=30;q++)for(let r=-30;r<=30;r++){
 const p={q,r},origin={q:0,r:0};
 const round=spatialConversions.roundAxial(spatialConversions.worldToAxial(spatialConversions.axialToWorld(p)));
 assert.equal(round.q||0,q||0);assert.equal(round.r||0,r||0);
 assert.equal(spatialConversions.travelDistance(origin,p),Math.max(Math.abs(q),Math.abs(r),Math.abs(q+r)));
 for(let range=0;range<=8;range++)assert.equal(spatialConversions.withinSensorRange(origin,p,range),q*q+q*r+r*r<=range*range);
}
for(let budget=0;budget<=30;budget++)assert.equal(spatialConversions.movementSteps(budget),budget);
assert.equal(spatialConversions.referenceToWorld(7),7*2.3*Math.sqrt(3));
console.log("Spatial conversions preserve reference-grid projection, travel costs and circular sensor thresholds");

const extended=tacticalGridData({
 units:[
  {id:1,team_id:0,hp:10,pos:a,occupied_cells:[a,b,c]},
  {id:2,team_id:1,hp:10,pos:d,occupied_cells:[d,cell("e",4),cell("f",5)]},
  {id:3,team_id:1,hp:0,pos:c,occupied_cells:[c,d]},
 ],
},new Set(["b","c"]),new Map([a,b,c,d].map(c=>[c.id,c])));
assert.deepEqual(extended.occupancy.map(o=>[o.unitId,o.cell.id]),[[1,"a"],[1,"b"],[1,"c"]]);
const revealed=tacticalGridData({
 units:[{id:2,team_id:1,hp:10,pos:d,occupied_cells:[d,cell("e",4),cell("f",5)]}],
},new Set(["d"]),new Map());
assert.deepEqual(revealed.occupancy.map(o=>o.cell.id),["d","e","f"]);
console.log("Extended hull occupancy visible only for identified live contacts");

const mass=tacticalGridData({...snapshot,beliefs:[{team_id:0,cells:[{cell_id:"b",mass:{magnitude:18,confidence:.9,observed_turn:1}},{cell_id:"c",mass:{magnitude:98,confidence:.8,observed_turn:2}}]},{team_id:1,cells:[{cell_id:"d",mass:{magnitude:300,confidence:1,observed_turn:2}}]}]},new Set(["b"]),new Map([a,b,c,d].map(c=>[c.id,c])),true);
assert.deepEqual(mass.massSignals.map(s=>[s.cell.id,s.magnitude,s.confidence]),[["c",98,.8]]);
