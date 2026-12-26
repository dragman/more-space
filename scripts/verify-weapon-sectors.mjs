import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
import * as wasm from "../pkg/more_space.js";
wasm.initSync({module:fs.readFileSync(new URL("../pkg/more_space_bg.wasm",import.meta.url))});
const moduleUrl=source=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const transpile=path=>ts.transpileModule(fs.readFileSync(new URL(path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const spatial=moduleUrl(transpile("../www/spatial.ts"));
const {createWeaponSectorResolver,sectorGeometry}=await import(moduleUrl(transpile("../www/weapon-envelope-data.ts").replace('"./spatial"',JSON.stringify(spatial))));
let calls=0;
const weaponSectors=createWeaponSectorResolver(request=>{calls++;return wasm.fitted_weapon_sectors(request);});

const ships=[
 {archetype:"scout",modules:[["weapon-positive-x","stock_weapon"],["weapon-negative-x","improved_weapon"]],origin:[2,-3],heading:"east",yaw:Math.PI/2},
 {archetype:"dreadnaught",modules:[["dorsal-positive-x","stock_weapon"],["forward-negative-x","improved_weapon"]],origin:[-2,1],heading:"north_west",yaw:-Math.PI/6},
 {archetype:"capital",modules:[],origin:[0,0],heading:"east",yaw:Math.PI/2}
];
const sectors=ships.flatMap(ship=>weaponSectors({...ship,origin:{q:ship.origin[0],r:ship.origin[1]}}));
assert.equal(sectors.length,4);
assert.deepEqual(sectorGeometry([]),{vertices:[],indices:[]});
const meshes=sectors.map(s=>sectorGeometry([s]));
// Sample actual rendered triangle interpolation rather than reimplementing
// the expected-damage formula. Each fitted sector adds to overlapping ones.
function sample({vertices,indices},q,r){
 for(let i=0;i<indices.length;i+=3){
  const [a,b,c]=indices.slice(i,i+3).map(j=>vertices[j]);
  const determinant=(b.r-c.r)*(a.q-c.q)+(c.q-b.q)*(a.r-c.r);
  if(Math.abs(determinant)<1e-10)continue;
  const u=((b.r-c.r)*(q-c.q)+(c.q-b.q)*(r-c.r))/determinant;
  const v=((c.r-a.r)*(q-c.q)+(a.q-c.q)*(r-c.r))/determinant,w=1-u-v;
  if(Math.min(u,v,w)>=-1e-9)return u*a.damage+v*b.damage+w*c.damage;
 }
 return 0;
}
const targets=[];
for(let q=-16;q<=16;q++)for(let r=-16;r<=16;r++)targets.push([q,r]);
const reply=JSON.parse(wasm.weapon_envelope(JSON.stringify({ships,targets})));
assert.equal(reply.ok,true);
for(const [i,[q,r]] of targets.entries()){
 const actual=meshes.reduce((sum,mesh)=>sum+sample(mesh,q,r),0);
 assert.ok(Math.abs(actual-reply.value[i])<1e-7,`Sector mismatch at ${q},${r}: ${actual} vs ${reply.value[i]}`);
}
const selected=weaponSectors({...ships[0],origin:{q:2,r:-3}},"weapon-negative-x");
assert.deepEqual(selected.map(s=>s.selected),[false,true]);
assert.equal(calls,3);
console.log("Continuous weapon sectors match canonical expected damage, range, heading and overlap");
