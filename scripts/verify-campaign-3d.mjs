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
console.log("3D campaign contract: extraction validation, combat, environment and waypoint queues verified");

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
// Two adjacent ships each open a different nearby credit container. A transfer
// onto a populated cell must release the source cell and conserve the ledger.
{
 unwrap(wasm.init_campaign());
 const start=unwrap(wasm.campaign_deploy_credit_stacking_fixture());
 const u=start.units.find(u=>u.id===1),v=start.units.find(u=>u.id===2);
 const first=start.loot.find(l=>l.pos.id===u.pos.id);
 const second=start.loot.find(l=>l.pos.id===v.pos.id);
 let revision=0n,command=1n;
 const submit=(moves,loot=[])=>{const reply=unwrap(wasm.campaign_submit_formed(command++,revision++,JSON.stringify({moves,loot})));assert.equal(reply.status,"accepted");return reply.resolved_turn;};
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

 // Explicit extraction scenario: move, charge, settle, redeploy.
 {
  unwrap(wasm.init_campaign());
  const initial=unwrap(wasm.campaign_deploy_extraction_fixture());
  const scout=initial.units.find(u=>u.team_id===0);
  const target=initial.exits[0].pos;
  const moved=unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify({moves:[{unit_ids:[scout.id],to_cell_id:Number(target.id)}]})));
  assert.equal(moved.status,"accepted");
  assert.equal(moved.resolved_turn.units.find(u=>u.id===scout.id).pos.id,target.id);
  const extracted=unwrap(wasm.campaign_submit_formed(2n,1n,JSON.stringify({moves:[],extraction:[{unit_ids:[scout.id],start:true}]})));
  assert.equal(extracted.status,"accepted");
  assert.ok(extracted.resolved_turn.events.some(e=>e.type==="unit_exited"&&e.unit_id===scout.id));
  const settled=unwrap(wasm.campaign_settle(false));
  assert.deepEqual(settled.returned.map(s=>s.id),[1]);
  const next=unwrap(wasm.campaign_deploy_formed(43n,"[1,2]"));
  assert.equal(next.turn,0);
  assert.equal(next.units.filter(u=>u.team_id===0).length,2);
  console.log("Deterministic extraction, settlement and redeployment verified");
 }
