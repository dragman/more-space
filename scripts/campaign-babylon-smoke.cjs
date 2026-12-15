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
  await page.locator("[data-own-unit]").nth(1).waitFor({state:"attached"});
  await page.locator("#selectAllBtn").click();
  assert.equal(await page.locator('[data-own-unit][data-selected="true"]').count(),2);
  await page.locator("#zoomInBtn").click();
  await page.locator("#zoomOutBtn").click();
  await page.locator("#holdBtn").click();
  await page.locator("#stepBtn").click();
  await page.waitForFunction(()=>/Turn 1 resolved|All deployed ships resolved/.test(document.getElementById("status").textContent));
  await page.screenshot({path:"browser-artifacts/babylon-campaign.png"});
  assert.deepEqual(errors,[]);
  console.log("Babylon campaign smoke passed");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
