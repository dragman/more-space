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
// Fixed capital fixture exercises the public reachability interface without a seed search.
{
 unwrap(wasm.init_capital_campaign_fixture());
 const log=unwrap(wasm.campaign_deploy_capital_pose_fixture());
 const capital=log.units.find(u=>u.team_id===0);
 const request=JSON.stringify({unit_ids:[capital.id]});
 const reach=unwrap(wasm.campaign_preview_reachability(request));
 assert.deepEqual(reach,unwrap(wasm.campaign_preview_reachability(request)));
 assert.ok(reach.poses.some(p=>p.steps>0));
 assert.ok(reach.poses.some(p=>p.steps>reach.step_budget));
 assert.ok(reach.poses.filter(p=>p.steps>reach.step_budget).every(p=>!p.uncertain));
 const far=reach.poses.find(p=>p.steps>reach.step_budget);
 const route=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[capital.id],targets:[Number(far.pivot.id)],arrival_heading:far.heading})));
 assert.equal(route.legs[0].steps.length,far.steps);
 const geometry=reach.geometry.find(g=>g.heading===reach.origin.heading);
 assert.equal(geometry.members[0].unit_id,capital.id);
 assert.deepEqual(geometry.members[0].occupied_cells.map(c=>[c.q+reach.origin.pivot.q,c.r+reach.origin.pivot.r]).sort(),
  capital.occupied_cells.map(c=>[c.q,c.r]).sort());
 assert.equal(JSON.parse(wasm.campaign_preview_reachability('{"unit_ids":[]}')).ok,false);
}
// Occupancy changes can shift combat outcomes for a fixed deployment seed.
// Find a real damaged return deterministically; never pass the repair check
// by accepting an undamaged ship or bypassing the campaign.
const hexDist=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+b.q-a.r-b.r));
let repairFixture;
for(let seed=47;seed<100&&!repairFixture;seed++){
 unwrap(wasm.init_campaign());
 const first=unwrap(wasm.campaign_deploy(BigInt(seed),"[1]"));
 const scout=first.units.find(u=>u.team_id===0);
 const exit=first.exits.map(e=>e.pos).sort((a,b)=>hexDist(a,scout.pos)-hexDist(b,scout.pos))[0];
 const universe=JSON.parse(wasm.generate_universe(BigInt(seed)));
 const environment=deploymentEnvironment(universe,BigInt(seed));
 assert.deepEqual(environment,deploymentEnvironment(universe,BigInt(seed)));
 assert.ok(universe.systems.some(s=>s.id===environment.systemId));
 const own=new Map(unwrap(wasm.campaign_deployment_status()).ships.map(s=>[s.unit_id,s.ship_id]));
 const orders=new Map([[scout.id,[exit.id]]]);
 assert.equal(orderSegments(orders,[scout],new Map([[exit.id,exit]])).length,1);
 let resolved=first,allEvents=[];
 for(let i=1;i<=45&&!unwrap(wasm.campaign_deployment_status()).ready;i++){
  const live=resolved.units.find(u=>u.id===scout.id);
  if(!live)break;
  const command=live.pos.id===exit.id?{type:"hold",unit_id:scout.id}:{type:"move",unit_id:scout.id,to_cell_id:Number(exit.id)};
  const reply=unwrap(wasm.campaign_submit(BigInt(i),BigInt(unwrap(wasm.campaign_revision())),JSON.stringify({unit_intents:[command]})));
  assert.equal(reply.status,"accepted");resolved=reply.resolved_turn;allEvents.push(...resolved.events);
 }
 assert.ok(first.units.every(u=>u.hp_max>=u.hp));
 if(!unwrap(wasm.campaign_deployment_status()).ready)continue;
 const settlement=unwrap(wasm.campaign_settle(false));
 if(!settlement.returned.some(s=>s.id===1))continue;
 const hangar=unwrap(wasm.campaign_state()),returned=hangar.fleet.find(s=>s.id===1);
 if(!returned||returned.hp>=scout.hp)continue;
 const messages=campaignMessages(allEvents,own);
 assert.ok(messages.some(s=>s.includes("extracted")));
 reconcileOrders(orders,resolved.units);assert.equal(orders.size,0);
 assert.deepEqual(settlement.returned.map(s=>s.id),[1]);
 assert.equal(hangar.expeditions,1);
 repairFixture={scout,hangar,returned,seed};
}
assert.ok(repairFixture,"No damaged scout return in deterministic repair fixtures");
const {scout,hangar,returned}=repairFixture;
console.log("Repair fixture seed "+repairFixture.seed);
assert.deepEqual(campaignMessages([{type:"attack",attacker_id:102,target_id:103,hit:true,damage:100,weapon_type:"hidden"}],new Map([[scout.id,1]])),[]);
assert.ok(returned.hp<scout.hp,"repair fixture returned damaged");
unwrap(wasm.campaign_repair(1));
const repaired=unwrap(wasm.campaign_state());
assert.equal(repaired.credits,hangar.credits-2*(scout.hp-returned.hp));
const second=unwrap(wasm.campaign_deploy(48n,"[1,2]"));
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
// Independently verify a real canonical combat turn; reaching an exit no
// longer implies an automatic shot or instant extraction.
const {verifyCombatReplay}=await import("./verify-combat-playback.mjs");
let verifiedCombat=false;
{
 unwrap(wasm.init_campaign());
 let previous=unwrap(wasm.campaign_deploy_combat_fixture());
 for(let turn=1;turn<=45&&!unwrap(wasm.campaign_deployment_status()).ready;turn++){
  const reply=unwrap(wasm.campaign_submit_formed(BigInt(turn),BigInt(unwrap(wasm.campaign_revision())),JSON.stringify({moves:[],extraction:[],loot:[]})));
  const current=reply.resolved_turn;
  if(current.events.some(e=>e.type==="attack"&&e.hit)){
   verifyCombatReplay(previous,current,new Set(current.events.flatMap(e=>e.type==="attack"?[e.attacker_pos.id,e.target_pos.id]:[])));
   verifiedCombat=true;break;
  }
  previous=current;
 }
}
assert.ok(verifiedCombat,"real canonical campaign combat fixture");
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

