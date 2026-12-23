const {chromium}=require("playwright");
const assert=require("node:assert/strict");
async function projectedTarget(page,key){
 const handle=await page.waitForFunction(key=>{
  const canvas=document.querySelector("#scene"),raw=canvas.dataset[key];
  if(!raw)return null;
  const p=JSON.parse(raw);
  return document.elementFromPoint(p.x,p.y)===canvas?p:null;
 },key,{timeout:45000});
 try{return await handle.jsonValue();}finally{await handle.dispose();}
}
// Find a deterministic short extraction fixture using the *actual* WASM
// build. The browser still exercises real clicks, movement, charging and
// settlement; a larger map must not require dozens of travel turns in CI.
async function shortExtractionSeed(){
 const fs=require("node:fs"),path=require("node:path");
 const wasm=await import("../pkg/more_space.js");
 wasm.initSync({module:fs.readFileSync(path.join(__dirname,"../pkg/more_space_bg.wasm"))});
 const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true,s);return r.value;};
 const distance=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
 for(let seed=42;seed<1200;seed+=6){
  unwrap(wasm.init_campaign());
  const log=unwrap(wasm.campaign_deploy_formed(BigInt(seed),"[1]"));
  if(log.environment.kind!=="deep")continue;
  const scout=log.units.find(u=>u.team_id===0);
  const target=log.exits.map(x=>x.pos).filter(c=>!log.units.some(u=>u.pos.id===c.id))
   .sort((a,b)=>distance(a,scout.pos)-distance(b,scout.pos))[0];
  if(!target||distance(target,scout.pos)>scout.movement_range)continue;
  const preview=unwrap(wasm.campaign_preview_route(JSON.stringify({unit_ids:[scout.id],targets:[Number(target.id)]})));
  if(!preview.legs[0].steps?.length||preview.legs[0].steps.length>scout.movement_range)continue;
  const move=unwrap(wasm.campaign_submit_formed(1n,0n,JSON.stringify({moves:[{unit_ids:[scout.id],to_cell_id:Number(target.id)}]})));
  if(!move.resolved_turn?.units.some(u=>u.id===scout.id&&u.pos.id===target.id))continue;
  const charged=JSON.parse(wasm.campaign_submit_formed(2n,1n,JSON.stringify({moves:[],extraction:[{unit_ids:[scout.id],start:true}]})));
  if(!charged.ok||!charged.value.resolved_turn?.events.some(e=>e.type==="unit_exited"&&e.unit_id===scout.id))continue;
  unwrap(wasm.campaign_settle(false));
  const second=unwrap(wasm.campaign_deploy_formed(BigInt(seed+1),"[1,2]"));
  if(second.environment.kind!=="orbit")continue;
  console.log("Campaign smoke fixture seed:",seed);
  return String(seed);
 }
 throw Error("No short deterministic extraction fixture found");
}
(async()=>{
 const seed=await shortExtractionSeed(),nextSeed=String(Number(seed)+1);
 const launch=()=>chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
 let browser=await launch();
 let page=await browser.newPage({viewport:{width:1280,height:900}});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 try{
  // Existing campaign bookmarks must land on the native renderer with the same seed.
  await page.goto("http://127.0.0.1:4173/more-space/campaign.html?seed="+seed+"&test=1&testFleet=1&renderer=babylon");
  await page.waitForURL("**/campaign-3d.html?seed="+seed+"&test=1&testFleet=1&renderer=babylon");
  await page.locator("#deployBtn").waitFor();
  assert.match(await page.locator("#campaignContent").innerText(),/Credits: 200 CR/);
  const canvas=page.locator("#scene");
  await page.locator('#campaignContent input[data-ship-id="2"]').uncheck();
  await page.locator("#deployBtn").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true",null,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-models-loaded"),"2");
  assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["1"],"scout");
  assert.equal(await page.locator("#unitList .fleet-row").count(),1);
  assert.equal(await canvas.getAttribute("data-deployment-seed"),seed);
  assert.equal(await canvas.getAttribute("data-galaxy-seed"),seed);
  const firstLocation=await canvas.getAttribute("data-location-id");
  assert.ok(firstLocation);
  assert.ok(Number(await canvas.getAttribute("data-extraction-zone-count"))>=2);
  assert.ok(Number(await canvas.getAttribute("data-extraction-cell-count"))>=6);
  if(await canvas.getAttribute("data-mode")==="exploration")await page.locator("#modeBtn").click();
  const target=await projectedTarget(page,"testExit");
  await page.mouse.click(target.x,target.y);
  await page.waitForFunction(id=>document.querySelector("#scene").dataset.order===id,target.id);
  const route=JSON.parse(await canvas.getAttribute("data-test-routes"))[0].route;
  const routeSteps=route.legs[0].steps;
  assert.ok(routeSteps?.length>0);
  assert.equal(route.legs[0].target.id,target.id);
  assert.equal(routeSteps.at(-1).cell.id,target.id);
  const adjacent=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r))===1;
  assert.ok(routeSteps.every((s,i)=>adjacent(i?routeSteps[i-1].cell:route.origin,s.cell)));
  const started=await page.locator("#endTurn").evaluate(el=>{el.click();return {...document.querySelector("#scene").dataset,locked:el.disabled};});
  assert.equal(started.playing,"true");
  assert.equal(started.locked,true);
  assert.equal(started.turn,"0");
  // The longest visible ship animation controls the turn boundary, not a
  // fixed time per hex. Extraction geography can vary the scout route.
  const dq=target.to.q-target.from.q,dr=target.to.r-target.from.r;
  const distance=Math.max(Math.abs(dq),Math.abs(dr),Math.abs(dq+dr));
  assert.ok(distance>0&&distance<=2,"fixture extraction is within scout movement range");
  const duration=Number(started.playbackDuration);
  const times=JSON.parse(started.testTrackDurations);
  assert.ok(times.some(t=>t.id===1&&t.duration>0),"scout has a visible movement track");
  assert.ok(Number.isFinite(duration)&&duration>0);
  assert.equal(duration,Math.max(...times.map(t=>t.duration)),"playback waits for the longest ship animation");
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.turn==="1"&&document.querySelector("#scene").dataset.playing==="false",null,{timeout:45000});
  // The playback contract is covered above; skip animation for the remaining lifecycle checks.
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await page.locator("#settleBtn").isVisible(),false);
  assert.equal(await page.locator("#chargeBtn").isEnabled(),true);
  await page.locator("#chargeBtn").click();
  assert.match(await canvas.getAttribute("data-extraction-orders"),/"start":true/);
  await page.locator("#endTurn").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.turn==="2"&&document.querySelector("#scene").dataset.playing==="false",null,{timeout:45000});
  assert.equal(await page.locator("#settleBtn").isVisible(),true);
  assert.equal(await page.locator("#endTurn").isDisabled(),true);
  assert.match(await page.locator("#combatNotice").textContent(),/extracted/);
  await page.screenshot({path:"browser-artifacts/native-3d-extracted.png"});
  await page.locator("#settleBtn").click();
  assert.match(await page.locator("#campaignPanel h1").textContent(),/Expedition 1 settled/);
  await page.locator("#returnHangarBtn").click();
  const scout=page.locator(".fleet-card").filter({has:page.locator('input[data-ship-id="1"]')});
  const repair=scout.getByRole("button",{name:/Repair/});
  // New geography may avoid combat; repair only if the scout took damage.
  if(await repair.isEnabled())await repair.click();
  assert.equal(await repair.isDisabled(),true);
  await page.locator("#deployBtn").click();
  await page.waitForFunction(next=>document.querySelector("#scene").dataset.ready==="true"&&document.querySelector("#scene").dataset.deploymentSeed===next,nextSeed,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-models-loaded"),"2");
  assert.equal(JSON.parse(await canvas.getAttribute("data-test-models"))["2"],"dreadnaught");
  assert.equal(await page.locator("#unitList .fleet-row").count(),2);
  assert.equal(await canvas.getAttribute("data-turn"),"0");
  assert.equal(await canvas.getAttribute("data-galaxy-seed"),seed);
  assert.notEqual(await canvas.getAttribute("data-location-id"),firstLocation);
  assert.equal(await canvas.getAttribute("data-environment"),"orbit");
  assert.equal(await canvas.getAttribute("data-formation-count"),"1");
  assert.deepEqual(JSON.parse(await canvas.getAttribute("data-selected-units")),[1,2]);
  const beforeSelect=await canvas.getAttribute("data-camera");
  await page.locator('#unitList .fleet-row[data-unit-id="2"]').click();
  assert.equal(await canvas.getAttribute("data-selected"),"2");
  assert.equal(await canvas.getAttribute("data-camera"),beforeSelect);
  // Pan deliberately away; the deployment can put both ships in the initial frustum.
  await canvas.dispatchEvent("wheel",{deltaX:4000,deltaY:0,deltaMode:0,shiftKey:true});
  await page.waitForFunction(()=>!document.querySelector(".selection-edge").hidden);
  await page.screenshot({path:"browser-artifacts/tactical-offscreen.png"});
  await page.locator(".selection-edge").click();
  await page.waitForFunction(()=>document.querySelector(".selection-edge").hidden);
  assert.equal(await canvas.getAttribute("data-selected"),"2");

  await page.locator(".formation-heading").click();
  await page.locator("#focusSelection").click();
  const groupTarget=await projectedTarget(page,"testGroupTarget");
  const beforeGroup=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
  await page.mouse.click(groupTarget.x,groupTarget.y);
  await page.waitForFunction(id=>document.querySelector("#scene").dataset.order===id,groupTarget.id);
  assert.equal(await page.locator("#endTurn").isDisabled(),false);
  await page.locator("#endTurn").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.turn==="1"&&document.querySelector("#scene").dataset.playing==="false",null,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-error"),null);
  const afterGroup=JSON.parse(await canvas.getAttribute("data-test-ship-positions"));
  const delta=id=>[afterGroup[id].to.q-beforeGroup[id].to.q,afterGroup[id].to.r-beforeGroup[id].to.r];
  // A rigid rotation preserves the axial offset up to a 60-degree rotation.
    const relative=positions=>[positions["2"].to.q-positions["1"].to.q,positions["2"].to.r-positions["1"].to.r];
    let offset=relative(beforeGroup);
    const finalOffset=relative(afterGroup);
    const rotations=[];
    for(let i=0;i<6;i++){
      rotations.push(offset);
      offset=[offset[0]+offset[1],-offset[0]];
    }
    assert.ok(rotations.some(([q,r])=>q===finalOffset[0]&&r===finalOffset[1]),"formation geometry changed");
  assert.notDeepEqual(delta("1"),[0,0]);
  assert.equal(await canvas.getAttribute("data-formation-count"),"1");
  await page.screenshot({path:"browser-artifacts/native-3d-redeployed.png"});
  await page.locator('#unitList .fleet-row[data-unit-id="1"]').click();
  await page.locator("#focusSelection").click();
  const splitTarget=await projectedTarget(page,"testTarget");
  await page.mouse.click(splitTarget.x,splitTarget.y);
  await page.waitForFunction(id=>document.querySelector("#scene").dataset.order===id,splitTarget.id);
  await page.locator("#endTurn").click();
  await page.waitForFunction(()=>document.querySelector("#scene").dataset.turn==="2"&&document.querySelector("#scene").dataset.playing==="false",null,{timeout:45000});
  assert.equal(await canvas.getAttribute("data-formation-count"),"2");
  await page.screenshot({path:"browser-artifacts/native-3d-detached.png"});
  page.on("dialog",d=>d.accept());
  await page.locator("#abandonBtn").click();
  await page.locator("#returnHangarBtn").click();
  assert.match(await page.locator("#campaignContent").innerText(),/Expeditions: 2/);
  await page.goto("http://127.0.0.1:4173/more-space/campaign-3d.html?seed="+seed);
  await page.locator("#deployBtn").waitFor();
  const purchase=page.getByRole("button",{name:"Buy scout (100 CR)",exact:true});
  const ownedBefore=await page.locator(".fleet-card").count();
  assert.equal(await purchase.isEnabled(),true);
  await purchase.click();
  assert.equal(await page.locator(".fleet-card").count(),ownedBefore+1);
  assert.match(await page.locator("#campaignContent").innerText(),/Credits: 100 CR/);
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
  await mobile.goto("http://127.0.0.1:4173/more-space/campaign-3d.html?seed="+nextSeed+"&test=1&testFleet=1&lite=1");
  await mobile.locator('select[data-formation-ship="2"]').locator("..").locator("summary").tap();
  await mobile.locator('select[data-formation-ship="2"]').selectOption("2");
  assert.equal(await mobile.locator('select[data-formation-ship="2"]').inputValue(),"2");
  await mobile.locator("#deployBtn").tap();
  await mobile.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true",null,{timeout:90000});
  assert.equal(await mobile.locator("#fleetPanel").isVisible(),false);
  assert.equal(await mobile.locator("#scene").getAttribute("data-formation-count"),"2");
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
