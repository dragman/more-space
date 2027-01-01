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
const shard = process.env.SMOKE_SHARD || "all";
assert.ok(["all","1","2"].includes(shard), "Invalid SMOKE_SHARD");
const artifactDir = shard === "all" ? "browser-artifacts" : "browser-artifacts/shard-"+shard;
const shardOne = new Set(["title screen boot","standalone preview boot","all-in capital deployment and permanent loss","deterministic scene salvage approach"]);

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
 if(shard !== "all" && (shardOne.has(name) ? "1" : "2") !== shard) return;
 const start = performance.now();
 try { return await run(); }
 finally { console.log(`[smoke] ${name}: ${((performance.now()-start)/1000).toFixed(1)}s`); }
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
 fs.mkdirSync(artifactDir,{recursive:true});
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
  const wasm=await import("../pkg/more_space.js");
  wasm.initSync({module:fs.readFileSync(path.join(__dirname,"../pkg/more_space_bg.wasm"))});
  browser=await chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  await phase("title screen boot",async()=>{
   page=await tracedPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+"/campaign-3d.html");
   const start=page.locator("#startGame");
   await page.waitForFunction(()=>!document.querySelector("#startGame").disabled,null,{timeout});
   assert.equal(await page.locator("#startScreen").isVisible(),true);
   await page.waitForFunction(()=>document.querySelector("#startScreen").classList.contains("shader-title"),null,{timeout});
   await page.screenshot({path:path.join(artifactDir,"title-screen.png")});
   await start.click();
   await page.locator("#campaignPanel").waitFor({state:"visible",timeout});
   assert.equal(await page.locator("#startScreen").isVisible(),false);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("standalone preview boot",async()=>{
   // Still verify the old bookmark and real model loading. The complete
   // standalone replay, environments, and screenshots are the full suite.
   page=await tracedPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+"/sim.html?test=1&testFleet=1");
   await page.waitForURL("**/experiment.html?test=1&testFleet=1");
   const canvas=await ready(page);
   const clusteredCapable=await canvas.evaluate(c=>{
    const gl=c.getContext("webgl2");
    return !!(gl&&gl.getExtension("EXT_color_buffer_float")&&gl.getExtension("EXT_float_blend")&&gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER,gl.HIGH_FLOAT)?.precision);
   });
   assert.equal(await canvas.getAttribute("data-lighting-mode"),clusteredCapable?"clustered":"legacy");
   assert.equal(await canvas.getAttribute("data-lighting-budget"),clusteredCapable?"16":"2");
   const active=Number(await canvas.getAttribute("data-test-lighting-active"));
   assert.ok(active>0&&active<=(clusteredCapable?16:2),"fitted weapon muzzles use the light pool");
   console.log("Tactical lighting:",{clusteredCapable,active});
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
  await phase("campaign-scale browser route preview",async()=>{
   const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
   unwrap(wasm.init_campaign());
   const log=unwrap(wasm.campaign_deploy(42n,"[1,2]"));
   assert.equal(log.grid_radius,48);
   const scout=log.units.find(u=>u.team_id===0&&u.archetype==="scout");
   const occupied=new Set(log.units.flatMap(u=>(u.occupied_cells??[u.pos]).map(c=>c.id)));
   const cells=JSON.parse(wasm.hex_window(0,0,log.grid_radius)).cells;
   const target=cells.filter(c=>distance(c,{q:0,r:0})<=42&&!occupied.has(c.id))
    .sort((a,b)=>distance(b,scout.pos)-distance(a,scout.pos))[0];
   assert.ok(distance(target,scout.pos)>=48,"long-distance campaign destination");
   page=await tracedPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   let crashed=false;page.on("crash",()=>{crashed=true;});
   await page.goto(base+`/campaign-3d.html?seed=42&test=1&testFleet=1&lite=1&testTargetCell=${target.id}`);
   await page.locator("#deployBtn").click();
   const canvas=await ready(page);
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").click();
   await positionCampaignCamera(page,canvas,target.id);
   const point=await projectedTarget(page,"testDestination");
   const start=performance.now();
   await page.mouse.move(point.x,point.y);
   await page.mouse.click(point.x,point.y);
   await waitOrder(page,target.id);
   console.log(`[smoke] long route order: ${((performance.now()-start)/1000).toFixed(2)}s, distance ${distance(target,scout.pos)}`);
   assert.equal(await canvas.getAttribute("data-turn"),"0");
   const selected=await canvas.getAttribute("data-selected-units");
   await page.keyboard.press("Escape");
   assert.equal(await canvas.getAttribute("data-order-count"),"0");
   assert.deepEqual(JSON.parse(await canvas.getAttribute("data-test-routes")),[]);
   assert.equal(await canvas.getAttribute("data-selected-units"),selected);
   assert.equal(await canvas.getAttribute("data-turn"),"0");
   assert.equal(await page.locator("#holdBtn").isDisabled(),true);
   assert.equal(await page.locator("#holdBtn").isVisible(),false);
   assert.equal(await canvas.getAttribute("data-error"),null);
   assert.equal(crashed,false);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("deterministic hostile contact interrupts exploration",async()=>{
   const wasm=await import("../pkg/more_space.js");
   const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
   unwrap(wasm.init_campaign());
   const log=unwrap(wasm.campaign_deploy_contact_fixture());
   const scout=log.units.find(u=>u.team_id===0);
   const sensorDistance=(a,b)=>Math.sqrt((a.q-b.q)**2+(a.q-b.q)*(a.r-b.r)+(a.r-b.r)**2);
   const enemies=log.units.filter(u=>u.team_id!==0).sort((a,b)=>sensorDistance(a.pos,scout.pos)-sensorDistance(b.pos,scout.pos));
   assert.ok(enemies.length);
   assert.ok(enemies.every(u=>sensorDistance(u.pos,scout.pos)>scout.visible_radius));
   const target=enemies[0].pos;
   page=await tracedPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:"no-preference"});
   const errors=watchErrors(page);
   await page.goto(base+`/campaign-3d.html?seed=42&test=1&testFleet=1&lite=1&testContact=1&testTargetCell=${target.id}`);
   await page.locator('#campaignContent input[data-ship-id="2"]').uncheck();
   await page.locator("#deployBtn").tap();
   const canvas=await ready(page);
   assert.equal(await canvas.getAttribute("data-mode"),"exploration");
   await positionCampaignCamera(page,canvas,target.id);
   const destination=await projectedTarget(page,"testDestination");
   await page.touchscreen.tap(destination.x,destination.y);
   await page.waitForFunction(()=>{
    const d=document.querySelector("#scene").dataset;
    return d.mode==="tactical"&&d.autoAdvancing==="false"&&d.playing==="false"&&Number(d.turn)>0;
   },null,{timeout,polling:100});
   assert.match(await page.locator("#modeReason").textContent(),/hostil|contact|combat detected/i);
   const propulsion=await canvas.getAttribute("data-test-propulsion");
   console.log("Browser propulsion diagnostics (campaign exploration)",propulsion);
   assert.ok(propulsion,"propulsion instrumentation available");
   const flags=JSON.parse(propulsion);
   assert.equal(flags.reducedMotion,false);
   assert.equal(flags.skipAnimations,false);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("all-in capital deployment and permanent loss",async()=>{
   const fixture=await capitalPoseFixture();
   page=await tracedPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+`/campaign-3d.html?seed=${fixture.seed}&test=1&lite=1&testCapitalPose=1&testTargetCell=${fixture.target}`);
   await page.locator("#allInBtn").waitFor();
   assert.equal(await page.locator('input[data-ship-id]').count(),0);
   assert.match(await page.locator("#campaignContent").innerText(),/◈ 200 CR/);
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
   assert.equal(await page.locator("#unitList .fleet-tile button").count(),1);
   assert.match(await page.locator("#unitList").textContent(),/Capital ship #3/);
   assert.match(await page.locator("#campaignTacticalStatus").textContent(),/ALL IN/);
   await assertCapitalPose(canvas,capitalId,fixture.capital);
   await positionCampaignCamera(page,canvas,fixture.target);
   const destination=await projectedTarget(page,"testDestination");
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").click();
   await page.mouse.click(destination.x,destination.y);
   await waitOrder(page,fixture.pivot);
   // Submit and cancel in the same task, before playback has a chance to
   // complete. The committed canonical pose must still be reconciled.
   await canvas.evaluate(c=>{
    document.querySelector("#endTurn").click();
    if(c.dataset.playing!=="true")throw Error("Expected committed playback");
    const cancel=document.querySelector("#holdBtn");
    if(cancel.disabled)throw Error("Cancellation disabled during playback");
    cancel.click();
    if(c.dataset.orderCount!=="0")throw Error("Order not cancelled");
   });
   await waitTurn(page,1);
   await assertCapitalPose(canvas,capitalId,fixture.moved);
   await page.screenshot({path:path.join(artifactDir,"capital-moved.png")});
   page.once("dialog",d=>d.accept());
   await page.locator("#abandonBtn").click();
   assert.equal(await page.locator("#campaignPanel h1").textContent(),"Campaign over");
   assert.equal(await page.locator("#returnHangarBtn").count(),0);
   assert.equal(await page.getByRole("button",{name:"Start new campaign"}).isEnabled(),true);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("deterministic salvage and cargo interaction",async()=>{
   const wasm=await import("../pkg/more_space.js");
   const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
   unwrap(wasm.init_campaign());
   const log=unwrap(wasm.campaign_deploy_credit_stacking_fixture());
   const unit=log.units.find(u=>u.id===1);
   const item=log.loot.find(l=>l.pos.id===unit.pos.id);
   assert.ok(item);
   page=await tracedPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
   const errors=watchErrors(page);
   await page.goto(base+"/campaign-3d.html?seed=42&test=1&testFleet=1&lite=1&testSalvage=1");
   await page.locator("#deployBtn").tap();
   const canvas=await ready(page);
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").tap();
   await page.locator("#combatLogBtn").tap();
   await page.locator("#unitList .fleet-tile button").first().tap();
   await page.locator("#closeCombatLog").tap();
   await page.locator("#lootBtn").tap();
   assert.equal(await page.locator("#lootList").isVisible(),false);
   await page.locator("#closeLoot").tap();
   await page.locator("#salvageBtn").tap();
   const opening=page.locator(`[data-container-id="${item.container_id}"] button`).filter({hasText:/Open with.*scout/i});
   await opening.tap();
   await page.locator("#holdBtn").tap();
   assert.equal(await canvas.getAttribute("data-turn"),"0");
   assert.equal(await page.locator("#holdBtn").isDisabled(),true);
   assert.equal(await page.locator("#holdBtn").isVisible(),false);
   await page.locator("#salvageBtn").tap();
   await opening.tap();
   for(let turn=1;turn<=item.required;turn++){
    await page.locator("#endTurn").tap();
    await waitTurn(page,turn);
   }
   if(!await page.locator("#lootDialog").isVisible())await page.locator("#salvageBtn").tap();
   await page.locator("#lootDialog").waitFor({state:"visible"});
   const source=page.locator(`[data-source="loot:${item.id}"]`);
   const dread=page.locator('[data-cargo-unit="2"][data-cell="0"]');
   await source.dragTo(dread,{force:true});
   assert.ok((await dread.getAttribute("data-source"))?.startsWith("cargo:"));
   assert.equal(await source.count(),0);
   assert.equal(await canvas.getAttribute("data-turn"),String(item.required));
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("deterministic browser extraction lifecycle",async()=>{
   page=await tracedPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+"/campaign-3d.html?seed=42&test=1&testFleet=1&lite=1&testExtraction=1");
   await page.locator('input[data-ship-id="2"]').uncheck();
   await page.locator("#deployBtn").click();
   const canvas=await ready(page);
   const target=await projectedTarget(page,"testExit");
   // A pointer release outside the canvas must not poison subsequent clicks.
   await canvas.evaluate(el=>{
    el.dispatchEvent(new PointerEvent("pointerdown",{pointerId:91,pointerType:"touch",bubbles:true}));
    document.body.dispatchEvent(new PointerEvent("pointerup",{pointerId:91,pointerType:"touch",bubbles:true}));
    el.dispatchEvent(new PointerEvent("pointerdown",{pointerId:92,pointerType:"touch",bubbles:true}));
    window.dispatchEvent(new Event("blur"));
   });
   await page.mouse.click(target.x,target.y);
   if(await canvas.getAttribute("data-mode")==="tactical"){
    await waitOrder(page,target.id);
    await page.locator("#endTurn").click();
   }
   await waitTurn(page,1);
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").click();
   await page.locator("#chargeBtn").click();
   const charging=page.locator('.unit-activity[data-unit-id="1"][data-kind="charge"]');
   await charging.waitFor({state:"visible"});
   // Escape also works when the charge button, not the canvas, has focus.
   await page.keyboard.press("Escape");
   assert.equal(await charging.count(),0);
   assert.deepEqual(JSON.parse(await canvas.getAttribute("data-extraction-orders")),[]);
   assert.equal(await canvas.getAttribute("data-turn"),"1");
   await page.locator("#chargeBtn").click();
   assert.equal(await page.locator("#chargeBtn").getAttribute("aria-label"),"Undo charge order");
   await page.locator("#chargeBtn").click();
   assert.equal(await charging.count(),0);
   await page.locator("#chargeBtn").click();
   await page.locator("#endTurn").click();
   await page.locator("#campaignPanel").waitFor({state:"visible"});
   assert.match(await page.locator("#campaignPanel h1").textContent(),/Expedition 1 settled/);
   await page.locator("#returnHangarBtn").click();
   assert.equal(await page.locator(".hangar-account").getAttribute("aria-label"),"Credits: 200 CR");
   assert.equal(await page.locator(".campaign-header").isVisible(),false);
   assert.equal(await page.locator('input[data-ship-id="1"]').isEnabled(),true);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("deterministic scene salvage approach",async()=>{
   const wasm=await import("../pkg/more_space.js");
   const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
   unwrap(wasm.init_campaign());
   const log=unwrap(wasm.campaign_deploy_salvage_approach_fixture());
   const item=log.loot[0];
   const scout=log.units.find(u=>u.id===1);
   assert.equal(distance(scout.pos,item.pos),2);
   page=await tracedPage({viewport:{width:960,height:720}});
   const errors=watchErrors(page);
   await page.goto(base+"/campaign-3d.html?seed=42&test=1&testFleet=1&lite=1&testSalvageApproach=1");
   await page.locator("#deployBtn").click();
   const canvas=await ready(page);
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").click();
   await page.locator("#combatLogBtn").click();
   await page.locator("#unitList .fleet-tile button").first().click();
   await page.locator("#closeCombatLog").click();
   const handle=await page.waitForFunction(id=>{
    const p=JSON.parse(document.querySelector("#scene").dataset.testLootTargets||"{}")[id];
    return p&&document.elementFromPoint(p.x,p.y)===document.querySelector("#scene")?p:null;
   },item.container_id,{timeout});
   const point=await handle.jsonValue();await handle.dispose();
   await page.mouse.click(point.x,point.y);
   assert.ok(Number(await canvas.getAttribute("data-order-count"))>0);
   await page.locator("#endTurn").click();
   await waitTurn(page,1);
   const positions=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
   assert.ok(distance(positions["1"].to,item.pos)<=1);
   await page.locator('.unit-activity[data-unit-id="1"][data-kind="unlock"]').waitFor({state:"visible"});
   assert.deepEqual(errors,[]);
   await page.close();
  });
  console.log("Fast desktop and mobile campaign smoke passed");
 } catch(e) {
  // No success screenshots or arbitrary sleeps: only collect visual evidence
  // when a test fails, and bound how long capture can delay a failure.
  fs.writeFileSync(path.join(artifactDir,"fast-smoke-console.json"),JSON.stringify(diagnostics,null,2));
  if(page&&!page.isClosed()){
   const state=await page.evaluate(()=>({url:location.href,scene:{...document.querySelector("#scene")?.dataset},status:document.body.innerText.slice(0,12000)})).catch(e=>({error:String(e)}));
   fs.writeFileSync(path.join(artifactDir,"fast-smoke-state.json"),JSON.stringify(state,null,2));
   console.error("[smoke] failure state",JSON.stringify(state));
   await page.screenshot({path:path.join(artifactDir,"fast-smoke-failure.png"),timeout:5000}).catch(()=>{});
   await page.context().tracing.stop({path:path.join(artifactDir,"fast-smoke-trace.zip")}).catch(e=>console.error("Trace capture failed",e));
  }
  throw e;
 } finally { if(browser) await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
