// The per-commit browser gate. Domain and rendering-data assertions live in
// verify-3d-data.mjs / verify-campaign-3d.mjs; exhaustive browser interactions
// and visual evidence are still available in the full, on-demand suite.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
function assertHullBounds(bounds,dimensions){
 assert.ok(bounds,"rendered mesh bounds available");
 const width=bounds.width/(dimensions.width*2.3),length=bounds.length/(dimensions.length*2.3);
 assert.ok(width>0&&length>0&&width<=1.005&&length<=1.005,"mesh fits physical hull");
 assert.ok(Math.abs(Math.max(width,length)-1)<.005,"uniform fit uses available hull space");
 for(const actual of [bounds.centreX,bounds.centreZ,bounds.bottom])
  assert.ok(Math.abs(actual)<.01,`mesh centre or bottom offset: ${actual}`);
}

const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const base = "http://127.0.0.1:4173/more-space";
const timeout = 45000;
const distance = (a, b) => Math.max(Math.abs(a.q-b.q), Math.abs(a.r-b.r), Math.abs(a.q+a.r-b.q-b.r));

async function capitalPoseFixture(){
 const wasm=await import("../pkg/more_space.js");
 const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
 unwrap(wasm.init_capital_campaign());
 const initial=unwrap(wasm.campaign_deploy_capital_pose_fixture());
 const capital=initial.units.find(u=>u.team_id===0&&u.archetype==="capital");
 const reach=unwrap(wasm.campaign_preview_reachability(JSON.stringify({unit_ids:[capital.id]})));
 const occupied=new Set(capital.occupied_cells.map(c=>c.id));
 const candidate=d=>d.pose_indices.find(i=>!reach.poses[i].uncertain);
 const destination=reach.destinations.find(d=>{
  const i=candidate(d);
  return !occupied.has(d.cell.id)&&i!==undefined&&reach.poses[i].steps<=reach.step_budget&&reach.poses[i].heading!==capital.heading;
 });
 assert.ok(destination,"exposed reachable capital footprint with changed heading");
 const target=destination.cell,pose=reach.poses[candidate(destination)];
 const reply=unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify({moves:[{unit_ids:[capital.id],to_cell_id:Number(pose.pivot.id),arrival_heading:pose.heading}]})));
 const moved=reply.resolved_turn?.units.find(u=>u.id===capital.id);
 assert.ok(moved);
 assert.equal(moved.heading,pose.heading);
 const resolved=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[capital.id],targets:[]})));
 assert.equal(resolved.origin.id,pose.pivot.id);
 return {seed:42,target:target.id,pivot:pose.pivot.id,capital,moved};
}
async function assertCapitalPose(canvas,id,unit){
 assertHullBounds(JSON.parse(await canvas.getAttribute("data-test-model-bounds"))[id],unit.hull_dimensions);
 const pose=JSON.parse(await canvas.getAttribute("data-test-model-poses"))[id];
 const yaw={north_east:Math.PI/6,east:Math.PI/2,south_east:5*Math.PI/6,south_west:-5*Math.PI/6,west:-Math.PI/2,north_west:-Math.PI/6}[unit.heading];
 const spacing=2.3*Math.sqrt(3),offset=(unit.hull_dimensions.length-1)*spacing/2,sign=Math.sin(yaw)<0?-1:1;
 const x=spacing*(unit.pos.q+unit.pos.r/2)+sign*Math.sin(yaw)*offset;
 const z=2.3*1.5*unit.pos.r+sign*Math.cos(yaw)*offset;
 assert.ok(Math.hypot(pose.x-x,pose.z-z)<.01,"capital centre matches canonical pose");
 assert.ok(Math.cos(pose.yaw-yaw)>.99999,"capital heading matches canonical pose");
}
async function phase(name, run) {
 const start = performance.now();
 try { return await run(); }
 finally { console.log(`[smoke] ${name}: ${((performance.now()-start)/1000).toFixed(1)}s`); }
}

