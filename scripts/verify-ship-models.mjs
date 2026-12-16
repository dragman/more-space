import fs from "node:fs";
import assert from "node:assert/strict";
for(const [name,length,width,height] of [["scout",1.48,.89,.32],["dreadnought",3.78,2.08,.65]]){
 const bytes=fs.readFileSync(new URL("../www/assets/ships/"+name+".glb",import.meta.url));
 assert.equal(bytes.toString("ascii",0,4),"glTF");
 assert.equal(bytes.readUInt32LE(4),2);
 assert.equal(bytes.readUInt32LE(8),bytes.length);
 const n=bytes.readUInt32LE(12);
 const gltf=JSON.parse(bytes.toString("utf8",20,20+n));
 const bounds=gltf.meshes.flatMap(m=>m.primitives.map(p=>gltf.accessors[p.attributes.POSITION]));
 for(const [i,dim] of [width,height,length].entries()){
  assert.ok(Math.abs(Math.max(...bounds.map(b=>b.max[i]))-dim/2)<1e-5);
  assert.ok(Math.abs(Math.min(...bounds.map(b=>b.min[i]))+dim/2)<1e-5);
 }
 assert.ok(gltf.materials.some(m=>m.name==="FactionAccent"));
 assert.ok(gltf.materials.some(m=>m.name==="EngineGlow"));
 assert.ok(Math.abs(gltf.nodes.find(n=>n.name==="NoseReference").translation[2]-length/2)<1e-5);
 assert.equal(gltf.images?.length,1,"One embedded tinted atlas per model");
 assert.ok(gltf.images[0].bufferView!==undefined&&!gltf.images[0].uri);
 const hull=gltf.materials.find(m=>m.name==="HullTextured");
 assert.ok(hull?.pbrMetallicRoughness?.baseColorTexture);
 for(const mesh of gltf.meshes)for(const p of mesh.primitives){
  if(gltf.materials[p.material].pbrMetallicRoughness?.baseColorTexture)assert.ok(p.attributes.TEXCOORD_0!==undefined);
 }
 assert.ok(bytes.length<100000,"Hull should remain a small web asset");
 console.log(name,bytes.length,"bytes; centred, +Z forward, expected dimensions");
}
