const {chromium}=require("playwright");
const assert=require("node:assert/strict");
(async()=>{
 const browser=await chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  const errors=[];page.on("pageerror",e=>errors.push(e.message));page.on("dialog",d=>d.accept());
  await page.goto("http://127.0.0.1:4173/more-space/campaign.html?seed=42&renderer=babylon");
  await page.locator("#deployBtn").click();
  await page.locator('.grid-wrap[data-renderer="babylon"]').waitFor();
  await page.locator("#fleetCanvas").waitFor({state:"visible"});
  await page.waitForFunction(()=>document.querySelector("#fleetCanvas").dataset.environmentReady==="true");
  assert.equal(await page.locator("#fleetCanvas").getAttribute("data-environment-bodies"),"2");
  await page.locator("[data-own-unit]").nth(1).waitFor({state:"attached"});
  await page.locator("#selectAllBtn").click();
  assert.equal(await page.locator('[data-own-unit][data-selected="true"]').count(),2);
  const zoom=()=>page.locator("#gridSvg").getAttribute("data-zoom").then(Number);
  await page.waitForFunction(()=>Number(document.querySelector("#fleetCanvas").dataset.markers)>=2);
  await page.screenshot({path:"browser-artifacts/babylon-strategic.png"});
  const background=await page.locator("#fleetCanvas").getAttribute("data-environment-camera");
  const initial=await zoom();
  // Mixed-axis unmodified wheel events must only pan, even as the dominant axis changes.
  const map=page.locator("#gridSvg");
  const beforePan=await map.getAttribute("viewBox");
  await map.dispatchEvent("wheel",{deltaX:15,deltaY:80,deltaMode:0});
  await map.dispatchEvent("wheel",{deltaX:80,deltaY:15,deltaMode:0});
  assert.equal(await zoom(),initial);
  assert.notEqual(await map.getAttribute("viewBox"),beforePan);
  assert.notEqual(await page.locator("#fleetCanvas").getAttribute("data-environment-camera"),background);
  await map.dispatchEvent("wheel",{deltaX:-95,deltaY:-95,deltaMode:0});
  const rect=await map.boundingBox();
  const centre={clientX:rect.x+rect.width/2,clientY:rect.y+rect.height/2};
  await map.dispatchEvent("wheel",{...centre,ctrlKey:true,deltaY:-100,deltaMode:0});
  await page.waitForFunction(z=>Math.abs(Number(document.querySelector("#gridSvg").dataset.zoom)-z)<.002,initial*Math.exp(.3));
  await map.dispatchEvent("wheel",{...centre,ctrlKey:true,deltaY:100,deltaMode:0});
  await page.waitForFunction(z=>Math.abs(Number(document.querySelector("#gridSvg").dataset.zoom)-z)<.002,initial);
  // Observe every rendered LOD state during the zoom sweep. A mixed fleet must never
  // have only some of its models or symbols enabled at the same camera scale.
  await page.evaluate(()=>{
    const canvas=document.querySelector("#fleetCanvas");
    window.lodViolations=[];
    window.lodStates=[];
    const record=()=>{
      const {markers,models,shipCount,lodBlend}=canvas.dataset;
      const count=Number(shipCount);
      if(!count)return;
      if(![0,count].includes(Number(markers))||![0,count].includes(Number(models)))
        window.lodViolations.push({markers,models,shipCount,lodBlend});
      if(Number(lodBlend)>.01&&Number(lodBlend)<.99)window.lodStates.push(Number(lodBlend));
    };
    window.lodObserver=new MutationObserver(record);
    window.lodObserver.observe(canvas,{attributes:true,attributeFilter:["data-lod-blend"]});
  });
  // Eight steps reach 42.95x without saturating the 64x upper bound.
  const closeZoom=initial*Math.pow(1.6,8);
  for(let i=0;i<8;i++)await page.locator("#zoomInBtn").click();
  await page.waitForFunction(z=>Math.abs(Number(document.querySelector("#gridSvg").dataset.zoom)-z)<.02,closeZoom);
  console.log("Close zoom:",await zoom());
  await page.waitForFunction(()=>Number(document.querySelector("#fleetCanvas").dataset.models)>=2);
  assert.notEqual(await page.locator("#fleetCanvas").getAttribute("data-environment-camera"),background);
  await page.screenshot({path:"browser-artifacts/babylon-close.png"});
  for(let i=0;i<8;i++)await page.locator("#zoomOutBtn").click();
  await page.waitForFunction(z=>Math.abs(Number(document.querySelector("#gridSvg").dataset.zoom)-z)<.02,initial);
  console.log("Restored zoom:",await zoom());
  await page.waitForFunction(()=>Number(document.querySelector("#fleetCanvas").dataset.markers)>=2);
  const lod=await page.evaluate(()=>{window.lodObserver.disconnect();return {violations:window.lodViolations,transitions:window.lodStates.length};});
  assert.deepEqual(lod.violations,[]);
  assert.ok(lod.transitions>0,"Expected intermediate crossfade states");
  await page.locator("#holdBtn").click();
  await page.locator("#stepBtn").click();
  await page.waitForFunction(()=>/Turn 1 resolved|All deployed ships resolved/.test(document.getElementById("status").textContent));
  await page.screenshot({path:"browser-artifacts/babylon-campaign.png"});
  assert.deepEqual(errors,[]);
  console.log("Babylon campaign smoke passed");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
