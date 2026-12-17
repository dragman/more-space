import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/tactical-grid-data.ts",import.meta.url),"utf8");
const {tacticalGridData,edgeIndicator}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64"));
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