const salvageDistance=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
// Known occupied destinations must be rejected by the canonical API, not
// simply ignored by the browser. Neither turn, revision nor membership changes.
{
 unwrap(wasm.init_campaign());
 const initial=unwrap(wasm.campaign_deploy_formed(42n,"[1,2]"));
 const [scout,dread]=initial.units.filter(u=>u.team_id===0);
 const nose=dread.occupied_cells.find(c=>c.id!==dread.pos.id);
 assert.ok(nose);
 const before=unwrap(wasm.campaign_deployment_status());
 const preview=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[scout.id],targets:[Number(nose.id)]})));
 assert.equal(preview.legs[0].steps,null);
 const order={moves:[{unit_ids:[scout.id],to_cell_id:Number(nose.id)}]};
 const rejected=unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify(order)));
 assert.equal(rejected.status,"rejected");
 assert.equal(rejected.reason,"invalid_intent");
 assert.match(rejected.detail,/unreachable/);
 assert.equal(unwrap(wasm.campaign_revision()),"0");
 assert.deepEqual(unwrap(wasm.campaign_deployment_status()),before);
 assert.deepEqual(unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify(order))),rejected);
 // Holding is still an intentional turn.
 const hold=unwrap(wasm.campaign_submit_formed(2n,0n,JSON.stringify({moves:[]})));
 assert.equal(hold.status,"accepted");
 assert.equal(hold.resolved_turn.turn,1);
 console.log("Known blocked non-anchor tile rejects atomically; explicit hold still resolves");
}
// Exercise the same approach selector used by the click handler against
// real WASM routes, then open from the adjacent cell without taking cargo.
{
 const {lootApproach}=await import(url(compile("formation-orders").replace('"./spatial"',JSON.stringify(url(compile("spatial"))))));
 let checked=false;
 const searched={visible:0,reachable:0,arrived:0};
 for(let seed=42;seed<1000&&!checked;seed++){
  unwrap(wasm.init_campaign());
  let log=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1,2]"));
  const scout=log.units.find(u=>u.team_id===0&&u.archetype==="scout");
  const preview=(ids,target)=>unwrap(wasm.campaign_preview_salvage_approach(JSON.stringify({unit_ids:ids,target_cell_id:Number(target)})));
  const candidates=log.loot.filter(l=>!l.claimed&&l.id===l.container_id&&salvageDistance(l.pos,scout.pos)>1);
  if(!candidates.length)continue;
  searched.visible++;
  const planned=candidates.flatMap(item=>{
   const plan=lootApproach([scout],item.pos,preview);
   if(!plan?.target)return [];
   const route=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[scout.id],targets:[Number(plan.target)]})));
   const steps=route.legs[0].steps?.length;
   return steps>0&&steps<=scout.movement_range*2?[{item,plan,steps}]:[];
  }).sort((a,b)=>a.steps-b.steps);
  if(!planned.length)continue;
  searched.reachable++;
  const {item,plan}=planned[0];
  let command=1n;
  const submit=(moves,loot=[])=>unwrap(wasm.campaign_submit_formed(command++,BigInt(unwrap(wasm.campaign_revision())),JSON.stringify({moves,loot}))).resolved_turn;
  let arrived=scout;
  for(let i=0;i<2&&arrived&&salvageDistance(arrived.pos,item.pos)>1;i++){
   log=submit([{unit_ids:[scout.id],to_cell_id:Number(plan.target)}]);
   arrived=log.units.find(u=>u.id===scout.id);
  }
  if(!arrived||salvageDistance(arrived.pos,item.pos)!==1)continue;
  searched.arrived++;
  assert.equal(arrived.inventory_used,0);
  const sealed=log.loot.find(l=>l.id===item.id&&!l.claimed&&l.progress<l.required);
  if(!sealed)continue;
  for(let i=sealed.progress;i<sealed.required;i++){
   if(!log.units.some(u=>u.id===scout.id)||!log.loot.some(l=>l.id===item.id&&!l.claimed&&l.progress<l.required))break;
   log=submit([],[{unit_id:scout.id,loot_id:item.id,cargo_cell:null}]);
  }
  const opened=log.loot.find(l=>l.id===item.id);
  if(!opened||opened.claimed||opened.progress!==opened.required||!log.units.some(u=>u.id===scout.id))continue;
  assert.equal(log.units.find(u=>u.id===scout.id).inventory_used,0);
  checked=true;
 }
 assert.ok(checked,"No safe click-to-loot approach fixture: "+JSON.stringify(searched));
}

