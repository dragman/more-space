const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const timeout=45000;
async function wheelZoom(page,canvas,delta){
 const r=await canvas.boundingBox();assert.ok(r);
 const before=Number((await canvas.getAttribute("data-camera")).split(":")[2]);
 await page.mouse.move(r.x+r.width/2,r.y+r.height/2);
 await page.mouse.wheel(0,delta);
 await page.waitForFunction(({before,delta})=>(Number(document.querySelector("#scene").dataset.camera.split(":")[2])-before)*Math.sign(delta)>.01,{before,delta},{timeout,polling:100});
}

async function projectedTarget(page,key){
 const handle=await page.waitForFunction(key=>{
  const canvas=document.querySelector("#scene"),raw=canvas.dataset[key];
  if(!raw)return null;
  const p=JSON.parse(raw);
  return document.elementFromPoint(p.x,p.y)===canvas?p:null;
 },key,{timeout:45000});
 try{return await handle.jsonValue();}finally{await handle.dispose();}
}

(async()=>{
 const browser=await chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
 let page;
 try {
  page=await browser.newPage({viewport:{width:1280,height:900}});
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if(m.type()==="error"&&/shader|webgl|effect/i.test(m.text()))errors.push(m.text());});
  await page.goto("http://127.0.0.1:4173/more-space/sim.html?test=1");
  await page.waitForURL("**/experiment.html?test=1");
  const canvas=page.locator("#scene");
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true",null,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-models-loaded"),"2");
  assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["1"],"scout");
  assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["2"],"dreadnaught");
  assert.equal(await canvas.getAttribute("data-visible-cells"),"161");
  assert.equal(await canvas.getAttribute("data-selected"),"2");
  assert.equal(await canvas.getAttribute("data-environment"),"orbit");
  const spawnHeadings=JSON.parse(await canvas.getAttribute("data-test-headings"));
  assert.notEqual(spawnHeadings["1"],spawnHeadings["2"]);
  const aligned=(yaw,forward)=>Math.abs(forward.x-Math.sin(yaw))<1e-5&&Math.abs(forward.z-Math.cos(yaw))<1e-5;
  const forward=JSON.parse(await canvas.getAttribute("data-test-model-forward"));
  assert.ok(aligned(spawnHeadings["1"],forward["1"]));
  assert.ok(aligned(spawnHeadings["2"],forward["2"]));
  await page.screenshot({path:"browser-artifacts/3d-preview-dreadnought.png"});
  await wheelZoom(page,canvas,-300);
  await page.waitForTimeout(300);
  await page.screenshot({path:"browser-artifacts/majadroid-dreadnought.png"});
  assert.ok(Number(await canvas.getAttribute("data-occupancy-count"))>=2);
  assert.ok(Number(await canvas.getAttribute("data-signal-count"))>0);
  assert.ok(await canvas.getAttribute("data-selected-cell"));
  const selectedPoint=JSON.parse(await canvas.getAttribute("data-test-ship-positions"))["2"];
  const cameraBeforeSelect=await canvas.getAttribute("data-camera");
  await page.mouse.click(selectedPoint.x,selectedPoint.y);
  assert.equal(await canvas.getAttribute("data-camera"),cameraBeforeSelect);
  await page.waitForTimeout(400);
  await page.mouse.dblclick(selectedPoint.x,selectedPoint.y);
  await page.waitForFunction(()=>Math.abs(Number(document.querySelector("#scene").dataset.camera.split(":")[2])-20)<.01);
  await page.screenshot({path:"browser-artifacts/tactical-selection.png"});

  await page.locator("#scout").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.selected==="1");
  await page.waitForTimeout(300);
  await page.screenshot({path:"browser-artifacts/3d-preview-scout.png"});
  await wheelZoom(page,canvas,-300);
  await page.waitForTimeout(300);
  await page.screenshot({path:"browser-artifacts/majadroid-scout.png"});
  await page.locator("#scout").click();
  const before=await canvas.getAttribute("data-camera");
  await canvas.dispatchEvent("wheel",{deltaX:30,deltaY:20,deltaMode:0,shiftKey:true});
  await page.waitForFunction(before=>document.querySelector("#scene").dataset.camera!==before,before);
  await page.locator("#scout").click();
  await page.waitForTimeout(300);
  const target=await projectedTarget(page,"testTarget");
  await page.mouse.click(target.x,target.y);
  await page.waitForFunction(id=>document.querySelector("#scene").dataset.order===id,target.id);
  assert.equal(await canvas.getAttribute("data-order-count"),"1");
  // Orders remain visible across selection changes and can be cancelled.
  await page.locator("#dread").click();
  assert.equal(await canvas.getAttribute("data-order-count"),"1");
  await page.locator("#scout").click();
  assert.equal(await canvas.getAttribute("data-order"),target.id);
  await page.screenshot({path:"browser-artifacts/3d-preview-queued-order.png"});
  await page.keyboard.press("Escape");
  assert.equal(await canvas.getAttribute("data-order-count"),"0");
  assert.equal(await page.locator("#endTurn").isDisabled(),true);
  await page.waitForTimeout(300);
  const again=await projectedTarget(page,"testTarget");
  await page.mouse.click(again.x,again.y);
  await page.waitForFunction(id=>document.querySelector("#scene").dataset.order===id,again.id);
  const starting=await page.locator("#endTurn").evaluate(el=>{
   el.click();
   const {playing,playbackPhase,visibleCells,turn}=document.querySelector("#scene").dataset;
   return {playing,playbackPhase,visibleCells,turn,locked:el.disabled};
  });
  assert.deepEqual(starting,{playing:"true",playbackPhase:"movement",visibleCells:"161",turn:"0",locked:true});
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.turn==="1"&&document.querySelector("#scene").dataset.playing==="false");
  console.log("Browser propulsion diagnostics",await canvas.getAttribute("data-test-propulsion"));
  assert.equal(await canvas.getAttribute("data-playback-phase"),"idle");
  assert.ok(Number(await canvas.getAttribute("data-playback-duration"))>=250);
  assert.equal(await canvas.getAttribute("data-error"),null);
  assert.equal(await canvas.getAttribute("data-visible-cells"),"152");
  assert.equal(await canvas.getAttribute("data-order-count"),"0");
  assert.equal(await canvas.getAttribute("data-friendly-trail-count"),"1");
  assert.equal(await canvas.getAttribute("data-friendly-trail-steps"),"1");
  const expectedHeading=Math.atan2(Math.sqrt(3)*(again.to.q-again.from.q+(again.to.r-again.from.r)/2),1.5*(again.to.r-again.from.r));
  await page.waitForFunction(expected=>Math.abs(JSON.parse(document.querySelector("#scene").dataset.testHeadings)["1"]-expected)<1e-8,expectedHeading);
  assert.equal(JSON.parse(await canvas.getAttribute("data-test-headings"))["2"],spawnHeadings["2"]);
  assert.ok(aligned(expectedHeading,JSON.parse(await canvas.getAttribute("data-test-model-forward"))["1"]));
  await page.screenshot({path:"browser-artifacts/3d-preview-last-move.png"});
  await page.locator("#overview").click();
  await page.waitForTimeout(300);
  await page.screenshot({path:"browser-artifacts/3d-preview-overview.png"});
  for(const kind of ["belt","deep"]){
   await page.goto("http://127.0.0.1:4173/more-space/experiment.html?test=1&environment="+kind);
   await page.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true",null,{timeout:45000});
   assert.equal(await canvas.getAttribute("data-environment"),kind);
   assert.equal(await canvas.getAttribute("data-visible-cells"),"161");
   await page.screenshot({path:"browser-artifacts/3d-preview-"+kind+".png"});
  }
  assert.deepEqual(errors,[]);
  console.log("Native 3D preview smoke passed");
 }catch(e){if(page&&!page.isClosed())await page.screenshot({path:"browser-artifacts/3d-preview-failure.png"}).catch(()=>{});throw e;}
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