// Select an extraction within one scout move using the actual build. This
// keeps the smoke independent of campaign map size and procedural balance.
async function extractionSeed() {
 const wasm = await import("../pkg/more_space.js");
 wasm.initSync({module:fs.readFileSync(path.join(__dirname,"../pkg/more_space_bg.wasm"))});
 const unwrap = s => { const r = JSON.parse(s); assert.equal(r.ok,true,s); return r.value; };
 for (let seed = 42; seed < 1200; seed += 6) {
  unwrap(wasm.init_campaign());
  const log = unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1]"));
  if (log.environment.kind !== "deep") continue;
  const scout = log.units.find(u=>u.team_id===0);
  if(log.units.some(u=>u.team_id!==0&&distance(u.pos,scout.pos)<=scout.visible_radius+2))continue;
  const occupied = new Set(log.units.map(u=>u.pos.id));
  const target = log.exits.map(e=>e.pos).filter(c=>!occupied.has(c.id))
   .sort((a,b)=>distance(a,scout.pos)-distance(b,scout.pos))[0];
  if (!target || distance(target,scout.pos)>scout.movement_range) continue;
  const preview = unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[scout.id],targets:[Number(target.id)]})));
  if (!preview.legs[0].steps?.length || preview.legs[0].steps.length>scout.movement_range) continue;
  const move = unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify({moves:[{unit_ids:[scout.id],to_cell_id:Number(target.id)}]})));
  if (!move.resolved_turn?.units.some(u=>u.id===scout.id&&u.pos.id===target.id)) continue;
  const charge = JSON.parse(wasm.campaign_submit_formed(2n,1n,JSON.stringify({moves:[],extraction:[{unit_ids:[scout.id],start:true}]})));
  if (charge.ok&&charge.value.resolved_turn?.events.some(e=>e.type==="unit_exited"&&e.unit_id===scout.id)) {
   console.log(`[smoke] extraction fixture seed ${seed}`);
   return seed;
  }
 }
 throw Error("No short deterministic extraction fixture found");
}

