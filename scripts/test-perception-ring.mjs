import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/perception-ring.ts",import.meta.url),"utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {writeRingFrame}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
function frame(mass,energy){
 const positions=new Float32Array(24),colors=new Float32Array(32);
 writeRingFrame({radii:Float32Array.of(10),mass:Float32Array.of(mass),energy:Float32Array.of(energy),massBands:[]},{x:0,y:0,z:0},1,0,true,positions,colors);
 return {positions,colors};
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
const idle=frame(0,0);
near(idle.colors[0],.45);near(idle.colors[3],.32);near(idle.colors[23],0);
for(const [mass,energy] of [[.04,0],[0,.04],[.04,.04],[1,0],[0,1]]){
 const {positions,colors}=frame(mass,energy);
 near(positions[1],mass*1.1+energy*1.8);
 near(positions[0],10-(.025+mass*.055+energy*.085));
 near(colors[3],.32+.68*Math.sqrt(Math.min(1,mass+energy)));
 near(colors[23],.65*Math.sqrt(Math.min(1,mass+energy)));
 if(mass&&!energy)assert.ok(colors[2]>colors[0]);
 if(energy&&!mass)assert.ok(colors[0]>colors[2]);
}
assert.ok(frame(.04,0).colors[3]>idle.colors[3]);
assert.ok(frame(.25,0).colors[3]>frame(.04,0).colors[3]);
console.log("Radar signal visual response verified");
