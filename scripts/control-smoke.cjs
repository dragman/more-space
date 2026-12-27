const { chromium }=require("playwright");
const assert=require("node:assert/strict");
const base="http://127.0.0.1:4173/more-space";
const mobile=process.argv.includes("--mobile");
(async()=>{
 const browser=await chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
 try{
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:960,height:720},deviceScaleFactor:1,isMobile:mobile,hasTouch:mobile});
  // Babylon sizes its touch slots from navigator.maxTouchPoints at startup.
  const emulation=mobile?await page.context().newCDPSession(page):null;
  if(emulation)await emulation.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  await page.goto(base+"/campaign-3d.html?seed=247&test=1&testFleet=1&lite=1");
  if(mobile)assert.ok(await page.evaluate(()=>navigator.maxTouchPoints>=2),"Multi-touch emulation must be enabled before Babylon starts");
  await page.locator("#deployBtn").click();
  await page.waitForFunction(()=>document.querySelector("#scene")?.dataset.ready==="true",null,{timeout:45000});
  const logButton=page.getByRole("button",{name:"Combat Log",exact:true});
  const fleetButton=page.locator("#fleetToggleBtn"),logPanel=page.locator("#combatLogPanel");
  const selectionBefore=await page.locator("#scene").getAttribute("data-selected-units");
  const turnBefore=await page.locator("#scene").getAttribute("data-turn");
  const ordersBefore=await page.locator("#scene").getAttribute("data-order-count");
  const logBounds=await logButton.boundingBox(),fleetBounds=await fleetButton.boundingBox();
  assert.ok(logBounds&&fleetBounds&&logBounds.x+logBounds.width<=fleetBounds.x,"Combat Log is immediately left of ship selection");
  assert.equal(await logButton.evaluate(el=>el.nextElementSibling.id),"fleetToggleBtn");
  assert.equal(await logPanel.isVisible(),false);
  await logButton.click();
  assert.equal(await logPanel.isVisible(),true);
  assert.equal(await logButton.getAttribute("aria-expanded"),"true");
  assert.equal(await page.locator("#combatLogEmpty").isVisible(),true);
  await fleetButton.click();
  assert.equal(await logPanel.isVisible(),false);
  assert.equal(await page.locator("#fleetPanel").isVisible(),true);
  await logButton.click();
  assert.equal(await page.locator("#fleetPanel").isVisible(),false);
  assert.equal(await logPanel.isVisible(),true);
  await page.getByRole("button",{name:"Close combat log"}).click();
  assert.equal(await logPanel.isVisible(),false);
  assert.equal(await logButton.getAttribute("aria-expanded"),"false");
  await logButton.click();await logButton.click();
  assert.equal(await logPanel.isVisible(),false);
  assert.equal(await page.locator("#scene").getAttribute("data-selected-units"),selectionBefore);
  assert.equal(await page.locator("#scene").getAttribute("data-turn"),turnBefore);
  assert.equal(await page.locator("#scene").getAttribute("data-order-count"),ordersBefore);
  console.log("Combat Log HUD placement, toggling and selection isolation passed");
  const canvas=page.locator("#scene"),r=await canvas.boundingBox();
  const x=r.x+r.width/2,y=r.y+r.height/2;
  const state=async()=> (await canvas.getAttribute("data-camera")).split(":").map(Number);
  const changed=async(before,index,sign=0)=>page.waitForFunction(({before,index,sign})=>{
   const a=document.querySelector("#scene").dataset.camera.split(":").map(Number);
   const d=a[index]-before[index];return sign?d*sign>.01:Math.abs(d)>.01;
  },{before,index,sign},{timeout:5000});
  if(!mobile){
   // Click real projected tiles, not the model mesh or reference anchor.
   const nose=await page.waitForFunction(()=>{
    const c=document.querySelector("#scene"),targets=JSON.parse(c.dataset.testOccupiedTargets||"[]");
    return targets.find(p=>p.unitId===2&&!p.anchor)||null;
   },null,{timeout:10000}).then(h=>h.jsonValue());
   const selected=async()=>JSON.parse(await canvas.getAttribute("data-selected-units"));
   const orderCount=async()=>Number(await canvas.getAttribute("data-order-count"));
   const initial=await selected(),turn=await canvas.getAttribute("data-turn");
   assert.deepEqual(initial,[1,2]);
   await page.keyboard.down("Shift");
   try{await page.mouse.click(nose.x,nose.y);}finally{await page.keyboard.up("Shift");}
   assert.deepEqual(await selected(),[1],"Shift-click on dreadnaught's non-reference tile toggles the unit");
   assert.equal(await orderCount(),0);
   await page.keyboard.down("Shift");
   try{await page.mouse.click(nose.x,nose.y);}finally{await page.keyboard.up("Shift");}
   assert.deepEqual(await selected(),[1,2]);
   assert.equal(await orderCount(),0);
   // Ordinary clicks on occupied friendly tiles select rather than order movement.
   await page.mouse.click(nose.x,nose.y);
   await page.waitForFunction(()=>JSON.parse(document.querySelector("#scene").dataset.selectedUnits).join(",")==="2",null,{timeout:5000});
   assert.equal(await orderCount(),0);
   assert.equal(await canvas.getAttribute("data-turn"),turn);
   console.log("Footprint tile selection with ordinary and Shift clicks passed");
   await canvas.focus();await page.mouse.move(x,y);
   for(const delta of [120,-120]){const b=await state();await page.mouse.wheel(0,delta);await changed(b,2,Math.sign(delta));}
   for(const [key,index] of [["d",3],["q",0]]){const b=await state();await page.keyboard.down(key);try{await changed(b,index);}finally{await page.keyboard.up(key);}}
   await page.keyboard.press("f");
   await logButton.click();await logButton.click();
   assert.equal(await logButton.evaluate(el=>document.activeElement===el),true);
   assert.equal(await logButton.evaluate(el=>getComputedStyle(el).userSelect),"none");
   assert.equal(await logButton.evaluate(el=>el.dispatchEvent(new Event("selectstart",{bubbles:true,cancelable:true}))),false);
   assert.equal(await logButton.evaluate(el=>el.dispatchEvent(new Event("dragstart",{bubbles:true,cancelable:true}))),false);
   const mode=await canvas.getAttribute("data-mode");await page.keyboard.press("Tab");assert.notEqual(await canvas.getAttribute("data-mode"),mode);
   await page.keyboard.press("Tab");assert.equal(await canvas.getAttribute("data-mode"),mode);
   const consumed=await logButton.evaluate(el=>!el.dispatchEvent(new KeyboardEvent("keydown",{key:" ",bubbles:true,cancelable:true,repeat:true})));
   assert.equal(consumed,true,"Space is consumed even with HUD focus");
   assert.equal(await logPanel.isVisible(),false);
  }else{
   const cdp=emulation;
   try{
    const touch=(type,touchPoints)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints});
    const pan=await state();
    await touch("touchStart",[{x,y,id:1}]);
    for(let i=1;i<=8;i++){await touch("touchMove",[{x:x+i*8,y,id:1}]);await page.waitForTimeout(35);}
    await touch("touchEnd",[]);
    await changed(pan,3);
    console.log("Single-finger pan passed");
    const twist=await state();
    const pair=a=>[{x:x-80*Math.cos(a),y:y-80*Math.sin(a),id:1},{x:x+80*Math.cos(a),y:y+80*Math.sin(a),id:2}];
    await touch("touchStart",pair(0));
    for(let i=1;i<=10;i++){await touch("touchMove",pair(i*Math.PI/40));await page.waitForTimeout(35);}
    await touch("touchEnd",[]);
    await changed(twist,0,-1);
    console.log("Two-finger twist passed");
    const b=await state();
    await touch("touchStart",[{x:x-100,y,id:1}]);
    await page.waitForTimeout(100);
    await touch("touchStart",[{x:x-100,y,id:1},{x:x+100,y,id:2}]);
    for(let i=1;i<=10;i++){await touch("touchMove",[{x:x-100+i*6,y,id:1},{x:x+100-i*6,y,id:2}]);await page.waitForTimeout(35);}
    await touch("touchEnd",[]);
    await changed(b,2,1);
    console.log("Pinch zoom passed");
   }finally{await cdp.detach();}
  }
  console.log("Control smoke passed",mobile?"mobile":"desktop");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
