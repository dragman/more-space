import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";

const source=fs.readFileSync(new URL("../www/movement-trails.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {collectMovementTrails,spawnHeading,movementHeading,rememberMovementHeadings}=await import("data:text/javascript;base64,"+Buffer.from(outputText).toString("base64"));

export function verifyMovementTrails(previous,resolved,before,after,scout,destination){
    const actual=collectMovementTrails(resolved.events,previous.units,before,after);
    const friendly=actual.filter(t=>t.friendly);
    assert.equal(friendly.length,1);
    assert.equal(friendly[0].unitId,scout.id);
    assert.deepEqual(friendly[0].cells.map(c=>c.id),[scout.pos.id,destination.id]);
    for(const trail of actual.filter(t=>!t.friendly))for(const c of trail.cells){
        assert.ok(before.has(c.id)&&after.has(c.id));
    }

    const cell=(id,q,r)=>({id,q,r});
    const a=cell("a",0,0),b=cell("b",1,0),c=cell("c",1,1),d=cell("d",2,1),e=cell("e",3,1),f=cell("f",3,2);
    const units=[{id:1,team_id:0,hp:10,pos:a},{id:2,team_id:1,hp:10,pos:a}];
    const move=(unit_id,from,to)=>({type:"unit_moved",unit_id,from,to});
    const seen=new Set(["a","b","d","e","f"]);
    const events=[move(1,a,b),move(2,a,b),move(1,b,c),move(2,b,c),move(2,c,d),move(2,d,e),move(2,e,f)];
    const trails=collectMovementTrails(events,units,seen,seen);
    assert.deepEqual(trails.map(t=>[t.unitId,t.cells.map(c=>c.id)]),[[1,["a","b","c"]],[2,["a","b"]],[2,["d","e","f"]]]);
    assert.deepEqual(collectMovementTrails([],units,seen,seen),[]);
    const seed=42n;
    const headings=new Map([[1,spawnHeading(seed,1)],[2,spawnHeading(seed,2)]]);
    assert.equal(spawnHeading(seed,1),headings.get(1));
    assert.notEqual(headings.get(1),headings.get(2));
    const held=headings.get(2);
    rememberMovementHeadings(headings,[trails[0]],[{...units[0],pos:c},units[1]]);
    assert.ok(Math.abs(headings.get(1)-Math.PI/6)<1e-12, "face final leg of bent route");
    assert.equal(movementHeading(a,b),Math.PI/2);
    assert.equal(headings.get(2),held, "stationary ship retains heading");
    rememberMovementHeadings(headings,[],units);
    assert.equal(headings.get(2),held);
    rememberMovementHeadings(headings,[trails[1]], [{...units[1],pos:e}]);
    assert.equal(headings.get(2),held,"partial hidden path must not change heading");
    console.log("Movement trails and headings verified against actual WASM events, bent routes and hidden contacts");
}
