const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
    const browser = await chromium.launch({headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1280,height:900}});
        const errors=[];
        page.on("pageerror",e=>errors.push(e.message));
        page.on("dialog",d=>d.accept());
        await page.goto("http://127.0.0.1:4173/more-space/campaign.html?seed=42");
        await page.locator("#deployBtn").waitFor();
        assert.match(await page.locator("#campaignContent").innerText(),/Credits: 200 CR/);
        for(let expedition=1;expedition<=2;expedition++){
            const choices=page.locator("#campaignContent input[type=checkbox]");
            // Deploy only one hull; keep the other safely in reserve.
            for(let i=0;i<await choices.count();i++) await choices.nth(i).setChecked(i===0);
            await page.locator("#deployBtn").click();
            await page.locator("#app").waitFor({state:"visible"});
            await page.locator("#unitList [data-ship-id]").first().waitFor();
            assert.equal(await page.locator("#unitList [data-ship-id]").count(),1);
            assert.equal(await page.locator("#viewMode option").count(),1);
            assert.equal(await page.locator("#viewMode").isDisabled(),true);
            await page.locator("#unitList [data-ship-id]").first().click();
            await page.locator("#holdBtn").click();
            await page.locator("#stepBtn").click();
            await page.waitForFunction(()=>/Turn 1 resolved|All deployed ships resolved/.test(document.getElementById("status").textContent));
            if(await page.locator("#settleBtn").isVisible()) await page.locator("#settleBtn").click();
            else {
                await page.locator('[data-control-tab="session"]').click();
                await page.locator("#abandonBtn").click();
            }
            await page.locator("#returnHangarBtn").waitFor();
            assert.match(await page.locator("#campaignPanel h1").innerText(),new RegExp("Expedition "+expedition+" settled"));
            await page.screenshot({path:"browser-artifacts/settlement-"+expedition+".png"});
            await page.locator("#returnHangarBtn").click();
            await page.locator("#deployBtn").waitFor();
            assert.match(await page.locator("#campaignContent").innerText(),new RegExp("Expeditions: "+expedition));
            if(expedition===1){
                await page.getByRole("button",{name:"Buy scout (100 CR)",exact:true}).click();
                assert.match(await page.locator("#campaignContent").innerText(),/Credits: 100 CR|Credits: [1-9][0-9]+ CR/);
            }
        }
        // Fresh deterministic campaign: test real marquee, group waypoints and repeated turns.
        await page.goto("http://127.0.0.1:4173/more-space/campaign.html?seed=42");
        await page.locator("#deployBtn").click();
        const own=page.locator("[data-own-unit]");
        await own.nth(1).waitFor({state:"attached"});
        const points=await own.evaluateAll(nodes=>nodes.map(n=>{
            const p=new DOMPoint(Number(n.getAttribute("cx")),Number(n.getAttribute("cy"))).matrixTransform(n.getScreenCTM());
            return {x:p.x,y:p.y};
        }));
        // Drag from an empty area enclosing both ship centres. Mouse actions use the actual SVG.
        const bounds=await page.locator("#gridSvg").boundingBox();
        const x0=Math.max(bounds.x+2,Math.min(...points.map(p=>p.x))-10);
        const y0=Math.max(bounds.y+2,Math.min(...points.map(p=>p.y))-10);
        const x1=Math.min(bounds.x+bounds.width-2,Math.max(...points.map(p=>p.x))+10);
        const y1=Math.min(bounds.y+bounds.height-2,Math.max(...points.map(p=>p.y))+10);
        // Pan/overlay layout can obscure map edges; use SVG events for the selection gesture.
        await page.locator("#gridSvg").evaluate((svg,b)=>{
            // Real pointer capture requires an active pointer; use actual mouse actions below.
            svg.scrollIntoView({block:"nearest"});
        });
        await page.mouse.move(x0,y0);await page.mouse.down();await page.mouse.move(x1,y1,{steps:8});await page.mouse.up();
        assert.equal(await page.locator('[data-own-unit][data-selected="true"]').count(),2);
        const cells=await page.locator("polygon[data-cell-id]").evaluateAll(nodes=>nodes.map(n=>{
            const b=n.getBBox(),p=new DOMPoint(b.x+b.width/2,b.y+b.height/2).matrixTransform(n.getScreenCTM());
            return {id:n.dataset.cellId,x:p.x,y:p.y};
        }));
        const centre={x:(points[0].x+points[1].x)/2,y:(points[0].y+points[1].y)/2};
        const far=cells.filter(c=>c.x>bounds.x+220&&c.x<bounds.x+bounds.width-220&&c.y>bounds.y+100&&c.y<bounds.y+bounds.height-150)
            .sort((a,b)=>Math.hypot(b.x-centre.x,b.y-centre.y)-Math.hypot(a.x-centre.x,a.y-centre.y));
        assert.ok(far.length>1);
        await page.locator('polygon[data-cell-id="'+far[0].id+'"]').dispatchEvent("contextmenu",{button:2});
        const first=await own.evaluateAll(nodes=>nodes.map(n=>JSON.parse(n.dataset.queue)));
        assert.ok(first.every(q=>q.length===1));
        assert.notEqual(first[0][0],first[1][0]);
        await page.locator('polygon[data-cell-id="'+far.find(c=>Math.hypot(c.x-far[0].x,c.y-far[0].y)>100).id+'"]').dispatchEvent("contextmenu",{button:2,shiftKey:true});
        assert.ok((await own.evaluateAll(nodes=>nodes.map(n=>JSON.parse(n.dataset.queue)))).every(q=>q.length===2));
        await page.screenshot({path:"browser-artifacts/fleet-orders.png"});
        await page.locator("#stepBtn").click();
        await page.waitForFunction(()=>/Turn 1 resolved|All deployed ships resolved/.test(document.getElementById("status").textContent));
        assert.ok((await own.evaluateAll(nodes=>nodes.map(n=>JSON.parse(n.dataset.queue)))).some(q=>q.length>0),"long-distance order persists");
        await page.locator("#stepBtn").click();
        await page.waitForFunction(()=>/Turn 2 resolved|All deployed ships resolved/.test(document.getElementById("status").textContent));
        await page.locator("#selectAllBtn").click();
        await page.locator("#holdBtn").click();
        assert.ok((await own.evaluateAll(nodes=>nodes.map(n=>JSON.parse(n.dataset.queue)))).every(q=>q.length===0));
        await page.screenshot({path:"browser-artifacts/hangar.png"});
        assert.deepEqual(errors,[]);
        console.log("Campaign browser smoke test passed (two expeditions, reserve hull, purchase, settlement)");
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1)});