// Initial formation spacing reserves turning room, so make an actual
// singleton scout move into an adjacent cell before testing cargo handoff.
const adjacentScoutTargets=(log,scout,recipient)=>{
 const occupied=new Set(log.units.flatMap(u=>u.occupied_cells??[u.pos]).map(p=>p.id));
 const loot=new Set(log.loot.filter(l=>!l.claimed).map(l=>l.pos.id));
 return JSON.parse(wasm.hex_window(0,0,log.grid_radius)).cells
  .filter(p=>salvageDistance(p,recipient.pos)===1&&!occupied.has(p.id)&&!loot.has(p.id)&&salvageDistance(p,scout.pos)<=scout.movement_range)
  .filter(p=>{
   const route=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[scout.id],targets:[Number(p.id)]})));
   return route.legs[0].steps?.length>0&&route.legs[0].steps.length<=scout.movement_range;
  });
};
const approachScout=(scout,target)=>unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify({moves:[{unit_ids:[scout.id],to_cell_id:Number(target.id)}]}))).resolved_turn;
// Deliberate salvage: a scout can reach a visible sealed container without
// recovering it, must open it over several turns, then choose cargo placement.
{
const hexDistance=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
let fixture;
for(let seed=0;seed<500&&!fixture;seed++){
 unwrap(wasm.init_campaign());
 const log=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1,2]"));
 const u=log.units.find(u=>u.team_id===0&&u.archetype==="scout");
 const recipient=log.units.find(v=>v.team_id===0&&v.id!==u.id);
 if(log.units.some(e=>e.team_id!==0&&hexDistance(e.pos,u.pos)<=10))continue;
 const target=adjacentScoutTargets(log,u,recipient).find(p=>log.loot.some(l=>!l.claimed&&l.required>=2&&hexDistance(l.pos,p)<=1&&hexDistance(l.pos,recipient.pos)<=1));
 if(!target)continue;
 const approached=approachScout(u,target);
 const collector=approached.units.find(v=>v.id===u.id);
 if(!collector||collector.pos.id!==target.id||!approached.units.some(v=>v.id===recipient.id))continue;
 const loot=approached.loot.find(l=>!l.claimed&&l.required>=2&&hexDistance(l.pos,collector.pos)<=1&&hexDistance(l.pos,recipient.pos)<=1);
 if(loot)fixture={unit:collector,recipient,loot,seed};
}
assert.ok(fixture,"No safe salvage fixture");
const {unit:collector,recipient,loot:container}=fixture;
assert.equal(container.value,0);
assert.equal(container.module,null);
assert.equal(container.size,0);
let revision=1n,command=2n;
const submit=(loot=[],moves=[])=>unwrap(wasm.campaign_submit_formed(command++,revision,JSON.stringify({moves,loot})));
const actRaw=(action,rev=revision)=>JSON.parse(wasm.campaign_cargo_action(rev,JSON.stringify(action)));
const act=action=>{const r=actRaw(action);assert.equal(r.ok,true,JSON.stringify(r));revision++;return r.value;};
const rejected=actRaw({type:"take",unit_id:recipient.id,loot_id:container.id,cell:0});
assert.equal(rejected.ok,false,"cannot collect unopened salvage");
assert.equal(unwrap(wasm.campaign_revision()),String(revision));
let reply=submit();
assert.equal(reply.status,"accepted");revision++;
assert.equal(reply.resolved_turn.units.find(u=>u.id===collector.id).inventory_used,0);
assert.equal(reply.resolved_turn.loot.find(l=>l.id===container.id).progress,0);
for(let progress=1;progress<=container.required;progress++){
 reply=submit([{unit_id:collector.id,loot_id:container.id,cargo_cell:null}]);
 assert.equal(reply.status,"accepted");revision++;
 const log=reply.resolved_turn;
 assert.equal(log.loot.find(l=>l.id===container.id).progress,progress);
 assert.equal(log.units.find(u=>u.id===collector.id).inventory_used,0);
 assert.ok(!log.events.some(e=>e.type==="loot_recovered"&&e.unit_id===collector.id));
}
const revealed=reply.resolved_turn.loot.find(l=>l.id===container.id);
assert.ok(revealed.value>0);
const openedTurn=reply.resolved_turn.turn;
const formationsBefore=unwrap(wasm.campaign_deployment_status()).formations;
// The opener is not the recipient. The adjacent dreadnaught takes the item.
const take={type:"take",unit_id:recipient.id,loot_id:container.id,cell:2};
assert.equal(actRaw({...take,unit_id:99999}).ok,false);
const collectedLog=act(take);
assert.equal(collectedLog.turn,openedTurn);
assert.equal(collectedLog.events.some(e=>e.type==="turn_start"),false);
const collected=collectedLog.units.find(u=>u.id===recipient.id);
assert.equal(collected.inventory_used,1);
assert.equal(collected.cargo[0].cell,2);
assert.equal(collectedLog.loot.find(l=>l.id===container.id).claimed,true);
assert.equal(actRaw(take,revision-1n).ok,false,"stale revision");
assert.equal(actRaw(take).ok,false,"already collected");
assert.equal(unwrap(wasm.campaign_revision()),String(revision));
const ledger=unwrap(wasm.campaign_deployment_status());
assert.equal(ledger.ships.find(s=>s.unit_id===recipient.id).cash_cargo,revealed.value);
assert.equal(ledger.ships.find(s=>s.unit_id===collector.id).cash_cargo,0);
assert.equal(ledger.secured_cash,0);
assert.equal(unwrap(wasm.campaign_state()).credits,200);
assert.ok(campaignMessages(collectedLog.events,new Map([[recipient.id,2]])).some(m=>m.includes("recovered "+revealed.value+" CR")));
assert.equal(actRaw({type:"move",unit_id:recipient.id,loot_id:container.id,cell:99}).ok,false);
const repacked=act({type:"move",unit_id:recipient.id,loot_id:container.id,cell:0});
assert.equal(repacked.turn,openedTurn);
assert.equal(repacked.units.find(u=>u.id===recipient.id).cargo[0].cell,0);
const transfer=act({type:"transfer",from_unit:recipient.id,to_unit:collector.id,loot_id:container.id,cell:0});
assert.equal(transfer.turn,openedTurn);
assert.equal(transfer.units.find(u=>u.id===recipient.id).inventory_used,0);
assert.equal(transfer.units.find(u=>u.id===collector.id).cargo[0].value,revealed.value);
let movedLedger=unwrap(wasm.campaign_deployment_status());
assert.equal(movedLedger.ships.find(s=>s.unit_id===recipient.id).cash_cargo,0);
assert.equal(movedLedger.ships.find(s=>s.unit_id===collector.id).cash_cargo,revealed.value);
const discard=act({type:"move",unit_id:collector.id,loot_id:container.id,cell:null});
assert.equal(discard.turn,openedTurn);
assert.equal(discard.units.find(u=>u.id===collector.id).inventory_used,0);
assert.ok(discard.loot.some(l=>!l.claimed&&l.progress===l.required&&l.value===revealed.value&&l.pos.id===collector.pos.id));
assert.equal(unwrap(wasm.campaign_deployment_status()).ships.find(s=>s.unit_id===collector.id).cash_cargo,0);
assert.deepEqual(unwrap(wasm.campaign_deployment_status()).formations,formationsBefore);
assert.equal(unwrap(wasm.campaign_revision()),String(revision));
assert.equal(submit().resolved_turn.turn,openedTurn+1);
console.log("Immediate salvage, different adjacent recipient, placement, rearrangement, transfer, jettison, revisions and ledger verified (seed "+fixture.seed+")");
}

