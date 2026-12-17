import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/formation-orders.ts",import.meta.url),"utf8");
const {FormationOrders,groupAnchor,routeSummary}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64"));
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
