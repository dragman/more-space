const { chromium, devices } = require("playwright");
const assert = require("node:assert/strict");

(async () => {
    const browser = await chromium.launch({headless:true});
    const context = await browser.newContext({
        ...devices["Pixel 7"],
        viewport:{width:915,height:412},
        screen:{width:915,height:412},
        isMobile:true,hasTouch:true
    });
    const page = await context.newPage();
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("dialog",d=>d.accept());
    const cdp=await context.newCDPSession(page);
    const own=page.locator("[data-own-unit]");
    const queues=()=>own.evaluateAll(nodes=>nodes.map(n=>JSON.parse(n.dataset.queue)));
    const selected=()=>page.locator('[data-own-unit][data-selected="true"]').count();
    async function targets(){
        return page.locator("polygon[data-cell-id]").evaluateAll(nodes=>nodes.flatMap(n=>{
            const b=n.getBBox(),p=new DOMPoint(b.x+b.width/2,b.y+b.height/2).matrixTransform(n.getScreenCTM());
            if(p.x<0||p.y<0||p.x>=innerWidth||p.y>=innerHeight||document.elementFromPoint(p.x,p.y)!==n)return [];
            return [{id:n.dataset.cellId,x:p.x,y:p.y}];
        }));
    }
    async function drag(a,b){
        await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[a]});
        for(let i=1;i<=8;i++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:a.x+(b.x-a.x)*i/8,y:a.y+(b.y-a.y)*i/8}]});
        await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    }
    try {
        await page.goto("http://127.0.0.1:4173/more-space/campaign.html?seed=42");
        await page.locator("#deployBtn").tap();
        await own.nth(1).waitFor({state:"attached"});
        assert.equal(await page.evaluate(()=>matchMedia("(pointer: coarse)").matches),true);
        assert.equal(await page.locator("#fleetPanel").isVisible(),false);
        await page.locator("#fleetToggleBtn").tap();
        assert.equal(await page.locator("#fleetPanel").isVisible(),true);
        assert.equal(await page.locator("#unitList [data-ship-id]").count(),2);
        await page.locator("#unitList [data-ship-id]").first().tap();
        assert.equal(await page.locator("#fleetPanel").isVisible(),false);
        assert.equal(await selected(),1);
        for(const id of ["stepBtn","holdBtn","selectAllBtn","cycleIdleBtn","touchSelectBtn","touchQueueBtn","touchClearBtn","zoomInBtn","zoomOutBtn"]){
            const b=await page.locator("#"+id).boundingBox();
            assert.ok(b&&b.x>=0&&b.y>=0&&b.x+b.width<=916&&b.y+b.height<=413,id+" must fit landscape viewport");
        }
        const bounds=await page.locator("#gridSvg").boundingBox();
        assert.ok(bounds.height>=120,"usable map height: "+bounds.height);
        // Pan and zoom using real touchscreen input.
        const before=await page.locator("#gridSvg").getAttribute("viewBox");
        await page.locator("#zoomInBtn").tap();
        assert.notEqual(await page.locator("#gridSvg").getAttribute("viewBox"),before);
        await page.locator("#zoomOutBtn").tap();
        const panStart=await page.locator("#gridSvg").getAttribute("viewBox");
        await drag({x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2},{x:bounds.x+bounds.width/2+30,y:bounds.y+bounds.height/2+15});
        assert.notEqual(await page.locator("#gridSvg").getAttribute("viewBox"),panStart);
        await page.waitForTimeout(400);
        await page.locator("#cycleIdleBtn").tap();
        assert.equal(await selected(),1);
        const firstIdle=await page.locator('[data-own-unit][data-selected="true"]').getAttribute("data-own-unit");
        await page.locator("#cycleIdleBtn").tap();
        assert.notEqual(await page.locator('[data-own-unit][data-selected="true"]').getAttribute("data-own-unit"),firstIdle);
        await page.locator("#selectAllBtn").tap();
        assert.equal(await selected(),2);
        const occupied=new Set(await own.evaluateAll(ns=>ns.map(n=>n.dataset.cellId)));
        const cells=(await targets()).filter(c=>!occupied.has(c.id));
        const a=cells[0],b=cells.find(c=>Math.hypot(c.x-a.x,c.y-a.y)>70);
        assert.ok(a&&b,"two reachable screen destinations");
        await page.touchscreen.tap(a.x,a.y);
        assert.ok((await queues()).every(q=>q.length===1),"tap replaces orders");
        await page.locator("#touchQueueBtn").tap();
        assert.equal(await page.locator("#touchQueueBtn").getAttribute("aria-pressed"),"true");
        await page.touchscreen.tap(b.x,b.y);
        assert.ok((await queues()).every(q=>q.length===2),"tap appends orders in queue mode");
        await page.screenshot({path:"browser-artifacts/mobile-fleet-orders.png"});
        await page.locator("#touchClearBtn").tap();
        assert.equal(await selected(),0);
        assert.ok((await queues()).every(q=>q.length===2));
        await page.locator("#stepBtn").tap();
        await page.waitForFunction(()=>/Turn 1 resolved|All deployed ships resolved/.test(document.getElementById("status").textContent));
        assert.ok((await queues()).some(q=>q.length>0),"queued orders persist after turn");
        await page.locator("#selectAllBtn").tap();
        await page.locator("#holdBtn").tap();
        assert.ok((await queues()).every(q=>q.length===0));
        await page.locator("#abandonBtn").tap();
        await page.locator("#returnHangarBtn").tap();
        await page.locator("#deployBtn").waitFor();
        assert.match(await page.locator("#campaignContent").innerText(),/Expeditions: 1/);
        await page.screenshot({path:"browser-artifacts/mobile-hangar.png"});
        assert.deepEqual(errors,[]);
        console.log("Mobile landscape touch campaign passed");
    } catch(e) {
        await page.screenshot({path:"browser-artifacts/mobile-failure.png"}).catch(()=>{});
        throw e;
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
