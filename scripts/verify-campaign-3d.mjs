import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
import * as wasm from "../pkg/more_space.js";
const url=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const compile=name=>ts.transpileModule(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const env=url(compile("environment-descriptor"));
const {describeCanonicalEnvironment}=await import(env);
const {deploymentEnvironment,reconcileOrders,orderSegments,campaignMessages}=await import(url(compile("campaign-presentation").replace('"./environment-descriptor"',JSON.stringify(env))));
wasm.initSync({module:fs.readFileSync(new URL("../pkg/more_space_bg.wasm",import.meta.url))});
const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,JSON.stringify(r));return r.value;};
unwrap(wasm.init_campaign());
const first=unwrap(wasm.campaign_deploy(42n,"[1]"));
const scout=first.units.find(u=>u.team_id===0);
const exit=first.exits[2].pos;
const universe=JSON.parse(wasm.generate_universe(42n));
const environment=deploymentEnvironment(universe,42n);
assert.deepEqual(environment,deploymentEnvironment(universe,42n));
assert.ok(universe.systems.some(s=>s.id===environment.systemId));
const own=new Map(unwrap(wasm.campaign_deployment_status()).ships.map(s=>[s.unit_id,s.ship_id]));
const orders=new Map([[scout.id,[exit.id]]]);
assert.equal(orderSegments(orders,[scout],new Map([[exit.id,exit]])).length,1);
const reply=unwrap(wasm.campaign_submit(1n,BigInt(unwrap(wasm.campaign_revision())),JSON.stringify({unit_intents:[{type:"move",unit_id:scout.id,to_cell_id:Number(exit.id)}]})));
assert.equal(reply.status,"accepted");
const resolved=reply.resolved_turn;
const messages=campaignMessages(resolved.events,own);
assert.ok(messages.some(s=>s.includes("extracted")));
assert.ok(messages.some(s=>s.includes("damage")));
assert.deepEqual(campaignMessages([{type:"attack",attacker_id:102,target_id:103,hit:true,damage:100,weapon_type:"hidden"}],own),[]);
reconcileOrders(orders,resolved.units);assert.equal(orders.size,0);
assert.equal(unwrap(wasm.campaign_deployment_status()).ready,true);
const settlement=unwrap(wasm.campaign_settle(false));
assert.deepEqual(settlement.returned.map(s=>s.id),[1]);
const hangar=unwrap(wasm.campaign_state());
assert.equal(hangar.expeditions,1);
const damaged=hangar.fleet.find(s=>s.id===1);
assert.ok(damaged.hp<scout.hp);
unwrap(wasm.campaign_repair(1));
const repaired=unwrap(wasm.campaign_state());
assert.ok(repaired.credits<hangar.credits);
const second=unwrap(wasm.campaign_deploy(43n,"[1,2]"));
assert.equal(second.turn,0);
assert.deepEqual(unwrap(wasm.campaign_deployment_status()).ships.map(s=>s.ship_id).sort(),[1,2]);
assert.equal(second.units.find(u=>u.team_id===0&&u.archetype==="scout").hp,scout.hp);
assert.equal(unwrap(wasm.campaign_submit(1n,BigInt(unwrap(wasm.campaign_revision())),JSON.stringify({unit_intents:second.units.filter(u=>u.team_id===0).map(u=>({type:"hold",unit_id:u.id}))}))).resolved_turn.turn,1);
const a={id:"a",q:0,r:0},b={id:"b",q:1,r:0},c={id:"c",q:2,r:0};
const unit={id:9,team_id:0,hp:1,pos:a};
const queue=new Map([[9,["b","c"]]]);
assert.deepEqual(orderSegments(queue,[unit],new Map([["b",b],["c",c]])).map(s=>[s.from.id,s.to.id]),[["a","b"],["b","c"]]);
reconcileOrders(queue,[{...unit,pos:b}]);assert.deepEqual(queue.get(9),["c"]);
reconcileOrders(queue,[]);assert.equal(queue.size,0);
// The native campaign now receives authoritative geography from Rust.
unwrap(wasm.init_campaign());
const formed=unwrap(wasm.campaign_deploy_formed(42n,"[1]"));
assert.equal(formed.extraction_status.find(c=>c.unit_id===1).zone_id,null);
const invalid=JSON.parse(wasm.campaign_submit_formed(1n,BigInt(unwrap(wasm.campaign_revision())),JSON.stringify({moves:[],extraction:[{unit_ids:[1],start:true}]})));
assert.equal(invalid.ok,false);
assert.equal(unwrap(wasm.campaign_revision()),"0");
const canonical=formed.environment;
assert.equal(canonical.galaxy_seed,"42");
assert.equal(canonical.kind,"deep");
const visual=describeCanonicalEnvironment(canonical);
assert.equal(visual.location,canonical.location);
assert.equal(visual.star.name,canonical.star_name);
assert.equal(visual.systemId,canonical.system_id);
const zoneCells=formed.extraction_zones.flatMap(z=>z.cells);
assert.ok(formed.extraction_zones.length>=2);
assert.deepEqual(new Set(zoneCells.map(c=>c.id)),new Set(formed.exits.map(x=>x.pos.id)));
assert.equal(new Set(zoneCells.map(c=>c.id)).size,zoneCells.length);
assert.ok(zoneCells.some(c=>Math.max(Math.abs(c.q),Math.abs(c.r),Math.abs(c.q+c.r))<formed.grid_radius));
unwrap(wasm.campaign_settle(true));
const next=unwrap(wasm.campaign_deploy_formed(43n,"[2]"));
assert.equal(next.environment.galaxy_seed,canonical.galaxy_seed);
assert.equal(next.environment.kind,"orbit");
assert.notEqual(next.environment.location_id,canonical.location_id);
assert.ok(next.extraction_zones.flatMap(z=>z.cells).every(c=>Math.max(Math.abs(c.q),Math.abs(c.r),Math.abs(c.q+c.r))===next.grid_radius));
console.log("3D campaign contract: extraction, combat, settlement, repair, redeployment, holding and waypoint queues verified");

