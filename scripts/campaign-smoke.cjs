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
        await page.screenshot({path:"browser-artifacts/hangar.png"});
        assert.deepEqual(errors,[]);
        console.log("Campaign browser smoke test passed (two expeditions, reserve hull, purchase, settlement)");
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1)});
