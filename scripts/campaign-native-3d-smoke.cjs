const {chromium}=require("playwright");
const assert=require("node:assert/strict");
(async()=>{
 const launch=()=>chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
 let browser=await launch();
 let page=await browser.newPage({viewport:{width:1280,height:900}});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 try{
  await page.goto("http://127.0.0.1:4173/more-space/campaign-3d.html?seed=42&test=1");
  const canvas=page.locator("#scene");
  await page.locator('#campaignContent input[data-ship-id="2"]').uncheck();
  await page.locator("#deployBtn").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true",null,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-models-loaded"),"2");
  assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["1"],"scout");
  assert.equal(await page.locator("#unitList .fleet-row").count(),1);
  assert.equal(await canvas.getAttribute("data-deployment-seed"),"42");
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.testExit);
  const target=JSON.parse(await canvas.getAttribute("data-test-exit"));
  await page.mouse.click(target.x,target.y);
  await page.waitForFunction(id=>document.querySelector("#scene").dataset.order===id,target.id);
  const started=await page.locator("#endTurn").evaluate(el=>{el.click();return {...document.querySelector("#scene").dataset,locked:el.disabled};});
  assert.equal(started.playing,"true");
  assert.equal(started.locked,true);
  assert.equal(started.turn,"0");
  assert.equal(started.playbackDuration,"500");
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.turn==="1"&&document.querySelector("#scene").dataset.playing==="false",null,{timeout:45000});
  assert.equal(await page.locator("#settleBtn").isVisible(),true);
  assert.equal(await page.locator("#endTurn").isDisabled(),true);
  assert.match(await page.locator("#combatNotice").textContent(),/damage/);
  assert.match(await page.locator("#combatNotice").textContent(),/extracted/);
  await page.screenshot({path:"browser-artifacts/native-3d-extracted.png"});
  await page.locator("#settleBtn").click();
  assert.match(await page.locator("#campaignPanel h1").textContent(),/Expedition 1 settled/);
  await page.locator("#returnHangarBtn").click();
  const scout=page.locator(".fleet-card").filter({has:page.locator('input[data-ship-id="1"]')});
  const repair=scout.getByRole("button",{name:/Repair/});
  assert.equal(await repair.isEnabled(),true);
  await repair.click();
  assert.equal(await repair.isDisabled(),true);
  await page.locator("#deployBtn").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true"&&document.querySelector("#scene").dataset.deploymentSeed==="43",null,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-models-loaded"),"2");
  assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["2"],"dreadnaught");
  assert.equal(await page.locator("#unitList .fleet-row").count(),2);
  assert.equal(await canvas.getAttribute("data-turn"),"0");
  const beforeSelect=await canvas.getAttribute("data-camera");
  await page.locator('#unitList .fleet-row[data-unit-id="2"]').click();
  assert.equal(await canvas.getAttribute("data-selected"),"2");
  assert.equal(await canvas.getAttribute("data-camera"),beforeSelect);
  // Pan deliberately away; seed 43 can put both ships in the initial frustum.
  await canvas.dispatchEvent("wheel",{deltaX:4000,deltaY:0,deltaMode:0});
  await page.waitForFunction(()=>!document.querySelector(".selection-edge").hidden);
  await page.screenshot({path:"browser-artifacts/tactical-offscreen.png"});
  await page.locator(".selection-edge").click();
  await page.waitForFunction(()=>document.querySelector(".selection-edge").hidden);
  assert.equal(await canvas.getAttribute("data-selected"),"2");

  assert.equal(await page.locator("#endTurn").isDisabled(),false);
  await page.locator("#endTurn").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.turn==="1"&&document.querySelector("#scene").dataset.playing==="false",null,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-error"),null);
  await page.screenshot({path:"browser-artifacts/native-3d-redeployed.png"});
  assert.deepEqual(errors,[]);
  console.log("Native 3D desktop campaign lifecycle passed");
  // Do not leave a full-resolution SwiftShader scene rendering alongside
  // mobile WebGL on the shared CI runner. Release the entire browser first.
  await browser.close();
  browser=await launch();
  const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:"reduce"});
  page=mobile; // Capture the mobile screen if this phase fails.
  mobile.setDefaultTimeout(60000);
  mobile.on("pageerror",e=>errors.push(e.message));
  await mobile.goto("http://127.0.0.1:4173/more-space/campaign-3d.html?seed=43&test=1&lite=1");
  await mobile.locator("#deployBtn").tap();
  await mobile.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true",null,{timeout:90000});
  assert.equal(await mobile.locator("#fleetPanel").isVisible(),false);
  await mobile.locator("#fleetToggleBtn").tap();
  assert.equal(await mobile.locator("#unitList .fleet-row").count(),2);
  await mobile.locator("#unitList .fleet-row").last().tap();
  assert.equal(await mobile.locator("#fleetPanel").isVisible(),false);
  assert.equal(await mobile.locator("#endTurn").isEnabled(),true);
  await mobile.screenshot({path:"browser-artifacts/native-3d-mobile.png"});
  assert.deepEqual(errors,[]);
  console.log("Native 3D campaign lifecycle and mobile controls passed");
 }catch(e){await page.screenshot({path:"browser-artifacts/native-3d-failure.png"}).catch(()=>{});throw e;}
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
