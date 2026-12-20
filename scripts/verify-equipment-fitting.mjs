import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
import * as wasm from "../pkg/more_space.js";

const compile=name=>ts.transpileModule(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const fittingUrl=url(compile("equipment-fitting"));
const {definition,fittingBudget,fittingProblem,hullHardpoints,moduleRepairCost,moduleBonuses}=await import(fittingUrl);
wasm.initSync({module:fs.readFileSync(new URL("../pkg/more_space_bg.wasm",import.meta.url))});
const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,JSON.stringify(r));return r.value;};
const catalogue=JSON.parse(wasm.equipment_catalogue());
const state=()=>unwrap(wasm.campaign_state());

// A real wreck container contains a damaged propulsion module. Extract it
// without buying any equipment, then drive the actual hangar handlers.
unwrap(wasm.init_campaign());
const start=unwrap(wasm.campaign_deploy_formed(597n,"[1]"));
const salvage=start.loot.find(l=>l.id===7);
assert.equal(salvage.required,3);
let command=1n,revision=0n;
const turn=orders=>{
 const r=unwrap(wasm.campaign_submit_formed(command++,revision++,JSON.stringify(orders)));
 assert.equal(r.status,"accepted");return r.resolved_turn;
};
let opened;
for(let i=0;i<salvage.required;i++)opened=turn({moves:[],loot:[{unit_id:1,loot_id:salvage.id,cargo_cell:null}]});
const discovered=opened.loot.find(l=>l.id===8&&l.container_id===salvage.id&&l.module);
assert.ok(discovered);
const taken=unwrap(wasm.campaign_cargo_action(revision++,JSON.stringify({type:"take",unit_id:1,loot_id:discovered.id,cell:0})));
assert.equal(taken.units.find(u=>u.id===1).cargo[0].module.kind,discovered.module.kind);
const exit="188978561028";
let moved=taken;
for(let i=0;i<25&&moved.units.find(u=>u.id===1)?.pos.id!==exit;i++)moved=turn({moves:[{unit_ids:[1],to_cell_id:Number(exit)}]});
assert.equal(moved.units.find(u=>u.id===1).pos.id,exit);
let charging=turn({moves:[],extraction:[{unit_ids:[1],start:true}]});
const trace=log=>console.log("[equipment extraction]",JSON.stringify({unit:log.units.find(u=>u.id===1),events:log.events}));
trace(charging);
for(let i=0;i<8&&charging.units.some(u=>u.id===1);i++){charging=turn({moves:[]});trace(charging);}
assert.ok(!charging.units.some(u=>u.id===1));
const settlement=unwrap(wasm.campaign_settle(false));
assert.equal(settlement.recovered_modules.length,1,JSON.stringify(settlement));
const module=settlement.recovered_modules[0];
assert.equal(module.kind,"improved_propulsion");
assert.equal(state().stash[0].id,module.id);
assert.equal(module.integrity,54);
const def=definition(catalogue,module.kind);
assert.match(moduleBonuses(def),/\+1 movement/);
const scout=state().fleet.find(s=>s.id===1);
assert.deepEqual(fittingBudget(scout,catalogue),{used:0,capacity:3});
assert.equal(fittingProblem(scout,module,catalogue),undefined);
assert.equal(fittingProblem(scout,{...module,integrity:0},catalogue),"Repair required");
assert.equal(fittingProblem({...scout,modules:{propulsion:module}},module,catalogue),"Propulsion slot occupied");
assert.equal(fittingProblem({...scout,modules:{sensors:{id:99,kind:"advanced_sensors",integrity:100},cargo:{id:100,kind:"cargo_expansion",integrity:100}}},module,catalogue),"Insufficient fitting capacity");
assert.deepEqual(hullHardpoints(scout,catalogue).map(p=>p.slot),["sensors","cargo","propulsion"]);
assert.equal(fittingProblem(scout,{id:99,kind:"improved_weapon",integrity:100},catalogue),"Hull has no weapon hardpoint");
assert.equal(fittingProblem(scout,{id:100,kind:"reinforced_armour",integrity:100},catalogue),"Hull has no defence hardpoint");

