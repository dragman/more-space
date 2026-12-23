import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const spatialSource=fs.readFileSync(new URL("../www/spatial.ts",import.meta.url),"utf8");
const spatialUrl="data:text/javascript;base64,"+Buffer.from(ts.transpileModule(spatialSource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
const source=fs.readFileSync(new URL("../www/formation-orders.ts",import.meta.url),"utf8");
const {FormationOrders,groupAnchor,routeSummary,lootApproach,extractionGroupZone,formationCanReach,interactionMembers}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace('"./spatial"',JSON.stringify(spatialUrl))).toString("base64"));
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
orders.reconcile([{...units[0],pos:target}],[]);
assert.equal(orders.commands().length,0);
console.log("Formation order queue: append, split, regroup, cancel and casualty reconciliation passed");
const route={origin:cell(0,0),movement_range:2,legs:[
 {target:cell(2,0),steps:[{cell:cell(0,1),uncertain:false},{cell:cell(1,1),uncertain:false},{cell:cell(2,0),uncertain:true}]},
 {target:cell(3,0),steps:[{cell:cell(3,0),uncertain:true}]}
]};
assert.deepEqual(routeSummary(route),{steps:4,turns:3,uncertain:true,blocked:false});
assert.deepEqual(routeSummary({...route,legs:[route.legs[0],{target:cell(3,0),steps:null}]}),{steps:3,turns:2,uncertain:true,blocked:true});

// The client does not invent a berth or nominate a cargo ship.
const loot=cell(4,0),members=units.slice(0,2);
const berth=cell(0,3);
assert.deepEqual(lootApproach(members,loot,(ids,target)=>{
 assert.deepEqual(ids,[1,2]);assert.equal(target,loot.id);
 return {unit_id:2,target:berth};
}),{unitId:2,target:berth.id});
assert.deepEqual(lootApproach(members,cell(1,1),()=>({unit_id:2,target:null})),{unitId:2,target:undefined});
assert.equal(lootApproach(members,loot,()=>null),undefined);
assert.equal(formationCanReach(1,cell(3,0),units,groups),true);
assert.equal(formationCanReach(1,cell(3,0),units,[]),false);
assert.deepEqual(interactionMembers(1,units,groups).map(u=>u.id),[1,2,3]);
assert.equal(groupAnchor([1,2],units,[]).id,units[0].pos.id);
assert.deepEqual(groupAnchor([1,3],[units[0],{...units[2],pos:cell(4,0)}],[]),cell(2,0));
console.log("Canonical salvage approach and whole-formation interaction range passed");
const zones=[{id:1,cells:[cell(2,0)]},{id:2,cells:[cell(5,0)]}];
const hull={pos:cell(1,0),occupied_cells:[cell(0,0),cell(1,0),cell(2,0)]};
assert.equal(extractionGroupZone([hull],zones),1);
assert.equal(extractionGroupZone([{pos:hull.pos}],zones),undefined);
assert.equal(extractionGroupZone([hull,{pos:cell(0,1)}],zones),1);
assert.equal(extractionGroupZone([hull,{pos:cell(5,0)}],zones),undefined);
assert.equal(extractionGroupZone([{pos:cell(5,0),occupied_cells:[cell(2,0),cell(5,0)]}],zones),2);
console.log("Extraction eligibility: body overlap, singleton fallback and formation zone consistency");

const exact=new FormationOrders();
exact.issue([1],target.id,false,"east");
assert.deepEqual(exact.commands(),[{unit_ids:[1],to_cell_id:Number(target.id),arrival_heading:"east"}]);
exact.reconcile([{...units[0],pos:target,heading:"west"}],[]);
assert.equal(exact.commands().length,1);
exact.issue([1],target.id,false,"west");
assert.equal(exact.commands()[0].arrival_heading,"west");
exact.reconcile([{...units[0],pos:target,heading:"west"}],[]);
assert.equal(exact.commands().length,0);
exact.issue([1,2],target.id,false,"east");
exact.cancel([2]);
assert.equal(exact.commands().length,0);
