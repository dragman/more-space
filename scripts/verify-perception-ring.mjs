import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/perception-ring.ts",import.meta.url),"utf8");
const url="data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
const {buildRingProfile,ringEnergyLevel,energyObservationKey,writeRingFrame}=await import(url);
const n=192,sensors=[{x:0,z:0,radius:10},{x:4,z:0,radius:8}];
const mass=[{x:15,z:0,magnitude:36,confidence:.8}];
const energy=[
 {x:0,z:-15,intensity:10,confidence:.9,retention:0,start:0},
 {x:0,z:15,intensity:8,confidence:.9,retention:.8,start:0}
];
const profile=buildRingProfile(sensors,mass,energy,n);
assert.equal(profile.radii[0],12);
assert.equal(profile.radii[n/2],10);
assert.deepEqual(profile.radii,buildRingProfile(sensors,[],[],n).radii,"signals must not change detection range");
assert.ok(profile.mass[0]>profile.mass[5]&&profile.mass[5]>0,"mass is broad");
assert.ok(profile.mass[n-1]>0,"mass wraps around the ring seam");
assert.equal(profile.mass[n/2],0);
assert.ok(profile.energy[0].weights[3*n/4]>0);
assert.equal(profile.energy[0].weights[3*n/4+5],0,"transient energy has a sharp angular peak");
assert.ok(profile.energy[1].weights[n/4+5]>0,"retained energy is broad");
assert.ok(ringEnergyLevel(0,0,false).level>ringEnergyLevel(0,400,false).level);
assert.deepEqual(ringEnergyLevel(0,1100,false),{level:0,animating:false});
assert.ok(ringEnergyLevel(.8,400,false).level>ringEnergyLevel(.8,0,false).level);
assert.deepEqual(ringEnergyLevel(.8,1100,false),{level:1,animating:false});
assert.equal(ringEnergyLevel(0,1100,true).level,1,"reduced motion uses a static observation");
assert.notEqual(energyObservationKey("a",1,0),energyObservationKey("a",2,0));
assert.equal(energyObservationKey("a",1,.8),energyObservationKey("a",2,.8));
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
assert.ok(height(3*n/4)<peak&&Math.abs(height(3*n/4))<1e-6);
assert.ok(height(n/4)>sustained);
for(let i=0;i<n;i++){
 const x=(positions[i*6]+positions[i*6+3])/2-center.x,z=(positions[i*6+2]+positions[i*6+5])/2-center.z;
 assert.ok(Math.abs(Math.hypot(x,z)-profile.radii[i])<1e-5,"ribbon centre preserves visual envelope");
}
console.log("Perception ring: formation envelope, bearings, colour, pulse and sustained lifetimes verified");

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
assert.ok(colors[3]<.25,"idle ring is dim");
const idleAlpha=colors[3];
writeRingFrame(massOnly,center,2,0,false,positions,colors);
assert.ok(colors[3]>idleAlpha,"mass increases opacity");
