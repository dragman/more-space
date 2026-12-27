import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
import * as wasm from "../pkg/more_space.js";

const compile=name=>ts.transpileModule(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const fittingUrl=url(compile("equipment-fitting"));
const optionsUrl=url(compile("campaign-options"));
const rarityUrl=url(compile("assets/rarity-paint").replace('"../../pkg/more_space.js"',JSON.stringify(new URL("../pkg/more_space.js",import.meta.url).href)).replace('"@babylonjs/core"',JSON.stringify(import.meta.resolve("@babylonjs/core"))));
const {definition,fittingProblem,hullHardpoints,moduleRepairCost,moduleBonuses}=await import(fittingUrl);
wasm.initSync({module:fs.readFileSync(new URL("../pkg/more_space_bg.wasm",import.meta.url))});
const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,JSON.stringify(r));return r.value;};
const catalogue=JSON.parse(wasm.equipment_catalogue());
const state=()=>unwrap(wasm.campaign_state());

// A real wreck container contains a damaged propulsion module. Extract it
// without buying any equipment, then drive the actual hangar handlers.
const distance=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
function recoverFixture(){
 for(const seed of [597]){
  unwrap(wasm.init_capital_campaign_fixture());
  const start=unwrap(wasm.campaign_deploy_equipment_recovery_fixture());
  const scout=start.units.find(u=>u.id===1);
  const salvage=start.loot.filter(l=>l.required>1&&distance(l.pos,scout.pos)<=1).sort((a,b)=>a.id-b.id)[0];
  if(!salvage)continue;
  let command=1n,revision=0n;
  const turn=orders=>{
   const reply=unwrap(wasm.campaign_submit_formed(command++,revision,JSON.stringify(orders)));
   if(reply.status!=="accepted")return null;
   revision++;return reply.resolved_turn;
  };
  let log=start;
  for(let i=0;i<salvage.required;i++){
   log=turn({moves:[],loot:[{unit_id:1,loot_id:salvage.id,cargo_cell:null}]});
   if(!log?.units.some(u=>u.id===1))break;
  }
  const discovered=log?.loot.find(l=>l.container_id===salvage.id&&l.module?.kind==="improved_propulsion"&&l.module.integrity>0&&l.module.integrity<100);
  if(!discovered||!log.units.some(u=>u.id===1))continue;
  const taken=unwrap(wasm.campaign_cargo_action(revision++,JSON.stringify({type:"take",unit_id:1,loot_id:discovered.id,cell:0})));
  assert.equal(taken.units.find(u=>u.id===1).cargo[0].module.kind,discovered.module.kind);
  const exit=start.exits.map(e=>e.pos).sort((a,b)=>distance(a,scout.pos)-distance(b,scout.pos))[0]?.id;
  if(!exit)continue;
  log=taken;
  for(let i=0;i<25&&log?.units.find(u=>u.id===1)&&log.units.find(u=>u.id===1).pos.id!==exit;i++)log=turn({moves:[{unit_ids:[1],to_cell_id:Number(exit)}]});
  if(log?.units.find(u=>u.id===1)?.pos.id!==exit)continue;
  log=turn({moves:[],extraction:[{unit_ids:[1],start:true}]});
  let exited=log?.events.some(e=>e.type==="unit_exited"&&e.unit_id===1);
  for(let i=0;i<8&&log?.units.some(u=>u.id===1);i++){
   log=turn({moves:[]});
   exited ||= log?.events.some(e=>e.type==="unit_exited"&&e.unit_id===1);
  }
  if(!exited)continue;
  const settlement=unwrap(wasm.campaign_settle(false));
  assert.equal(settlement.recovered_modules.length,1,JSON.stringify(settlement));
  const module=settlement.recovered_modules[0];
  assert.equal(module.kind,discovered.module.kind);
  assert.equal(module.integrity,discovered.module.integrity);
  assert.equal(state().stash[0].id,module.id);
  console.log("Equipment recovery fixture seed",seed);
  return {module, scoutMovementRange:scout.movement_range};
 }
 throw Error("No deterministic damaged propulsion recovery fixture");
}
const {module,scoutMovementRange}=recoverFixture();
const def=definition(catalogue,module.kind);
assert.match(moduleBonuses(def),/\+100 thrust/);
const scout=state().fleet.find(s=>s.id===1);
assert.deepEqual(hullHardpoints(scout,catalogue).map(p=>p.key),["weapon-negative-x","weapon-positive-x","defence_core","sensor_mast","cargo_bay"]);
assert.equal(fittingProblem(scout,module,catalogue,"weapon-negative-x"),"Incompatible hardpoint");
const dread=state().fleet.find(s=>s.id===2);
assert.equal(dread.modules["engine-negative-x"].kind,"stock_engine");
assert.equal(dread.modules["engine-positive-x"].kind,"stock_engine");
assert.equal(scout.modules["weapon-negative-x"].kind,"stock_weapon");
assert.equal(scout.modules["weapon-positive-x"].kind,"stock_weapon");
assert.equal(fittingProblem(dread,module,catalogue,"engine-negative-x"),"Hardpoint occupied");
assert.equal(fittingProblem(dread,{...module,integrity:0},catalogue,"engine-negative-x"),"Repair required");
assert.equal(fittingProblem({...dread,modules:{"engine-negative-x":module}},module,catalogue,"engine-negative-x"),"Hardpoint occupied");
assert.equal(fittingProblem({...dread,modules:{"engine-negative-x":module}},module,catalogue,"engine-positive-x"),undefined);