// Two adjacent ships each open a different nearby credit container. A transfer
// onto a populated cell must release the source cell and conserve the ledger.
{
 let start,first,second;
 let revision=1n,command=2n;
 const submit=(moves,loot=[])=>{const reply=unwrap(wasm.campaign_submit_formed(command++,revision++,JSON.stringify({moves,loot})));assert.equal(reply.status,"accepted");return reply.resolved_turn;};
 for(let seed=42;seed<1500&&!second;seed++){
  unwrap(wasm.init_campaign());
  const initial=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1,2]"));
  const u=initial.units.find(u=>u.id===1),v=initial.units.find(u=>u.id===2);
  if(initial.units.some(e=>e.team_id!==0&&Math.min(salvageDistance(e.pos,u.pos),salvageDistance(e.pos,v.pos))<=10))continue;
  const containers=initial.loot.filter(l=>!l.claimed&&l.id===l.container_id);
  const target=adjacentScoutTargets(initial,u,v).find(p=>containers.some(a=>salvageDistance(a.pos,p)<=1&&containers.some(b=>b.id!==a.id&&salvageDistance(b.pos,v.pos)<=1)));
  if(!target)continue;
  start=approachScout(u,target);
  if(!start.units.some(s=>s.id===u.id&&s.pos.id===target.id)||!start.units.some(s=>s.id===v.id))continue;
  first=start.loot.find(a=>!a.claimed&&a.id===a.container_id&&salvageDistance(a.pos,target)<=1&&start.loot.some(b=>!b.claimed&&b.id===b.container_id&&b.id!==a.id&&salvageDistance(b.pos,v.pos)<=1));
  second=first&&start.loot.find(b=>!b.claimed&&b.id===b.container_id&&b.id!==first.id&&salvageDistance(b.pos,v.pos)<=1);
 }
 assert.ok(first&&second,"No safe adjacent credit containers");
 const a={unit_id:1,loot_id:first.id,cargo_cell:null},b={unit_id:2,loot_id:second.id,cargo_cell:null};
 let opened=start;
 for(let i=0;i<Math.max(first.required,second.required);i++){
  const orders=[a,b].filter(o=>{const item=opened.loot.find(l=>l.id===o.loot_id);return item.progress<item.required;});
  if(orders.length)opened=submit([],orders);
 }
 const openedTurn=opened.turn;
 const value=id=>opened.loot.find(l=>l.id===id).value;
 const total=value(first.id)+value(second.id);
 assert.ok(value(first.id)>0&&value(second.id)>0);
 const act=action=>{const log=unwrap(wasm.campaign_cargo_action(revision++,JSON.stringify(action)));assert.equal(log.turn,openedTurn);return log;};
 act({type:"take",unit_id:1,loot_id:first.id,cell:0});
 act({type:"take",unit_id:2,loot_id:second.id,cell:0});
 const merged=act({type:"transfer",from_unit:1,to_unit:2,loot_id:first.id,cell:0});
 const recipient=merged.units.find(u=>u.id===2);
 assert.equal(merged.units.find(u=>u.id===1).inventory_used,0);
 assert.equal(recipient.inventory_used,1);
 assert.equal(recipient.cargo.length,1);
 assert.equal(recipient.cargo[0].value,total);
 assert.equal(recipient.cargo[0].loot_id,second.id);
 const ledger=()=>unwrap(wasm.campaign_deployment_status());
 assert.equal(ledger().ships.find(s=>s.unit_id===1).cash_cargo,0);
 assert.equal(ledger().ships.find(s=>s.unit_id===2).cash_cargo,total);
 const jettisoned=act({type:"move",unit_id:2,loot_id:second.id,cell:null});
 assert.equal(ledger().ships.find(s=>s.unit_id===2).cash_cargo,0);
 const floating=jettisoned.loot.find(l=>!l.claimed&&l.value===total&&l.pos.id===recipient.pos.id);
 assert.ok(floating);
 const retaken=act({type:"take",unit_id:1,loot_id:floating.id,cell:0});
 assert.equal(retaken.units.find(u=>u.id===1).cargo[0].value,total);
 assert.equal(ledger().ships.find(s=>s.unit_id===1).cash_cargo,total);
 assert.equal(ledger().secured_cash,0);
 assert.equal(unwrap(wasm.campaign_state()).credits,200);
 console.log("Credit stacking, cell release, adjacency, jettison and cash ledger verified");
}

await import("./verify-equipment-fitting.mjs");
