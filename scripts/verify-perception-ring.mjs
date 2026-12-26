import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/perception-ring.ts",import.meta.url),"utf8");
const url="data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
const {buildRingProfile,writeRingFrame}=await import(url);
const n=192,sensors=[{x:0,z:0,radius:10},{x:4,z:0,radius:8}];
const mass=[{x:15,z:0,magnitude:36,confidence:.8}];
const energy=[
 {x:0,z:-15,intensity:10,confidence:.9,retention:0},
 {x:0,z:15,intensity:8,confidence:.9,retention:.8}
];
const profile=buildRingProfile(sensors,mass,energy,n);
assert.equal(profile.radii[0],12);
assert.equal(profile.radii[n/2],10);
assert.deepEqual(profile.radii,buildRingProfile(sensors,[],[],n).radii,"signals must not change detection range");
assert.ok(profile.mass[0]>profile.mass[5]&&profile.mass[5]>0,"mass is broad");
assert.ok(profile.mass[n-1]>0,"mass wraps around the ring seam");
assert.equal(profile.mass[n/2],0);
assert.ok(profile.energy[3*n/4]>0);
assert.equal(profile.energy[3*n/4+5],0,"transient energy has a sharp angular peak");
assert.ok(profile.energy[n/4+5]>0,"retained energy is broad");
const center={x:4,y:.18,z:5},positions=new Float32Array((n+1)*6),colors=new Float32Array((n+1)*8);
const height=i=>positions[i*6+1]-center.y;
const color=i=>Array.from(colors.slice(i*8,i*8+3));
assert.equal(writeRingFrame(profile,center,2,0,false,positions,colors),true);
const peak=height(3*n/4),sustained=height(n/4);
assert.ok(peak>0&&sustained>0&&height(0)>0);
assert.ok(color(0)[2]>color(0)[0],"mass is blue");
assert.ok(color(3*n/4)[0]>color(3*n/4)[2],"transient is amber");
assert.deepEqual(positions.slice(0,6),positions.slice(n*6),"closed seam");
assert.equal(writeRingFrame(profile,center,2,1100,false,positions,colors),true);
assert.equal(height(3*n/4),peak);
assert.equal(height(n/4),sustained);
for(let i=0;i<n;i++){
 const x=(positions[i*6]+positions[i*6+3])/2-center.x,z=(positions[i*6+2]+positions[i*6+5])/2-center.z;
 assert.ok(Math.abs(Math.hypot(x,z)-profile.radii[i])<1e-5,"ribbon centre preserves visual envelope");
}
console.log("Perception ring: formation envelope, bearings, colour, persistent energy verified");

// Local geometry must be independent of the formation's world translation.
const local=new Float32Array(positions.length);
writeRingFrame(profile,{x:0,y:0,z:0},2,1100,false,local,colors);
for(let i=0;i<local.length;i+=3){
 assert.ok(Math.abs(local[i]+center.x-positions[i])<1e-5);
 assert.ok(Math.abs(local[i+1]+center.y-positions[i+1])<1e-5);
 assert.ok(Math.abs(local[i+2]+center.z-positions[i+2])<1e-5);
}

const massOnly=buildRingProfile(sensors,mass,[],n);
assert.equal(writeRingFrame(massOnly,center,2,0,false,positions,colors),true);
const before=positions.slice();
writeRingFrame(massOnly,center,2,500,false,positions,colors);
assert.notEqual(positions[1],before[1]);
for(let i=0;i<positions.length;i+=3){assert.equal(positions[i],before[i]);assert.equal(positions[i+2],before[i+2]);}
assert.equal(writeRingFrame(massOnly,center,2,500,true,positions,colors),false);
assert.deepEqual(positions,before);
const certain=buildRingProfile(sensors,[{...mass[0],confidence:1}],[],n);
assert.equal(writeRingFrame(certain,center,2,500,false,positions,colors),false);

const empty=buildRingProfile(sensors,[],[],n);
assert.equal(writeRingFrame(empty,center,2,0,false,positions,colors),false);
assert.equal(colors[0],colors[1]);
assert.equal(colors[1],colors[2]);
assert.ok(colors[3]===Math.fround(.32),"idle ring is dim");
const idleAlpha=colors[3];
writeRingFrame(massOnly,center,2,0,false,positions,colors);
assert.ok(colors[3]>idleAlpha,"mass increases opacity");

const energyOnly=buildRingProfile(sensors,[],energy,n);
assert.equal(writeRingFrame(energyOnly,center,2,0,false,positions,colors),false);
const energyPositions=positions.slice(),energyColors=colors.slice();
writeRingFrame(energyOnly,center,2,60000,false,positions,colors);
assert.deepEqual(positions,energyPositions);
assert.deepEqual(colors,energyColors);
const decayed=buildRingProfile(sensors,[],energy.map(e=>({...e,intensity:e.intensity*.25})),n);
writeRingFrame(decayed,center,2,60000,false,positions,colors);
assert.ok(positions[3*n/4*6+1]<energyPositions[3*n/4*6+1]);

const curtainPositions=new Float32Array((n+1)*12),curtainColors=new Float32Array((n+1)*16);
writeRingFrame(profile,center,2,0,false,curtainPositions,curtainColors);
const base=(n+1)*2,peakIndex=3*n/4,foot=base+peakIndex*2,top=foot+1;
assert.equal(curtainPositions[foot*3+1],Math.fround(center.y));
assert.equal(curtainPositions[top*3+1],curtainPositions[peakIndex*6+1]);
assert.equal(curtainColors[foot*4+3],0);
assert.ok(curtainColors[top*4+3]>0);
assert.deepEqual(curtainColors.slice(top*4,top*4+3),curtainColors.slice(peakIndex*8,peakIndex*8+3));
assert.deepEqual(curtainPositions.slice(base*3,base*3+6),curtainPositions.slice(-6));