// Lightweight DOM fixture: execute real CampaignUI handlers against WASM,
// including fit/remove/repair and the independent recipient selector.
class Node {
 constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.events={};this.classList={add(){}};this.textContent="";}
 append(...nodes){for(const node of nodes){if(!node)throw new TypeError("Missing DOM node");if(node.parentNode){const siblings=node.parentNode.children;const index=siblings.indexOf(node);if(index>=0)siblings.splice(index,1);}node.parentNode=this;this.children.push(node);}}
 replaceChildren(...nodes){for(const child of this.children)child.parentNode=null;this.children=[];this.append(...nodes);}
 setAttribute(key,value){this[key]=value;}
 addEventListener(key,callback){this.events[key]=callback;}
 focus(){}
 querySelector(tag){return find(this,n=>tag.startsWith(".")?(n.className??"").split(" ").includes(tag.slice(1)):n.tag===tag);}
 remove(){if(this.parentNode){const siblings=this.parentNode.children;siblings.splice(siblings.indexOf(this),1);this.parentNode=null;}}
 click(){assert.ok(!this.disabled,"button must be enabled");this.events.click?.();}
}
function find(node,predicate){if(predicate(node))return node;for(const child of node.children??[]){const match=find(child,predicate);if(match)return match;}}
const panel=new Node("section"),content=new Node("div"),message=new Node("p"),app=new Node("main"),title=new Node("h1");
panel.id="campaignPanel";content.id="campaignContent";message.id="campaignMessage";app.id="app";panel.append(title,message,content);
const root=new Node("root");root.append(panel,app);
const previousDocument=globalThis.document;
globalThis.document={getElementById:id=>find(root,n=>n.id===id),createElement:tag=>new Node(tag),createTextNode:text=>({textContent:text})};
try{
 const inspectionStub=url("export class CapitalInspection { constructor(){ this.canvas=document.createElement(\"canvas\"); this.markers=document.createElement(\"div\"); } show(){} showFleet(){} focus(){} setPurchaseMarker(){} reset(){} dispose(){} }");
 const musicStub=url("export class HangarMusic { play(){} stop(){} }");
 const source=compile("campaign-ui").replace('"./hangar-music"',JSON.stringify(musicStub)).replace('"./campaign-options"',JSON.stringify(optionsUrl)).replace('"../pkg/more_space.js"',JSON.stringify(new URL("../pkg/more_space.js",import.meta.url).href)).replace('"./equipment-fitting"',JSON.stringify(fittingUrl)).replace('"./assets/rarity-paint"',JSON.stringify(rarityUrl)).replace('"./capital-inspection"',JSON.stringify(inspectionStub));
 const {CampaignUI}=await import(url(source));
 const ui=new CampaignUI(()=>{},()=>{});
 ui.hangar();
 find(root,n=>n.dataset?.inspectShip==="1").click();
 const stash=()=>find(root,n=>n.dataset?.stashedModule===String(module.id));
 const picker=key=>{ui.selectHardpoint(key);return find(root,n=>n.dataset?.contextHardpoint===key);};
 const fit=key=>find(picker(key),n=>n.dataset?.contextModule===String(module.id));
 assert.ok(picker("weapon-negative-x"));
 assert.ok(picker("weapon-positive-x"));
 assert.equal(picker("engine-negative-x"),undefined);
 find(root,n=>n.dataset?.inspectShip===String(state().capital_ship_id)).click();
 ui.selectHardpoint("storage");
 assert.ok(stash());
 assert.ok(find(stash(),n=>n.textContent==="Epic"),"recovered epic rarity label");
 const repairCost=moduleRepairCost(module,catalogue),credits=state().credits;
 const repair=find(stash(),n=>n.tag==="button"&&n.textContent==="Repair ("+repairCost+" CR)");
 repair.click();
 assert.equal(state().stash[0].integrity,100);
 assert.equal(state().credits,credits-repairCost);
 find(root,n=>n.dataset?.inspectShip==="2").click();
 assert.ok(picker("dorsal-positive-x"));
 assert.ok(picker("defence_core"));
 const stockIds=["engine-negative-x","engine-positive-x"].map(key=>state().fleet.find(s=>s.id===2).modules[key].id);
 for(const key of ["engine-negative-x","engine-positive-x"])find(picker(key),n=>n.tag==="button"&&n["aria-label"]?.startsWith("Remove ")).click();
 assert.deepEqual(state().stash.filter(m=>m.kind==="stock_engine").map(m=>m.id).sort(),stockIds.sort());
 fit("engine-negative-x").click();
 assert.equal(state().stash.length,2);
 assert.ok(state().stash.every(m=>m.kind==="stock_engine"));
 assert.equal(state().fleet.find(s=>s.id===2).modules["engine-negative-x"].id,module.id);
 assert.ok(find(picker("engine-negative-x"),n=>n.dataset?.contextModule===String(module.id)),"fitted module shown in picker");
 find(picker("engine-negative-x"),n=>n.tag==="button"&&n["aria-label"]?.startsWith("Remove ")).click();
 assert.ok(state().stash.some(m=>m.id===module.id));
 fit("engine-positive-x").click();
 assert.equal(state().fleet.find(s=>s.id===2).modules["engine-positive-x"].id,module.id);
 assert.equal(state().fleet.find(s=>s.id===2).modules["engine-negative-x"],undefined);
 // No free duplicated module; its bonus is applied to the actual deployment.
 assert.equal(state().stash.length,2);
 assert.ok(state().stash.every(m=>m.kind==="stock_engine"));
 const deployed=unwrap(wasm.campaign_deploy_formed(598n,"[1,2]"));
 assert.equal(deployed.units.find(u=>u.id===2).movement_range,3);
 assert.equal(deployed.units.find(u=>u.id===1).movement_range,scoutMovementRange);
 assert.equal(JSON.parse(wasm.campaign_unfit(2,"engine-positive-x")).ok,false,"cannot refit on expedition");
}finally{if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;}
unwrap(wasm.init_campaign());
const weapon=unwrap(wasm.campaign_buy_module("improved_weapon"));
const second=unwrap(wasm.campaign_buy_module("improved_weapon"));
const cargo=unwrap(wasm.campaign_buy_module("cargo_expansion"));
assert.equal(JSON.parse(wasm.campaign_fit(1,weapon,"cargo_bay")).ok,false);
assert.equal(JSON.parse(wasm.campaign_fit(1,weapon,"unknown")).ok,false);
assert.equal(state().stash.length,3,"rejected modules remain in storage");
assert.equal(JSON.parse(wasm.campaign_fit(1,weapon,"weapon-negative-x")).ok,false);
unwrap(wasm.campaign_unfit(1,"weapon-negative-x"));
unwrap(wasm.campaign_unfit(1,"weapon-positive-x"));
assert.equal(state().stash.length,5);
unwrap(wasm.campaign_fit(1,weapon,"weapon-negative-x"));
assert.equal(JSON.parse(wasm.campaign_fit(1,second,"weapon-negative-x")).ok,false);
unwrap(wasm.campaign_fit(1,second,"weapon-positive-x"));
unwrap(wasm.campaign_fit(1,cargo,"cargo_bay"));
assert.equal(state().fleet.find(s=>s.id===1).modules["weapon-negative-x"].id,weapon);
assert.equal(state().fleet.find(s=>s.id===1).modules["weapon-positive-x"].id,second);
assert.equal(state().fleet.find(s=>s.id===1).modules.cargo_bay.id,cargo);
console.log("Recovered equipment assignment, named hardpoint occupancy and deployment bonus verified");
