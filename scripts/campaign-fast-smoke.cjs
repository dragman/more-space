// The per-commit browser gate. Domain and rendering-data assertions live in
// verify-3d-data.mjs / verify-campaign-3d.mjs; exhaustive browser interactions
// and visual evidence are still available in the full, on-demand suite.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const base = "http://127.0.0.1:4173/more-space";
const timeout = 45000;
const distance = (a, b) => Math.max(Math.abs(a.q-b.q), Math.abs(a.r-b.r), Math.abs(a.q+a.r-b.q-b.r));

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
 for(let seed=42;seed<500;seed++){
  unwrap(wasm.init_campaign());
  const log=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1,2]"));
  const own=log.units.filter(u=>u.team_id===0);
  const item=log.loot.find(l=>l.required===2&&own.every(u=>distance(l.pos,u.pos)===1)&&
   log.units.filter(u=>u.team_id!==0).every(u=>distance(u.pos,own[0].pos)>10));
  if(item)return {seed,id:item.id,required:item.required};
 }
 throw Error("No adjacent cargo fixture");
}
function watchErrors(page) {
 const errors=[];
 page.on("pageerror", e=>errors.push(e.message));
 page.on("console", m=>{if(m.type()==="error"&&/shader|webgl|effect/i.test(m.text())) errors.push(m.text());});
 return errors;
}
async function ready(page) {
 await page.waitForFunction(()=>document.querySelector("#scene")?.dataset.ready==="true",null,{timeout,polling:100});
 const canvas=page.locator("#scene");
 assert.equal(await canvas.getAttribute("data-models-loaded"),"2");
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
async function zoomOutTouch(page,canvas){
 const cdp=await page.context().newCDPSession(page);
 const trace=m=>{if(m.text().startsWith("[gesture]"))console.log(m.text());};
 page.on("console",trace);
 try{
  const rect=await canvas.boundingBox();
  assert.ok(rect);
  const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  const before=Number((await canvas.getAttribute("data-camera")).split(":")[2]);
  console.log("[smoke] pinch start",JSON.stringify({rect,before,viewport:await page.evaluate(()=>({width:innerWidth,height:innerHeight,scale:visualViewport?.scale}))}));
  const points=r=>[{x:x-r,y,id:1},{x:x+r,y,id:2}];
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(100)});
  for(let i=1;i<=10;i++){
   await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(100-i*6)});
   await page.waitForTimeout(35);
  }
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await page.waitForFunction(before=>Number(document.querySelector("#scene").dataset.camera.split(":")[2])>before+.01,before,{timeout,polling:100});
  await page.evaluate(async timeout=>{
   const deadline=performance.now()+timeout;let previous="",stable=0;
   while(performance.now()<deadline){
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const c=document.querySelector("#scene"),r=c.getBoundingClientRect();
    const state=JSON.stringify([c.dataset.camera,r.x,r.y,r.width,r.height,visualViewport?.scale]);
    stable=state===previous?stable+1:0;previous=state;
    if(stable>=4)return;
   }
   throw Error("Pinch camera did not settle");
  },timeout);
 }catch(error){console.error("[smoke] pinch failure",JSON.stringify({camera:await canvas.getAttribute("data-camera"),order:await canvas.getAttribute("data-order")}));throw error;}finally{page.off("console",trace);await cdp.detach();}
}
async function wheelZoom(page,canvas,delta){
 const r=await canvas.boundingBox();assert.ok(r);
 const before=Number((await canvas.getAttribute("data-camera")).split(":")[2]);
 await page.mouse.move(r.x+r.width/2,r.y+r.height/2);
 await page.mouse.wheel(0,delta);
 await page.waitForFunction(({before,delta})=>(Number(document.querySelector("#scene").dataset.camera.split(":")[2])-before)*Math.sign(delta)>.01,{before,delta},{timeout,polling:100});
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
 try {
  const seed=await phase("WASM fixture",extractionSeed);
  browser=await chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  await phase("standalone preview boot",async()=>{
   // Still verify the old bookmark and real model loading. The complete
   // standalone replay, environments, and screenshots are the full suite.
   page=await browser.newPage({viewport:{width:960,height:720},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+"/sim.html?test=1&lite=1");
   await page.waitForURL("**/experiment.html?test=1&lite=1");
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
   const cells=JSON.parse(wasm.hex_window(0,0,log.grid_radius)).cells;
   const visible=cells.filter(c=>log.units.some(u=>{
    if(u.team_id!==0||u.hp<=0)return false;
    const q=c.q-u.pos.q,r=c.r-u.pos.r;
    return q*q+q*r+r*r<=u.visible_radius*u.visible_radius;
   }));
   assert.ok(visible.length>0);
   assert.equal(await canvas.getAttribute("data-visible-cells"),String(visible.length));
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("desktop campaign move and extract",async()=>{
   // Normal desktop renderer, including visual effects and one animated
   // movement. A smaller viewport reduces software-rendering work.
   page=await browser.newPage({viewport:{width:1024,height:768},deviceScaleFactor:1});
   const errors=watchErrors(page);
   await page.goto(base+`/campaign.html?seed=${seed}&test=1&renderer=babylon`);
   await page.waitForURL(`**/campaign-3d.html?seed=${seed}&test=1&renderer=babylon`);
   await page.locator("#deployBtn").waitFor();
   assert.match(await page.locator("#campaignContent").innerText(),/Credits: 200 CR/);
   assert.equal(await page.locator("#fittingBudget").innerText(),"0 / 3 fitting points");
   assert.equal(await page.locator("[data-fitting-slot]").count(),3);
   assert.equal(await page.locator('[data-fitting-slot="weapon"]').count(),0);
   await page.locator("#fittingShip").selectOption("2");
   assert.equal(await page.locator("#fittingBudget").innerText(),"0 / 5 fitting points");
   assert.equal(await page.locator("[data-fitting-slot]").count(),5);
   assert.equal(await page.locator('input[data-ship-id="1"]').isChecked(),true);
   assert.equal(await page.locator('input[data-ship-id="2"]').isChecked(),true);
   await page.locator('input[data-ship-id="2"]').uncheck();
   await page.locator("#deployBtn").click();
   const canvas=await ready(page);
   assert.equal(await canvas.getAttribute("data-deployment-seed"),String(seed));
   assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["1"],"scout");
   assert.equal(await page.locator("#unitList .fleet-row").count(),1);
   await page.locator("#lootBtn").click();
   assert.equal(await page.locator("#lootDialog").isVisible(),true);
   assert.equal(await page.locator("#cargoGrid .cargo-cell").count(),4);
   await page.keyboard.press("Escape");
   assert.equal(await page.locator("#lootDialog").isVisible(),false);
   await canvas.focus();
   await page.keyboard.press("Tab");
   assert.equal(await canvas.getAttribute("data-mode"),"tactical");
   await page.keyboard.press("Tab");
   assert.equal(await canvas.getAttribute("data-mode"),"exploration");
   const beforePan=await canvas.getAttribute("data-camera");
   await page.keyboard.down("d");
   try{await page.waitForFunction(before=>document.querySelector("#scene").dataset.camera!==before,beforePan,{timeout});}finally{await page.keyboard.up("d");}
   await page.keyboard.press("f");
   await wheelZoom(page,canvas,120);
   await wheelZoom(page,canvas,-120);
   const target=await projectedTarget(page,"testExit");
   await page.mouse.click(target.x,target.y);
   await waitTurn(page,1);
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
   await page.locator("#endTurn").click();
   await page.locator("#campaignPanel").waitFor({state:"visible"});
   assert.match(await page.locator("#campaignPanel h1").textContent(),/Expedition 1 settled/);
   await page.locator("#returnHangarBtn").click();
   assert.match(await page.locator("#campaignContent").innerText(),/Expeditions: 1/);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("continuous exploration until hostile contact",async()=>{
   page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true});
   const errors=watchErrors(page);
   await page.goto(base+"/campaign-3d.html?seed=247&test=1&lite=1&testTargetCell=73014444058");
   await page.locator("#deployBtn").tap();
   const canvas=await ready(page);
   assert.equal(await canvas.getAttribute("data-mode"),"exploration");
   for(let i=0;i<3;i++)await zoomOutTouch(page,canvas);
   const target=await projectedTarget(page,"testDestination");
   await page.touchscreen.tap(target.x,target.y);
   await page.waitForFunction(()=>{
    const d=document.querySelector("#scene").dataset;
    return Number(d.turn)>=2&&d.mode==="tactical"&&d.playing==="false";
   },null,{timeout,polling:100});
   assert.equal(await canvas.getAttribute("data-turn"),"3");
   assert.equal(await canvas.getAttribute("data-auto-advancing"),"false");
   const overlays=JSON.parse(await canvas.getAttribute("data-test-travel-overlays"));
   assert.deepEqual(overlays,[1,2,3].map(turn=>({turn,perception:true,route:true})));
   assert.match(await page.locator("#modeReason").innerText(),/New hostile contact/);
   assert.deepEqual(errors,[]);
   await page.close();
  });
  await phase("mobile formation, combat playback and fleet controls",async()=>{
   page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:"reduce"});
   const errors=watchErrors(page);
   // The compact rival fleets now start well apart. A purposeful five-turn
   // approach to a hunter provides real combat without artificially close spawns.
   await page.goto(base+"/campaign-3d.html?seed=247&test=1&lite=1&testTargetCell=73014444058");
   const group=page.locator('select[data-formation-ship="2"]');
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
   // Wait for each zoom to reach the rendered scene before issuing another.
   for(let i=0;i<3;i++)await zoomOutTouch(page,canvas);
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
   try {
    await waitOrder(page,target.id);
   } catch(error) {
    console.error("[smoke] mobile destination",JSON.stringify({target,actual:await canvas.getAttribute("data-order"),camera:await canvas.getAttribute("data-camera"),projection:await canvas.getAttribute("data-test-destination")}));
    throw error;
   }
   for(let turn=1;turn<=5;turn++){
    await page.locator("#endTurn").tap();
    await waitTurn(page,turn);
   }
   // The same browser session exercises the real combat renderer.
   assert.ok(Number(await canvas.getAttribute("data-combat-shot-count"))>0);
   assert.equal(await canvas.getAttribute("data-combat-rendered"),"true");
   assert.equal(await page.locator(".combat-effects").isVisible(),false);
   const after=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
   const delta=id=>[after[id].to.q-before[id].to.q,after[id].to.r-before[id].to.r];
   assert.deepEqual(delta("1"),delta("2"));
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
   const {seed,id,required}=await cargoFixture();
   page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:"reduce"});
   const errors=watchErrors(page);
   await page.goto(base+`/campaign-3d.html?seed=${seed}&test=1&lite=1`);
   await page.locator("#deployBtn").tap();
   const canvas=await ready(page);
   if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").tap();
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
   await waitTurn(page,1);
   assert.equal(await unlocking.getAttribute("data-phase"),"active");
   assert.equal(await unlocking.getAttribute("data-progress"),"1");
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
   await waitTurn(page,required);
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
   assert.match(await dread.innerText(),/CR/);
   assert.equal(await source.count(),0);
   assert.equal(await canvas.getAttribute("data-turn"),String(required));
   // Touch drag between ships using the same pointer implementation.
   await dread.scrollIntoViewIfNeeded();await scout.scrollIntoViewIfNeeded();
   const a=await dread.boundingBox(),b=await scout.boundingBox();
   assert.ok(a&&b);
   const cdp=await page.context().newCDPSession(page);
   const start={x:a.x+a.width/2,y:a.y+a.height/2},end={x:b.x+b.width/2,y:b.y+b.height/2};
   await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[start]});
   for(let i=1;i<=5;i++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:start.x+(end.x-start.x)*i/5,y:start.y+(end.y-start.y)*i/5}]});
   await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
   assert.match(await scout.innerText(),/CR/);
   assert.equal(await dread.innerText(),"Empty");
   assert.equal(await canvas.getAttribute("data-turn"),String(required));
   await page.locator("#closeLoot").tap();
   assert.deepEqual(errors,[]);
   await page.close();
  });
  console.log("Fast desktop and mobile campaign smoke passed");
 } catch(e) {
  // No success screenshots or arbitrary sleeps: only collect visual evidence
  // when a test fails, and bound how long capture can delay a failure.
  if(page&&!page.isClosed()) await page.screenshot({path:"browser-artifacts/fast-smoke-failure.png",timeout:5000}).catch(()=>{});
  throw e;
 } finally { if(browser) await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