// A scout traverses two cells in one turn. Select a fixture with cash on
// the intermediate cell only, no starting/destination cargo, and no nearby
// rivals; the pickup must appear in the authoritative campaign ledger.
const hexDistance=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
let pickupFixture;
for(let seed=42;seed<180&&!pickupFixture;seed++){
 unwrap(wasm.init_campaign());
 const log=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1]"));
 const u=log.units.find(u=>u.team_id===0);
 if(log.loot.some(l=>!l.claimed&&l.pos.id===u.pos.id))continue;
 const allCells=JSON.parse(wasm.hex_window(0,0,log.grid_radius)).cells;
 for(const l of log.loot.filter(l=>!l.claimed&&l.value>0&&hexDistance(l.pos,u.pos)===1)){
  const goal=allCells.find(c=>c.q===2*l.pos.q-u.pos.q&&c.r===2*l.pos.r-u.pos.r);
  if(!goal||log.loot.some(x=>!x.claimed&&x.pos.id===goal.id))continue;
  if(log.units.some(enemy=>enemy.team_id!==0&&hexDistance(enemy.pos,goal)<=6))continue;
  if(log.loot.filter(x=>!x.claimed&&x.pos.id===l.pos.id).length!==1)continue;
  const route=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[u.id],targets:[Number(goal.id)]}))).legs[0].steps;
  if(route?.length===2&&route[0].cell.id===l.pos.id) {
   pickupFixture={unit:u,loot:l,goal,seed};
   break;
  }
 }
}
assert.ok(pickupFixture,"No intermediate-cell salvage fixture");
const {unit:collector,loot:cash,goal}=pickupFixture;
const pickupReply=unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify({moves:[{unit_ids:[collector.id],to_cell_id:Number(goal.id)}]})));
assert.equal(pickupReply.status,"accepted");
const pickupLog=pickupReply.resolved_turn;
const collected=pickupLog.units.find(u=>u.id===collector.id);
assert.equal(collected.pos.id,goal.id);
assert.equal(collected.inventory_used,1);
assert.equal(pickupLog.loot.find(l=>l.id===cash.id).claimed,true);
assert.equal(pickupLog.events.filter(e=>e.type==="loot_recovered"&&e.unit_id===collector.id&&e.loot_id===cash.id).length,1);
const ledger=unwrap(wasm.campaign_deployment_status());
assert.equal(ledger.ships.find(s=>s.unit_id===collector.id).cash_cargo,cash.value);
assert.equal(ledger.secured_cash,0);
assert.equal(unwrap(wasm.campaign_state()).credits,200);
assert.ok(campaignMessages(pickupLog.events,new Map([[collector.id,1]])).some(m=>m.includes("recovered "+cash.value+" CR")));
console.log("Campaign intermediate salvage pickup and unsecured cash ledger verified (seed "+pickupFixture.seed+")");