// Two opening turns show a partial progress mask without another browser boot.
async function cargoFixture(){
 const wasm=await import("../pkg/more_space.js");
 const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
 for(let seed=0;seed<1000;seed++){
  unwrap(wasm.init_campaign());
  const log=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1,2]"));
  const [scout,dread]=log.units.filter(u=>u.team_id===0);
  if(log.units.some(u=>u.team_id!==0&&distance(u.pos,scout.pos)<=10))continue;
  const occupied=new Set(log.units.flatMap(u=>u.occupied_cells??[u.pos]).map(c=>c.id));
  const loot=new Set(log.loot.filter(l=>!l.claimed).map(l=>l.pos.id));
  const candidates=JSON.parse(wasm.hex_window(0,0,log.grid_radius)).cells
   .filter(c=>distance(c,dread.pos)===1&&distance(c,scout.pos)<=scout.movement_range&&!occupied.has(c.id)&&!loot.has(c.id));
  for(const target of candidates){
   const item=log.loot.find(l=>l.required===2&&distance(l.pos,target)===1&&distance(l.pos,dread.pos)===1);
   if(!item)continue;
   const route=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[scout.id],targets:[Number(target.id)]})));
   if(!route.legs[0].steps?.length||route.legs[0].steps.length>scout.movement_range)continue;
   const resolved=unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify({moves:[{unit_ids:[scout.id],to_cell_id:Number(target.id)}]}))).resolved_turn;
   if(resolved.units.some(u=>u.id===scout.id&&u.pos.id===target.id)&&resolved.units.some(u=>u.id===dread.id)&&resolved.loot.some(l=>l.id===item.id&&!l.claimed&&l.progress===0))return {seed,id:item.id,required:item.required,target:target.id};
   break;
  }
 }
 throw Error("No adjacent cargo fixture");
}
// Pick the exploration stop and subsequent combat turn using the exact
// canonical movement and visibility rules rather than a hardcoded old route.
async function combatFixture(){
 const wasm=await import("../pkg/more_space.js");
 const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
 const contacts=log=>log.units.filter(e=>e.team_id!==0&&e.hp>0&&log.units.some(u=>{
  const q=u.pos.q-e.pos.q,r=u.pos.r-e.pos.r;
  return u.team_id===0&&u.hp>0&&q*q+q*r+r*r<=u.visible_radius*u.visible_radius;
 }));
 for(const seed of new Set([92,247,...Array.from({length:80},(_,i)=>42+i)])){
  unwrap(wasm.init_campaign());
  let initial=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1,2]"));
  if(contacts(initial).length)continue;
  const ids=initial.units.filter(u=>u.team_id===0).map(u=>u.id);
  const anchor=unwrap(wasm.campaign_deployment_status()).formations[0].anchor;
  const nearest=initial.units.filter(u=>u.team_id!==0).sort((a,b)=>distance(a.pos,anchor)-distance(b.pos,anchor))[0];
  const cells=JSON.parse(wasm.hex_window(0,0,initial.grid_radius)).cells;
  const occupied=new Set(initial.units.flatMap(u=>u.occupied_cells??[u.pos]).map(p=>p.id));
  // A visible salvage click opens the loot interaction, not a move order.
  const salvageClicks=new Set(initial.loot.filter(l=>!l.claimed).map(l=>l.pos.id));
  const candidates=cells.filter(c=>distance(c,anchor)>=6&&distance(c,anchor)<=10&&!occupied.has(c.id)&&!salvageClicks.has(c.id))
   .sort((a,b)=>distance(a,nearest.pos)-distance(b,nearest.pos)||distance(a,anchor)-distance(b,anchor)||a.q-b.q||a.r-b.r);
  // Prefer previously verified routes, but still validate against canonical rules.
  const preferredId=seed===92?"193273528364":seed===247?"73014444058":null;
  if(preferredId){const preferred=cells.find(c=>c.id===preferredId);if(preferred&&!salvageClicks.has(preferred.id)&&!occupied.has(preferred.id)){const index=candidates.findIndex(c=>c.id===preferredId);if(index>=0)candidates.splice(index,1);candidates.unshift(preferred);}}
  for(const target of candidates.slice(0,3)){
   unwrap(wasm.init_campaign());
   initial=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1,2]"));
   const preview=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:ids,targets:[Number(target.id)]})));
   if(!preview.legs[0].steps||preview.legs[0].steps.length<3)continue;
   let firstContact=0,log=initial;
   for(let turn=1;turn<=Math.min(10,preview.legs[0].steps.length);turn++){
    const reply=unwrap(wasm.campaign_submit_formed(BigInt(turn),BigInt(turn-1),JSON.stringify({moves:[{unit_ids:ids,to_cell_id:Number(target.id)}]})));
    if(!reply.resolved_turn){
     console.log("[smoke] combat candidate rejected",JSON.stringify({seed,target:target.id,turn,reply}));
     break;
    }
    log=reply.resolved_turn;
    if(!ids.every(id=>log.units.some(u=>u.id===id))||!log.events.some(e=>e.type==="unit_moved"&&ids.includes(e.unit_id)))break;
    const shot=log.events.some(e=>e.type==="attack"&&(ids.includes(e.attacker_id)||ids.includes(e.target_id)));
    if(!firstContact&&contacts(log).length){if(shot||turn<2)break;firstContact=turn;}
    if(shot&&firstContact&&turn>firstContact){
     console.log(`[smoke] combat fixture seed ${seed}, target ${target.id}, contact ${firstContact}, combat ${turn}`);
     return {seed,target:target.id,contactTurn:firstContact,combatTurn:turn};
    }
   }
  }
 }
 throw Error("No deterministic exploration/combat fixture");
}
function watchErrors(page) {
 const errors=[];
 page.on("pageerror", e=>errors.push(e.message));
 page.on("console", m=>{if(m.type()==="error"&&/shader|webgl|effect/i.test(m.text())) errors.push(m.text());});
 return errors;
}
async function ready(page, modelCount=2) {
 await page.waitForFunction(()=>document.querySelector("#scene")?.dataset.ready==="true",null,{timeout,polling:100});
 const canvas=page.locator("#scene");
 assert.equal(await canvas.getAttribute("data-models-loaded"),String(modelCount));
 assert.equal(await canvas.getAttribute("data-error"),null);
 return canvas;
}
async function projectedTarget(page,key) {
 const handle=await page.waitForFunction(key=>{
  const canvas=document.querySelector("#scene"), raw=canvas.dataset[key];
  if(!raw)return null;
  const p=JSON.parse(raw);
  return document.elementFromPoint(p.x,p.y)===canvas?p:null;
 },key,{timeout,polling:100});
 try { return await handle.jsonValue(); } finally { await handle.dispose(); }
}
// Camera gestures belong in a separate control-scheme smoke suite.
async function positionCampaignCamera(page,canvas,targetId){
 const before=Number((await canvas.getAttribute("data-camera")).split(":")[2]);
 await canvas.evaluate((c,{radius,targetId})=>{
  c.dataset.testCameraRadius=String(radius);
  if(targetId)c.dataset.testCameraFocusCell=targetId;
 },{radius:before*1.6**3,targetId});
 await page.waitForFunction(before=>{
  const d=document.querySelector("#scene").dataset;
  return d.testCameraRadius===undefined&&d.testCameraFocusCell===undefined&&Number(d.camera.split(":")[2])>before+.01;
 },before,{timeout,polling:100});
}
async function waitOrder(page,id) {
 await page.waitForFunction(id=>document.querySelector("#scene").dataset.order===id,id,{timeout,polling:100});
}
async function waitTurn(page,turn) {
 await page.waitForFunction(turn=>{
  const d=document.querySelector("#scene").dataset;
  return d.turn===String(turn)&&d.playing==="false";
 },turn,{timeout,polling:100});
 assert.equal(await page.locator("#scene").getAttribute("data-error"),null);
}

