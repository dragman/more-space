import fs from "node:fs";
import assert from "node:assert/strict";
import * as wasm from "../pkg/more_space.js";
import ts from "typescript";
// Node 20 (CI) cannot import TypeScript directly. This module is dependency-free.
const descriptorSource=fs.readFileSync(new URL("../www/environment-descriptor.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(descriptorSource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {describeEnvironment}=await import("data:text/javascript;base64,"+Buffer.from(outputText).toString("base64"));
wasm.initSync({module:fs.readFileSync(new URL("../pkg/more_space_bg.wasm",import.meta.url))});
const universe=JSON.parse(wasm.generate_universe(42n));
const system=universe.systems[0];
const variants=["orbit","belt","deep"].map(kind=>describeEnvironment(universe,kind));
for(const env of variants){
    assert.deepEqual(env,describeEnvironment(universe,env.kind));
    assert.equal(env.systemId,system.id);
    assert.equal(env.star.name,system.stars[0].name);
    assert.ok(env.bodies.every(b=>Math.hypot(...b.position)-b.radius>150));
}
assert.equal(new Set(variants.map(e=>e.seed)).size,3);
assert.equal(variants[0].location,system.orbitals.find(o=>o.kind==="Planetoid").name);
assert.equal(variants[1].location,system.orbitals.find(o=>o.kind==="Asteroid Belt").name);
assert.equal(variants[1].belt,true);
assert.equal(variants[2].bodies.length,0);
console.log("Environment descriptors verified:",variants.map(e=>e.kind+":"+e.location).join(", "));
