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
(async()=>{
 const nextSeed="43";
 const launch=()=>chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
 let browser=await launch();
 let page=await browser.newPage({viewport:{width:1280,height:900}});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 try{
  const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:"reduce"});
  page=mobile; // Capture the mobile screen if this phase fails.
  mobile.setDefaultTimeout(60000);
  mobile.on("pageerror",e=>errors.push(e.message));
  await mobile.goto("http://127.0.0.1:4173/more-space/campaign-3d.html?seed="+nextSeed+"&test=1&testFleet=1&lite=1");
  await mobile.getByRole("button",{name:"Buy ship",exact:true}).tap();
  assert.equal(await mobile.locator(".context-purchase").isVisible(),true);
  assert.ok(await mobile.locator(".context-purchase .context-module").count()>0);
  await mobile.getByRole("button",{name:"Close ship purchasing"}).tap();
  assert.equal(await mobile.locator(".context-purchase").count(),0);
  await mobile.getByRole("button",{name:"Next ship",exact:true}).tap();
  assert.equal(await mobile.locator('[data-inspect-ship="2"]').getAttribute("aria-pressed"),"true");
  await mobile.getByRole("button",{name:"Previous ship",exact:true}).tap();
  assert.equal(await mobile.locator('[data-inspect-ship="1"]').getAttribute("aria-pressed"),"true");
  await mobile.locator('[data-inspect-ship="2"]').tap();
  assert.equal(await mobile.locator(".manual-fitting").evaluate(el=>el.open),false);
  await mobile.locator(".manual-fitting > summary").tap();
  assert.ok(await mobile.locator(".manual-fitting [data-fitting-slot]").first().isVisible());
  await mobile.locator(".manual-fitting > summary").tap();
  const socket=mobile.locator(".hangar-hardpoint:visible").first();
  await socket.waitFor({state:"visible"});
  const key=await socket.getAttribute("data-hardpoint");
  await socket.tap();
  assert.equal(await mobile.locator(".context-fitting").getAttribute("data-context-hardpoint"),key);
  await mobile.getByRole("button",{name:"Close hardpoint equipment"}).tap();
  assert.equal(await mobile.locator(".context-fitting").count(),0);
  assert.equal(await mobile.locator('.ship-context-controls select[data-formation-ship="2"]').isVisible(),true);
  await mobile.locator('select[data-formation-ship="2"]').selectOption("2");
  assert.equal(await mobile.locator('select[data-formation-ship="2"]').inputValue(),"2");
  await mobile.locator("#deployBtn").tap();
  await mobile.waitForFunction(()=>document.querySelector("#scene").dataset.ready==="true",null,{timeout:90000});
  assert.equal(await mobile.locator("#fleetPanel").isVisible(),false);
  await mobile.locator("#combatLogBtn").tap();
  assert.equal(await mobile.locator("#fleetPanel").isVisible(),true);
  assert.equal(await mobile.locator("#scene").getAttribute("data-formation-count"),"2");
  assert.equal(await mobile.locator("#unitList .fleet-tile button").count(),2);
  await mobile.locator("#unitList .fleet-tile button").last().tap();
  assert.equal(await mobile.locator("#fleetPanel").isVisible(),true);
  await mobile.locator("#closeCombatLog").tap();
  if(await mobile.locator("#scene").getAttribute("data-mode")==="exploration"){
   assert.equal(await mobile.locator("#endTurn").isVisible(),false);
   assert.equal(await mobile.getByRole("button",{name:"Choose arrival heading",exact:true}).count(),0);
   await mobile.locator("#modeBtn").tap();
  }
  assert.equal(await mobile.locator("#endTurn").isVisible(),true);
  assert.equal(await mobile.locator("#endTurn").isEnabled(),true);
  await mobile.screenshot({path:"browser-artifacts/native-3d-mobile.png"});
  assert.deepEqual(errors,[]);
  console.log("Native 3D mobile controls passed");
 }catch(e){await page.screenshot({path:"browser-artifacts/native-3d-failure.png"}).catch(()=>{});throw e;}
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
