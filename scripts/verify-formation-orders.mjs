import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const spatialSource=fs.readFileSync(new URL("../www/spatial.ts",import.meta.url),"utf8");
const spatialUrl="data:text/javascript;base64,"+Buffer.from(ts.transpileModule(spatialSource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
const source=fs.readFileSync(new URL("../www/formation-orders.ts",import.meta.url),"utf8");
const {FormationOrders,groupAnchor,routeSummary,lootApproach,extractionGroupZone}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace('"./spatial"',JSON.stringify(spatialUrl))).toString("base64"));
const cell=(q,r)=>{const z=v=>BigInt(v>=0?v*2:-v*2-1);return{q,r,id:String((z(q)<<32n)|z(r))};};
const units=[{id:1,team_id:0,hp:10,pos:cell(0,0)},{id:2,team_id:0,hp:10,pos:cell(1,0)},{id:3,team_id:0,hp:10,pos:cell(2,0)}];
const groups=[{id:1,unit_ids:[1,2,3],anchor:cell(1,0),movement_range:1}];
const orders=new FormationOrders(),target=cell(4,0),later=cell(5,0);
orders.issue([1,2,3],target.id,false);orders.issue([1,2,3],later.id,true);
assert.deepEqual(orders.commands(),[{unit_ids:[1,2,3],to_cell_id:Number(target.id)}]);
orders.issue([2],later.id,false);
assert.deepEqual(orders.commands(),[{unit_ids:[1,3],to_cell_id:Number(target.id)},{unit_ids:[2],to_cell_id:Number(later.id)}]);
assert.equal(orders.forUnit(1).targets.length,2);
orders.issue([1,2],target.id,false);
assert.equal(orders.commands().flatMap(c=>c.unit_ids).length,3);
assert.equal(new Set(orders.commands().flatMap(c=>c.unit_ids)).size,3);
orders.cancel([3]);assert.deepEqual(orders.commands(),[{unit_ids:[1,2],to_cell_id:Number(target.id)}]);
assert.equal(groupAnchor([1,2,3],units,groups).id,groups[0].anchor.id);
assert.equal(groupAnchor([3,2],units,groups).id,units[1].pos.id);
orders.reconcile([{...units[0],pos:target}],[]);
assert.equal(orders.commands().length,0);
console.log("Formation order queue: append, split, regroup, cancel and casualty reconciliation passed");
const route={origin:cell(0,0),movement_range:2,legs:[
 {target:cell(2,0),steps:[{cell:cell(0,1),uncertain:false},{cell:cell(1,1),uncertain:false},{cell:cell(2,0),uncertain:true}]},
 {target:cell(3,0),steps:[{cell:cell(3,0),uncertain:true}]}
]};
assert.deepEqual(routeSummary(route),{steps:4,turns:3,uncertain:true,blocked:false});
assert.deepEqual(routeSummary({...route,legs:[route.legs[0],{target:cell(3,0),steps:null}]}),{steps:3,turns:2,uncertain:true,blocked:true});

// The whole formation is moved to a legal adjacent berth, and a
// blocked shortest candidate is skipped in favour of a reachable one.
const map=new Map();
for(let q=-5;q<=5;q++)for(let r=-5;r<=5;r++)map.set(q+","+r,cell(q,r));
const loot=cell(4,0),members=units.slice(0,2),origin=cell(0,0);
const preview=g=>{
 const target=[...map.values()].find(c=>c.id===g.targets[0]);
 if(!target)return {origin,movement_range:1,legs:[]};
 const steps=target.q===2&&target.r===0?null:Array.from({length:Math.abs(target.q)+Math.abs(target.r)},()=>({cell:target,uncertain:false,members:members.map(u=>({unit_id:u.id,cell:cell(target.q+u.pos.q,target.r+u.pos.r)}))}));
 return {origin,movement_range:1,legs:[{target,steps}]};
};
assert.deepEqual(lootApproach(members,cell(1,1),map,preview),{unitId:2,target:undefined});
const approach=lootApproach(members,loot,map,preview);
assert.ok(approach&&approach.target);
assert.notEqual(approach.target,cell(2,0).id);
const destination=[...map.values()].find(c=>c.id===approach.target);
const opener=members.find(u=>u.id===approach.unitId);
const q=opener.pos.q+destination.q-origin.q-loot.q,r=opener.pos.r+destination.r-origin.r-loot.r;
assert.equal(Math.max(Math.abs(q),Math.abs(r),Math.abs(q+r)),1);
assert.equal(lootApproach(members,loot,map,g=>{const p=preview(g);for(const leg of p.legs)leg.steps=null;return p;}),undefined);
console.log("Salvage approach selects a reachable adjacent formation berth");
const zones=[{id:1,cells:[cell(2,0)]},{id:2,cells:[cell(5,0)]}];
const hull={pos:cell(1,0),occupied_cells:[cell(0,0),cell(1,0),cell(2,0)]};
assert.equal(extractionGroupZone([hull],zones),1);
assert.equal(extractionGroupZone([{pos:hull.pos}],zones),undefined);
assert.equal(extractionGroupZone([hull,{pos:cell(0,1)}],zones),1);
assert.equal(extractionGroupZone([hull,{pos:cell(5,0)}],zones),undefined);
assert.equal(extractionGroupZone([{pos:cell(5,0),occupied_cells:[cell(2,0),cell(5,0)]}],zones),2);
console.log("Extraction eligibility: body overlap, singleton fallback and formation zone consistency");
