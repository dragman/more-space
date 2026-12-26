import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/campaign-options.ts",import.meta.url),"utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {parseCampaignOptions}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const parse=s=>parseCampaignOptions(new URLSearchParams(s));
for(const flag of ["godMode","epicLoot","noEnemies","testFleet"]){
    assert.equal(parse(flag+"=1")[flag],true);
    assert.equal(parse(flag+"=1").skipAnimations,false);
}
assert.equal(parse("test=1").skipAnimations,false);
assert.equal(parse("test=0").instrumentation,false);
assert.equal(parse("skipAnimations=1").skipAnimations,true);
assert.equal(parse("godMode=1&epicLoot=1&noEnemies=1").godMode,true);
assert.equal(parse("testContact=1").fixture,"testContact");
assert.equal(parse("testContact=1&testSalvage=1").conflictingFixtures,true);
console.log("Developer option independence verified");