// Lightweight DOM fixture: execute real CampaignUI handlers against WASM,
// including fit/remove/repair and the independent recipient selector.
class Node {
 constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.events={};this.classList={add(){}};this.textContent="";}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 setAttribute(key,value){this[key]=value;}
 addEventListener(key,callback){this.events[key]=callback;}
 focus(){}
 querySelector(tag){return find(this,n=>n.tag===tag);}
 click(){assert.ok(!this.disabled,"button must be enabled");this.events.click?.();}
}
function find(node,predicate){if(predicate(node))return node;for(const child of node.children??[]){const match=find(child,predicate);if(match)return match;}}
const panel=new Node("section"),content=new Node("div"),message=new Node("p"),app=new Node("main"),title=new Node("h1");
panel.id="campaignPanel";content.id="campaignContent";message.id="campaignMessage";app.id="app";panel.append(title,message,content);
const root=new Node("root");root.append(panel,app);
const previousDocument=globalThis.document;
globalThis.document={getElementById:id=>find(root,n=>n.id===id),createElement:tag=>new Node(tag),createTextNode:text=>({textContent:text})};
try{
 const source=compile("campaign-ui").replace('"../pkg/more_space.js"',JSON.stringify(new URL("../pkg/more_space.js",import.meta.url).href)).replace('"./equipment-fitting"',JSON.stringify(fittingUrl));
 const {CampaignUI}=await import(url(source));
 const ui=new CampaignUI(()=>{},()=>{});
 ui.hangar();
 const budget=()=>find(root,n=>n.id==="fittingBudget").textContent;
 const stash=()=>find(root,n=>n.dataset?.stashedModule===String(module.id));
 const slot=()=>find(root,n=>n.dataset?.fittingSlot==="propulsion");
 assert.equal(budget(),"0 / 3 fitting points");
 assert.equal(find(root,n=>n.dataset?.fittingSlot==="weapon"),undefined);
 assert.equal(find(root,n=>n.dataset?.fittingSlot==="defence"),undefined);
 assert.ok(stash());
 const repairCost=moduleRepairCost(module,catalogue),credits=state().credits;
 const repair=find(stash(),n=>n.tag==="button"&&n.textContent==="Repair ("+repairCost+" CR)");
 repair.click();
 assert.equal(state().stash[0].integrity,100);
 assert.equal(state().credits,credits-repairCost);
 const fit=find(stash(),n=>n.tag==="button"&&n.textContent==="Fit to #1");
 fit.click();
 assert.equal(state().stash.length,0);
 assert.equal(state().fleet.find(s=>s.id===1).modules.propulsion.id,module.id);
 assert.equal(slot().dataset.moduleId,String(module.id));
 assert.equal(budget(),"2 / 3 fitting points");
 find(slot(),n=>n.tag==="button"&&n.textContent==="Remove").click();
 assert.equal(state().stash[0].id,module.id);
 assert.equal(budget(),"0 / 3 fitting points");
 const selector=find(root,n=>n.id==="fittingShip");
 selector.value="2";selector.onchange();
 assert.equal(budget(),"0 / 5 fitting points");
 assert.ok(find(root,n=>n.dataset?.fittingSlot==="weapon"));
 assert.ok(find(root,n=>n.dataset?.fittingSlot==="defence"));
 find(stash(),n=>n.tag==="button"&&n.textContent==="Fit to #2").click();
 assert.equal(budget(),"2 / 5 fitting points");
 assert.equal(state().fleet.find(s=>s.id===2).modules.propulsion.id,module.id);
 assert.equal(state().fleet.find(s=>s.id===1).modules.propulsion,undefined);
 // No free duplicated module; its bonus is applied to the actual deployment.
 assert.equal(state().stash.length,0);
 const deployed=unwrap(wasm.campaign_deploy_formed(598n,"[1,2]"));
 assert.equal(deployed.units.find(u=>u.id===2).movement_range,2);
 assert.equal(deployed.units.find(u=>u.id===1).movement_range,start.units.find(u=>u.id===1).movement_range);
 assert.equal(JSON.parse(wasm.campaign_unfit(2,"propulsion")).ok,false,"cannot refit on expedition");
}finally{if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;}
unwrap(wasm.init_campaign());
const weapon=unwrap(wasm.campaign_buy_module("improved_weapon"));
const defence=unwrap(wasm.campaign_buy_module("reinforced_armour"));
assert.equal(JSON.parse(wasm.campaign_fit(1,weapon)).ok,false);
assert.equal(JSON.parse(wasm.campaign_fit(1,defence)).ok,false);
assert.equal(state().stash.length,2,"rejected modules remain in storage");
unwrap(wasm.campaign_fit(2,weapon));
unwrap(wasm.campaign_fit(2,defence));
assert.equal(state().fleet.find(s=>s.id===2).modules.weapon.id,weapon);
assert.equal(state().fleet.find(s=>s.id===2).modules.defence.id,defence);
assert.deepEqual(state().fleet.find(s=>s.id===1).modules,{});
console.log("Recovered equipment assignment, hull-specific hardpoints, budgets and deployment bonus verified");