(async()=>{
 fs.mkdirSync("browser-artifacts",{recursive:true});
 let browser,page;
 const diagnostics=[];
 async function tracedPage(options){
  // Functional smoke tests skip animation unless explicitly opted in.
  const p=await browser.newPage({reducedMotion:"reduce",...options});
  await p.context().tracing.start({screenshots:true,snapshots:true,sources:false});
  p.on('console',m=>diagnostics.push({type:m.type(),text:m.text()}));
  p.on('pageerror',e=>diagnostics.push({type:'pageerror',text:String(e)}));
  return p;
 }
 try {
  const seed=await phase("WASM fixture",extractionSeed);
  const combat=await phase("WASM combat fixture",combatFixture);
  browser=await chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  await phase("standalone preview boot",async()=>{
   // Still verify the old bookmark and real model loading. The complete
   // standalone replay, environments, and screenshots are the full suite.
   page=await tracedPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+"/sim.html?test=1&testFleet=1&lite=1");
   await page.waitForURL("**/experiment.html?test=1&testFleet=1&lite=1");
   const canvas=await ready(page);
   const models=JSON.parse(await canvas.getAttribute("data-test-models"));
   assert.equal(models["1"],"scout");
   assert.equal(models["2"],"dreadnaught");
   // The preview now uses the canonical fleet spawn and physical sensor radius.
   const wasm=await import("../pkg/more_space.js");
   const initialised=JSON.parse(wasm.init_campaign());
   assert.equal(initialised.ok,true);
   const deployed=JSON.parse(wasm.campaign_deploy(42n,"[1,2]"));
   assert.equal(deployed.ok,true);
   const log=deployed.value;
   // Actual loaded model transform must match the canonical body axis.
   const dread=log.units.find(u=>u.team_id===0&&u.archetype==="dreadnaught");
   const occupancy=JSON.parse(await canvas.getAttribute("data-test-occupancy")).filter(o=>o.id===dread.id);
   assert.equal(dread.occupied_cells.length,2);
   assert.deepEqual(new Set(occupancy.map(o=>o.cell)),new Set(dread.occupied_cells.map(c=>c.id)));
   const bounds=JSON.parse(await canvas.getAttribute("data-test-model-bounds"));
   assert.deepEqual(dread.hull_dimensions,{length:2,width:1});
   assertHullBounds(bounds[dread.id],dread.hull_dimensions);
   const scout=log.units.find(u=>u.team_id===0&&u.archetype==="scout");
   assert.deepEqual(scout.hull_dimensions,{length:1,width:1});
   assertHullBounds(bounds[scout.id],scout.hull_dimensions);
   const forward=JSON.parse(await canvas.getAttribute("data-test-model-forward"))[dread.id];
   const axis=dread.occupied_cells.filter(c=>c.id!==dread.pos.id).map(c=>{
    const q=c.q-dread.pos.q,r=c.r-dread.pos.r;
    const x=Math.sqrt(3)*(q+r/2),z=1.5*r,n=Math.hypot(x,z);
    return (x*forward.x+z*forward.z)/n;
   });
   assert.ok(Math.max(...axis.map(Math.abs))>.999);
   // Sensor geometry includes physically traversable clearance, while
   // canonical beliefs and orderable coordinates retain their original radius.
   assert.ok(log.manoeuvre_radius>log.grid_radius);
   const cells=JSON.parse(wasm.hex_window(0,0,log.manoeuvre_radius)).cells;
   const orderable=JSON.parse(wasm.hex_window(0,0,log.grid_radius)).cells;
   const visible=cells.filter(c=>log.units.some(u=>{
    if(u.team_id!==0||u.hp<=0)return false;
    const q=c.q-u.pos.q,r=c.r-u.pos.r;
    return q*q+q*r+r*r<=u.visible_radius*u.visible_radius;
   }));
   assert.ok(visible.length>0);
   assert.equal(await canvas.getAttribute("data-visible-cells"),String(visible.length));
   const orderableIds=new Set(orderable.map(c=>c.id));
   const clearance=visible.find(c=>!orderableIds.has(c.id));
   assert.ok(clearance,"fixture must observe the clearance band");
   const rejected=JSON.parse(wasm.campaign_preview_route(JSON.stringify({unit_ids:[scout.id],targets:[Number(clearance.id)]})));
   assert.equal(rejected.ok,false,"clearance must not be a legal movement destination");
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("desktop campaign move and extract",async()=>{
   let checkpoint=performance.now();
   const mark=name=>{const now=performance.now();console.log(`[smoke] desktop / ${name}: ${((now-checkpoint)/1000).toFixed(1)}s`);checkpoint=now;};
   // Normal desktop renderer, including visual effects and one animated
   // movement. A smaller viewport reduces software-rendering work.
   page=await tracedPage({viewport:{width:1024,height:768},deviceScaleFactor:1});
   mark("browser page creation");
   const errors=watchErrors(page);
   await page.goto(base+`/campaign.html?seed=${seed}&test=1&testFleet=1&renderer=babylon`);
   await page.waitForURL(`**/campaign-3d.html?seed=${seed}&test=1&testFleet=1&renderer=babylon`);
   await page.locator("#deployBtn").waitFor();
   assert.match(await page.locator("#campaignContent").innerText(),/Credits: 200 CR/);
   await page.waitForFunction(()=>document.querySelector("#capitalInspection")?.dataset.model==="capital",null,{timeout});
   mark("hangar load and capital inspection");
   assert.match(await page.locator("#fittingShip").innerText(),/Capital ship/);
   assert.equal(await page.locator("#allInBtn").isEnabled(),true);
   assert.equal(await page.locator('input[data-ship-id="3"]').count(),0,"capital ship cannot be selected as escort");
   await page.locator('[data-inspect-ship="1"]').click();
   assert.equal(await page.locator("[data-fitting-slot]").count(),5);
   assert.equal(await page.locator('[data-fitting-slot^="weapon-"]').count(),2);
   await page.locator('[data-inspect-ship="2"]').click();
   assert.equal(await page.locator("[data-fitting-slot]").count(),9);
   assert.equal(await page.locator('input[data-ship-id="1"]').isChecked(),true);
   assert.equal(await page.locator('input[data-ship-id="2"]').isChecked(),true);
   await page.locator('input[data-ship-id="2"]').uncheck();
   mark("fitting interactions");
   await page.locator("#deployBtn").click();
   const canvas=await ready(page);
   mark("deployment and scene readiness");
   assert.equal(await canvas.getAttribute("data-deployment-seed"),String(seed));
   assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["1"],"scout");
   assert.equal(await page.locator("#unitList .fleet-row").count(),1);
   await page.locator("#lootBtn").click();
   assert.equal(await page.locator("#lootDialog").isVisible(),true);
   assert.equal(await page.locator("#cargoGrid .cargo-cell").count(),4);
   await page.keyboard.press("Escape");
   assert.equal(await page.locator("#lootDialog").isVisible(),false);
   mark("cargo dialog interactions");
   const target=await projectedTarget(page,"testExit");
   await page.mouse.click(target.x,target.y);
   await waitTurn(page,1);
   mark("exit projection and movement playback");
   assert.equal(await canvas.getAttribute("data-mode"),"exploration");
   await page.locator("#modeBtn").click();
   assert.equal(await page.locator("#modeBtn").getAttribute("aria-label"),"Resume exploration");
   assert.equal(await canvas.getAttribute("data-auto-advancing"),"false");
   assert.ok(Number(await canvas.getAttribute("data-friendly-trail-steps"))>0);
   assert.equal(await page.locator("#settleBtn").isVisible(),false);
   assert.equal(await page.locator("#chargeBtn").isEnabled(),true);
   await page.locator("#chargeBtn").click();
   const charging=page.locator('.unit-activity[data-unit-id="1"][data-kind="charge"]');
   await charging.waitFor({state:"visible"});
   assert.equal(await charging.getAttribute("data-phase"),"queued");
   assert.match(await charging.innerText(),/Queued/);
   await page.locator("#cancelChargeBtn").click();
   assert.equal(await charging.count(),0);
   await page.locator("#chargeBtn").click();
   await charging.waitFor({state:"visible"});
   mark("extraction queue and cancellation");
   await page.locator("#endTurn").click();
   await page.locator("#campaignPanel").waitFor({state:"visible"});
   assert.match(await page.locator("#campaignPanel h1").textContent(),/Expedition 1 settled/);
   mark("extraction resolution and settlement");
   await page.locator("#returnHangarBtn").click();
   assert.match(await page.locator("#campaignContent").innerText(),/Expeditions: 1/);
   assert.deepEqual(errors,[]);
   mark("return to hangar");
   await page.close();
   mark("page close");
  });
  await phase("all-in capital deployment and permanent loss",async()=>{
   const fixture=await capitalPoseFixture();
   page=await tracedPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+`/campaign-3d.html?seed=${fixture.seed}&test=1&lite=1&testCapitalPose=1&testTargetCell=${fixture.target}`);
   await page.locator("#allInBtn").waitFor();
   assert.equal(await page.locator('input[data-ship-id]').count(),0);
   assert.match(await page.locator("#campaignContent").innerText(),/Credits: 200 CR/);
   assert.equal(await page.locator("#deployBtn").isDisabled(),true);
   page.once("dialog",d=>d.dismiss());
   await page.locator("#allInBtn").click();
   assert.equal(await page.locator("#campaignPanel").isVisible(),true);
   page.once("dialog",d=>d.accept());
   await page.locator("#allInBtn").click();
   const canvas=await ready(page,3);
   const models=JSON.parse(await canvas.getAttribute("data-test-models"));
   const capitalId=Object.keys(models).find(id=>models[id]==="capital");
   assert.ok(capitalId,"capital GLB loaded");
   assertHullBounds(JSON.parse(await canvas.getAttribute("data-test-model-bounds"))[capitalId],{length:4,width:3});
   assert.equal(await page.locator("#unitList .fleet-row").count(),1);
   assert.match(await page.locator("#unitList").textContent(),/Capital ship #3/);
   assert.match(await page.locator("#campaignTacticalStatus").textContent(),/ALL IN/);
   await assertCapitalPose(canvas,capitalId,fixture.capital);
   await positionCampaignCamera(page,canvas,fixture.target);
   const destination=await projectedTarget(page,"testDestination");
   await page.mouse.click(destination.x,destination.y);
   if(await canvas.getAttribute("data-mode")==="tactical"){await waitOrder(page,fixture.pivot);await page.locator("#endTurn").click();}
   await waitTurn(page,1);
   await assertCapitalPose(canvas,capitalId,fixture.moved);
   await page.screenshot({path:"browser-artifacts/capital-moved.png"});
   page.once("dialog",d=>d.accept());
   await page.locator("#abandonBtn").click();
   assert.equal(await page.locator("#campaignPanel h1").textContent(),"Campaign over");
   assert.equal(await page.locator("#returnHangarBtn").count(),0);
   assert.equal(await page.getByRole("button",{name:"Start new campaign"}).isEnabled(),true);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("continuous exploration until hostile contact",async()=>{
   page=await tracedPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true});
   const errors=watchErrors(page);
   await page.goto(base+`/campaign-3d.html?seed=${combat.seed}&test=1&testFleet=1&lite=1&testTargetCell=${combat.target}`);
   await page.locator("#deployBtn").tap();
   const canvas=await ready(page);
   assert.equal(await canvas.getAttribute("data-mode"),"exploration");
   await positionCampaignCamera(page,canvas,combat.target);
   const target=await projectedTarget(page,"testDestination");
   await page.touchscreen.tap(target.x,target.y);
   await page.waitForFunction(()=>{
    const d=document.querySelector("#scene").dataset;
    return Number(d.turn)>=2&&d.mode==="tactical"&&d.playing==="false";
   },null,{timeout,polling:100});
   assert.equal(await canvas.getAttribute("data-turn"),String(combat.contactTurn));
   assert.equal(await canvas.getAttribute("data-auto-advancing"),"false");
   const overlays=JSON.parse(await canvas.getAttribute("data-test-travel-overlays"));
   assert.deepEqual(overlays,Array.from({length:combat.contactTurn},(_,i)=>({turn:i+1,perception:true,route:true})));
   assert.deepEqual(JSON.parse(await canvas.getAttribute("data-test-visual-continuity")).failures,[]);
   assert.match(await page.locator("#modeReason").innerText(),/New hostile contact/);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("mobile formation, combat playback and fleet controls",async()=>{
   page=await tracedPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:"reduce"});
   const errors=watchErrors(page);
   // The compact rival fleets now start well apart. A purposeful five-turn
   // approach to a hunter provides real combat without artificially close spawns.
   await page.goto(base+`/campaign-3d.html?seed=${combat.seed}&test=1&testFleet=1&lite=1&testTargetCell=${combat.target}`);
   const group=page.locator('select[data-formation-ship="2"]');
   await group.locator("..").locator("summary").click();
   await group.selectOption("2");
   assert.equal(await group.inputValue(),"2");
   await group.selectOption("1");
   await page.locator("#deployBtn").tap();
   const canvas=await ready(page);
   assert.equal(await page.locator("#fleetPanel").isVisible(),false);
   assert.deepEqual(JSON.parse(await canvas.getAttribute("data-selected-units")),[1,2]);
   assert.equal(await canvas.getAttribute("data-formation-count"),"1");
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").tap();
   // One real touchscreen order, then the persistent route flies five turns.
   // Reduced motion avoids adding animation time to the CI browser gate.
   // Position the camera independently of gesture recognition.
   await positionCampaignCamera(page,canvas,combat.target);
   const before=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
   // Camera and layout can update on different frames. Require a stable,
   // hittable projection before sending the actual touchscreen input.
   const target=await page.evaluate(async timeout=>{
    const deadline=performance.now()+timeout;
    let previous="",stable=0;
    while(performance.now()<deadline){
     await new Promise(resolve=>requestAnimationFrame(resolve));
     const canvas=document.querySelector("#scene"),d=canvas.dataset;
     const p=JSON.parse(d.testDestination||"null"),r=canvas.getBoundingClientRect();
     const state=JSON.stringify([d.camera,p,r.x,r.y,r.width,r.height,innerWidth,innerHeight,visualViewport?.scale]);
     if(p&&document.elementFromPoint(p.x,p.y)===canvas){
      stable=state===previous?stable+1:0;
      if(stable>=3)return p;
     }else stable=0;
     previous=state;
    }
    throw Error("Mobile destination projection did not settle");
   },timeout);
   await page.touchscreen.tap(target.x,target.y);
   assert.equal(await canvas.getAttribute("data-pending-destination"),target.id);
   assert.equal(await canvas.getAttribute("data-order-count"),"0");
   await page.touchscreen.tap(target.x,target.y);
   try {
    await waitOrder(page,target.id);
   } catch(error) {
    console.error("[smoke] mobile destination",JSON.stringify({target,actual:await canvas.getAttribute("data-order"),camera:await canvas.getAttribute("data-camera"),projection:await canvas.getAttribute("data-test-destination")}));
    throw error;
   }
   let aligned;
   for(let turn=1;turn<=combat.combatTurn;turn++){
    await page.locator("#endTurn").tap();
    await waitTurn(page,turn);
    if(turn===1)aligned=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
   }
   // The same browser session exercises the real combat renderer.
   assert.ok(Number(await canvas.getAttribute("data-combat-shot-count"))>0);
   assert.equal(await canvas.getAttribute("data-combat-rendered"),"true");
   assert.equal(await page.locator(".combat-effects").isVisible(),false);
   const after=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
   const delta=id=>[after[id].to.q-before[id].to.q,after[id].to.r-before[id].to.r];
   // Initial alignment may reposition physical centres; subsequent rigid
   // rotations preserve their relative centre vector up to 60-degree turns.
    const relative=positions=>[positions["2"].centre.q-positions["1"].centre.q,positions["2"].centre.r-positions["1"].centre.r];
    let offset=relative(aligned);
    const finalOffset=relative(after);
    const rotations=[];
    for(let i=0;i<6;i++){
      rotations.push(offset);
      offset=[offset[0]+offset[1],-offset[0]];
    }
    assert.ok(rotations.some(([q,r])=>q===finalOffset[0]&&r===finalOffset[1]),"formation geometry changed");
   assert.notDeepEqual(delta("1"),[0,0]);
   await page.locator("#fleetToggleBtn").tap();
   assert.equal(await page.locator("#unitList .fleet-row").count(),2);
   await page.locator("#unitList .fleet-row").last().tap();
   assert.equal(await page.locator("#fleetPanel").isVisible(),false);
   assert.deepEqual(JSON.parse(await canvas.getAttribute("data-selected-units")),[2]);
   await page.locator("#lootBtn").tap();
   assert.equal(await page.locator("#lootDialog").isVisible(),true);
   assert.equal(await page.locator("#cargoGrid .cargo-cell").count(),8);
   await page.locator("#closeLoot").tap();
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("instant cargo mouse and touch drag",async()=>{
   const {seed,id,required,target}=await cargoFixture();
   page=await tracedPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:"reduce"});
   const errors=watchErrors(page);
   await page.goto(base+`/campaign-3d.html?seed=${seed}&test=1&testFleet=1&lite=1&testTargetCell=${target}`);
   await page.locator("#deployBtn").tap();
   const canvas=await ready(page);
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").tap();
   await page.locator("#fleetToggleBtn").tap();
   await page.locator("#unitList .fleet-row").first().tap();
   assert.deepEqual(JSON.parse(await canvas.getAttribute("data-selected-units")),[1]);
   const adjacent=await projectedTarget(page,"testDestination");
   await page.touchscreen.tap(adjacent.x,adjacent.y);
   assert.equal(await canvas.getAttribute("data-pending-destination"),adjacent.id);
   assert.equal(await canvas.getAttribute("data-order-count"),"0");
   await page.touchscreen.tap(adjacent.x,adjacent.y);
   await waitOrder(page,adjacent.id);
   await page.locator("#endTurn").tap();
   await waitTurn(page,1);
   const positions=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
   assert.equal(distance(positions["1"].to,positions["2"].to),1);
   const point=await page.evaluate(async({id,timeout})=>{
    const deadline=performance.now()+timeout;
    let previous="",stable=0;
    while(performance.now()<deadline){
     await new Promise(resolve=>requestAnimationFrame(resolve));
     const canvas=document.querySelector("#scene");
     const p=JSON.parse(canvas.dataset.testLootTargets||"{}")[id];
     const state=JSON.stringify([canvas.dataset.camera,p,canvas.getBoundingClientRect()]);
     if(p&&document.elementFromPoint(p.x,p.y)===canvas){
      stable=state===previous?stable+1:0;
      if(stable>=3)return p;
     }else stable=0;
     previous=state;
    }
    throw Error("Salvage projection did not settle");
   },{id,timeout});
   await page.touchscreen.tap(point.x,point.y);
   const unlocking=page.locator('.unit-activity[data-unit-id="1"][data-kind="unlock"]');
   await unlocking.waitFor({state:"visible"});
   assert.equal(await unlocking.getAttribute("data-phase"),"queued");
   assert.equal(await unlocking.getAttribute("data-progress"),"0");
   await page.locator("#endTurn").tap();
   await waitTurn(page,2);
   assert.equal(await unlocking.getAttribute("data-phase"),"active");
   assert.equal(await unlocking.getAttribute("data-progress"),"1");
   const continuity=JSON.parse(await canvas.getAttribute("data-test-visual-continuity"));
   assert.ok(continuity.checks>0,"unchanged scene objects must span rendered turn boundaries");
   assert.deepEqual(continuity.failures,[],"persistent scene meshes must remain ready and retain identity at the turn boundary");
   assert.equal(await unlocking.getAttribute("data-required"),String(required));
   assert.equal(await unlocking.evaluate(el=>el.style.getPropertyValue("--activity-progress")),"50%");
   // HUD must be above its actual projected ship, and not part of the command bar.
   const checkAnchor=async()=>{
     const state=await page.evaluate(()=>{
       const c=document.querySelector("#scene"),el=document.querySelector('.unit-activity[data-unit-id="1"]');
       const p=JSON.parse(c.dataset.testShipPositions)["1"],r=el.getBoundingClientRect();
       return {dx:Math.abs(r.x+r.width/2-p.x),dy:p.y-r.bottom};
     });
     assert.ok(state.dx<8&&state.dy>=0&&state.dy<35,JSON.stringify(state));
   };
   await checkAnchor();
   await page.locator("#modeBtn").tap();
   assert.equal(await canvas.getAttribute("data-mode"),"exploration");
   await waitTurn(page,required+1);
   assert.equal(await canvas.getAttribute("data-mode"),"exploration");
   assert.equal(await canvas.getAttribute("data-auto-advancing"),"false");
   assert.equal(await unlocking.getAttribute("data-phase"),"ready");
   assert.equal(await unlocking.evaluate(el=>el.style.getPropertyValue("--activity-progress")),"100%");
   assert.ok(Number(await canvas.getAttribute("data-open-loot-count"))>0);
   assert.match(await page.locator("#lootBtn").innerText(),/Loot ready/);
   await page.locator("#lootDialog").waitFor({state:"visible"});
   const source=page.locator(`[data-source="loot:${id}"]`);
   const dread=page.locator('[data-cargo-unit="2"][data-cell="0"]');
   const scout=page.locator('[data-cargo-unit="1"][data-cell="0"]');
   // This is a real pointer drag, not a simulated click or direct WASM call.
   await source.dragTo(dread,{force:true});
   const cargoKey=await dread.getAttribute("data-source");
   assert.ok(cargoKey?.startsWith("cargo:"),"Collected item must occupy destination cargo cell");
   assert.equal(await source.count(),0);
   assert.equal(await canvas.getAttribute("data-turn"),String(required+1));
   // Touch drag between ships using the same pointer implementation.
   await dread.scrollIntoViewIfNeeded();await scout.scrollIntoViewIfNeeded();
   const a=await dread.boundingBox(),b=await scout.boundingBox();
   assert.ok(a&&b);
   const cdp=await page.context().newCDPSession(page);
   const start={x:a.x+a.width/2,y:a.y+a.height/2},end={x:b.x+b.width/2,y:b.y+b.height/2};
   await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[start]});
   for(let i=1;i<=5;i++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:start.x+(end.x-start.x)*i/5,y:start.y+(end.y-start.y)*i/5}]});
   await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
   assert.equal(await scout.getAttribute("data-source"),cargoKey,"Transferred item must retain its identity");
   assert.equal(await dread.getAttribute("data-source"),null,"Source cargo cell must be vacated");
   assert.equal(await canvas.getAttribute("data-turn"),String(required+1));
   await page.locator("#closeLoot").tap();
   assert.deepEqual(errors,[]);
   await page.close();
  });
  console.log("Fast desktop and mobile campaign smoke passed");
 } catch(e) {
  // No success screenshots or arbitrary sleeps: only collect visual evidence
  // when a test fails, and bound how long capture can delay a failure.
  fs.writeFileSync("browser-artifacts/fast-smoke-console.json",JSON.stringify(diagnostics,null,2));
  if(page&&!page.isClosed()){
   const state=await page.evaluate(()=>({url:location.href,scene:{...document.querySelector("#scene")?.dataset},status:document.body.innerText.slice(0,12000)})).catch(e=>({error:String(e)}));
   fs.writeFileSync("browser-artifacts/fast-smoke-state.json",JSON.stringify(state,null,2));
   console.error("[smoke] failure state",JSON.stringify(state));
   await page.screenshot({path:"browser-artifacts/fast-smoke-failure.png",timeout:5000}).catch(()=>{});
   await page.context().tracing.stop({path:"browser-artifacts/fast-smoke-trace.zip"}).catch(e=>console.error("Trace capture failed",e));
  }
  throw e;
 } finally { if(browser) await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
