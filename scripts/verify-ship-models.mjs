import {resolveBabylonImports} from "./babylon-module-url.mjs";
import fs from "node:fs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {captureComponentPaint,applyComponentPaint} from "../www/ship-component-materials.mjs";
import {componentGlb} from "../www/ship-component-glb.mjs";
import {extractComponent} from "../www/ship-component-geometry.mjs";

const variantExtension = "KHR_materials_variants";
for (const [name, length, maxWidth, emissive] of [
 ["scout", 1.48, .89, true],
 ["dreadnought", 3.78, 2.08, false],
 ["capital", 3.78, 1.30, true],
]) {
 const bytes = fs.readFileSync(new URL("../www/assets/ships/" + name + ".glb", import.meta.url));
 assert.equal(bytes.toString("ascii", 0, 4), "glTF");
 assert.equal(bytes.readUInt32LE(4), 2);
 assert.equal(bytes.readUInt32LE(8), bytes.length);
 const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
 const primitives = gltf.meshes.flatMap(mesh => mesh.primitives);
 const bounds = primitives.map(primitive => gltf.accessors[primitive.attributes.POSITION]);
 for (const axis of [0, 1, 2]) {
  const min = Math.min(...bounds.map(bound => bound.min[axis]));
  const max = Math.max(...bounds.map(bound => bound.max[axis]));
  assert.ok(Math.abs(min + max) < 1e-5, "centred geometry");
  if (axis === 0) assert.ok(max - min <= maxWidth + 1e-5);
  if (axis === 2) assert.ok(Math.abs(max - min - length) < 1e-5);
 }
 assert.ok(Math.abs(gltf.nodes.find(node => node.name === "NoseReference").translation[2] - length / 2) < 1e-5);
 assert.ok(gltf.images.every(image => image.bufferView !== undefined && !image.uri), "embedded textures");
 const variants = gltf.extensions[variantExtension].variants;
 for (const primitive of primitives) {
  assert.ok(primitive.attributes.TEXCOORD_0 !== undefined);
  assert.ok(primitive.attributes.TANGENT !== undefined);
  const paints = new Map(primitive.extensions[variantExtension].mappings.flatMap(
   mapping => mapping.variants.map(index => [variants[index].name, mapping.material]),
  ));
  assert.equal(paints.get("Blue"), primitive.material, "blue paint is the default");
  const blue = gltf.materials[paints.get("Blue")];
  const red = gltf.materials[paints.get("Red")];
  const bluePbr = blue.pbrMetallicRoughness;
  const redPbr = red.pbrMetallicRoughness;
  const imageOf = texture => gltf.textures[texture.index].source;
  assert.notEqual(imageOf(bluePbr.baseColorTexture), imageOf(redPbr.baseColorTexture));
  assert.equal(imageOf(bluePbr.metallicRoughnessTexture), imageOf(redPbr.metallicRoughnessTexture));
  assert.equal(imageOf(blue.normalTexture), imageOf(red.normalTexture));
  assert.equal(imageOf(blue.occlusionTexture), imageOf(red.occlusionTexture));
  assert.equal(Boolean(blue.emissiveTexture), emissive);
  assert.equal(Boolean(red.emissiveTexture), emissive);
  if (emissive) assert.equal(imageOf(blue.emissiveTexture), imageOf(red.emissiveTexture));
 }
 console.log(name, bytes.length, "bytes; centred, +Z forward, embedded faction PBR maps");
}

// Component membership is in the original GLB index space, not the engine's
// post-import vertex buffer. Validate the manifest against the exact asset.
const manifest = JSON.parse(fs.readFileSync(new URL("../www/assets/ships/mesh-components.json", import.meta.url), "utf8"));
assert.equal(manifest.version, 1);
assert.deepEqual(Object.keys(manifest.ships).sort(), ["capital", "dreadnought", "scout"]);
for (const [name, ship] of Object.entries(manifest.ships)) {
 const bytes = fs.readFileSync(new URL("../www/assets/ships/" + ship.asset, import.meta.url));
 assert.equal(ship.asset, name + ".glb");
 assert.equal(createHash("sha256").update(bytes).digest("hex"), ship.source_sha256, name + " changed: re-review membership");
 const jsonLength = bytes.readUInt32LE(12);
 const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength));
 assert.equal(bytes.readUInt32LE(24 + jsonLength), 0x004e4942);
 const bin = 28 + jsonLength;
 const node = gltf.nodes.find(n => n.name === ship.node);
 assert.equal(node.mesh, ship.mesh);
 for (const transform of ["translation","rotation","scale","matrix"]) assert.equal(node[transform], undefined);
 const primitives = gltf.meshes[ship.mesh].primitives;
 assert.equal(primitives.length, 1);
 const p = primitives[ship.primitive];
 assert.equal(p.mode ?? 4, 4);
 assert.equal(p.attributes.POSITION, ship.position_accessor);
 assert.equal(p.indices, ship.index_accessor);
 function readAccessor(index, type, widths, dimensions) {
  const accessor = gltf.accessors[index], view = gltf.bufferViews[accessor.bufferView];
  assert.equal(accessor.type, type);
  assert.equal(view.buffer, 0);
  assert.ok(!accessor.sparse && !accessor.normalized);
  const [width, read] = widths[accessor.componentType] ?? [];
  assert.ok(width, "supported component type");
  const start = bin + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  return Array.from({length:accessor.count}, (_, i) =>
   Array.from({length:dimensions}, (_, j) =>
    bytes[read](start + i * (view.byteStride ?? width * dimensions) + j * width)));
 }
 const positions = readAccessor(ship.position_accessor, "VEC3", {5126:[4,"readFloatLE"]}, 3);
 const indices = readAccessor(ship.index_accessor, "SCALAR", {5121:[1,"readUInt8"],5123:[2,"readUInt16LE"],5125:[4,"readUInt32LE"]}, 1).flat();
 assert.equal(positions.length, ship.vertex_count);
 assert.equal(indices.length, ship.triangle_count * 3);
 function claim(ranges, owners, component) {
  assert.ok(ranges.length, component + " empty ranges");
  const entries = [];
  let end = 0;
  for (const [start, count] of ranges) {
   assert.ok(Number.isSafeInteger(start) && Number.isSafeInteger(count) && count > 0 && start >= end && start + count <= owners.length, component + " invalid range");
   end = start + count;
   for (let i = start; i < end; i++) {
    assert.equal(owners[i], undefined, component + " duplicate membership");
    owners[i] = component;
    entries.push(i);
   }
  }
  return entries;
 }
 // Decode every authored attribute, not just positions, for extraction parity.
 const attributes = Object.fromEntries(Object.entries(p.attributes).map(([semantic,index])=>{
  const accessor=gltf.accessors[index];
  const size={SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[accessor.type];
  assert.ok(size);
  const values=readAccessor(index,accessor.type,{5126:[4,"readFloatLE"],5121:[1,"readUInt8"],5123:[2,"readUInt16LE"],5120:[1,"readInt8"],5122:[2,"readInt16LE"],5125:[4,"readUInt32LE"]},size);
  return [semantic,{data:Float64Array.from(values.flat()),size}];
 }));
 const vertexOwner = new Array(positions.length).fill(undefined);
 const triangleOwner = new Array(ship.triangle_count).fill(undefined);
 const ids = new Set();
 const equipment = [];
 for (const component of ship.components) {
  const {id} = component;
  assert.ok(!ids.has(id)); ids.add(id);
  assert.ok(["structure", "equipment"].includes(component.kind));
  const vertices = claim(component.vertex_ranges, vertexOwner, id);
  const triangles = claim(component.triangle_ranges, triangleOwner, id);
  const extracted=extractComponent(component,attributes,indices);
  assert.equal(extracted.indices.length,triangles.length*3);
  for(const [i,t] of triangles.entries()){
   for(let corner=0;corner<3;corner++){
    const source=indices[t*3+corner], local=extracted.indices[i*3+corner];
    assert.equal(vertices[local],source);
    for(const [semantic,{data,size}] of Object.entries(attributes)){
     assert.deepEqual(extracted.attributes[semantic].data.subarray(local*size,(local+1)*size),
      data.subarray(source*size,(source+1)*size),id+" "+semantic+" extraction parity");
    }
   }
  }
  const referenced = new Set(triangles.flatMap(t => indices.slice(t * 3, t * 3 + 3)));
  assert.deepEqual(referenced, new Set(vertices), id + " triangle/vertex membership mismatch");
  for (let axis = 0; axis < 3; axis++) {
   const values = vertices.map(v => positions[v][axis]);
   const low = Math.min(...values), high = Math.max(...values);
   assert.ok(Math.abs(low - component.bounds[0][axis]) < 1e-6);
   assert.ok(Math.abs(high - component.bounds[1][axis]) < 1e-6);
   assert.ok(Math.abs((low + high) / 2 - component.pivot[axis]) < 1e-6);
  }
  if (component.kind === "equipment") equipment.push(component.equipment.slot);
  else assert.equal(component.equipment, undefined);
 }
 assert.ok(vertexOwner.every(Boolean), name + " unassigned vertices");
 assert.ok(triangleOwner.every(Boolean), name + " unassigned triangles");
 assert.deepEqual(equipment.sort(), name === "scout" ? ["weapon","weapon"] : name === "dreadnought" ? ["engine","engine"] : []);
 // A hardpoint exists independently of whether a stock part occupies it.
 const hardpointIds = new Set(), stock = new Set();
 const dot = (a,b) => a.reduce((sum,v,i) => sum+v*b[i],0);
 const sub = (a,b) => a.map((v,i) => v-b[i]);
 const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const near = (a,b) => Math.abs(a-b) < 1e-6;
 const unit = v => v.map(x => x/Math.hypot(...v));
 const byId = new Map(ship.components.map(c => [c.id,c]));
 for (const point of ship.hardpoints) {
  const {id,slot,position,normal,forward,stock_component,parent_component,surface_triangle,status} = point;
  assert.ok(!hardpointIds.has(id)); hardpointIds.add(id);
  assert.ok(["engine","weapon"].includes(slot));
  for (const vector of [position,normal,forward]) {
   assert.equal(vector.length,3);
   assert.ok(vector.every(Number.isFinite));
  }
  assert.ok(near(Math.hypot(...normal),1));
  assert.ok(near(Math.hypot(...forward),1));
  assert.ok(near(dot(normal,forward),0));
  assert.ok(dot(forward,ship.forward)>0.99);
  if (stock_component !== null) {
   assert.equal(status,"stock-frame-provisional");
   assert.equal(parent_component,null);
   assert.equal(surface_triangle,undefined);
   assert.ok(!stock.has(stock_component)); stock.add(stock_component);
   const component = byId.get(stock_component);
   assert.equal(component.kind,"equipment");
   assert.equal(component.equipment.slot,slot);
   assert.ok(position.every((v,i) => v >= component.bounds[0][i]-1e-6 && v <= component.bounds[1][i]+1e-6));
  } else {
   assert.equal(status,"surface-validated");
   assert.equal(byId.get(parent_component).kind,"structure");
   assert.ok(Number.isInteger(surface_triangle) && surface_triangle>=0 && surface_triangle<ship.triangle_count);
   assert.equal(triangleOwner[surface_triangle],parent_component);
   const [a,b,c] = indices.slice(surface_triangle*3,surface_triangle*3+3).map(i=>positions[i]);
   const ab=sub(b,a), ac=sub(c,a), ap=sub(position,a);
   const faceNormal=unit(cross(ab,ac));
   assert.ok(near(dot(faceNormal,normal),1),id+" normal must follow authored winding");
   assert.ok(near(dot(ap,faceNormal),0),id+" must lie on surface plane");
   const uu=dot(ab,ab),uv=dot(ab,ac),vv=dot(ac,ac),pu=dot(ap,ab),pv=dot(ap,ac);
   const denominator=uu*vv-uv*uv;
   const alpha=(vv*pu-uv*pv)/denominator, beta=(uu*pv-uv*pu)/denominator;
   assert.ok(alpha>=-1e-6 && beta>=-1e-6 && alpha+beta<=1+1e-6,id+" must lie inside source triangle");
  }
 }
 assert.deepEqual(stock,new Set(ship.components.filter(c=>c.kind==="equipment").map(c=>c.id)));
 assert.deepEqual(ship.hardpoints.map(p=>p.slot).sort(),
  name==="scout"?["weapon","weapon"]:name==="dreadnought"?["engine","engine","weapon","weapon","weapon","weapon"]:[]);
 console.log(name, ids.size, "components;", ship.vertex_count, "vertices and", ship.triangle_count, "triangles accounted for;", ship.hardpoints.length, "hardpoints");
}

 // Load generated components with the actual Babylon glTF loader, not a
 // second hand-written conversion. NullEngine checks geometry and materials.
const {weaponMountYaw,pulseSurfaceRotation,mountWeapon,authoredMountParent}=await import("../www/weapon-mount-yaw.mjs");
const {NullEngine,Scene,LoadAssetContainerAsync,Vector3,TransformNode}=await import("@babylonjs/core");
await import("@babylonjs/loaders/glTF/index.js");
const {KHR_materials_variants}=await import("@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_variants.js");
const engine=new NullEngine();
const scene=new Scene(engine);
try {
 // Exercise the production mount transform without another scene or browser.
 for(const normal of [[0,1,0],[1,0,0],[-1,0,0]]){
  for(const spec of [
   {normal:[0,1,0],forward:[1,0,0],socket:[.1,.2,.3],scale:.4},
   {normal:[1,0,0],forward:[0,0,-1],socket:[-.2,0,.1],scale:1}
  ]){
   const parent=new TransformNode("mount-test-parent",scene);
   parent.rotation.y=.4;
   const mesh=new TransformNode("mount-test-asset",scene);
   const position=new Vector3(.2,.3,.4);
   const traverse=mountWeapon(parent,mesh,position,normal,0,{...spec,fallbackForward:[0,0,1],traverse:Math.PI/3},"test");
   for(const angle of [0,.4,-.4]){
    traverse.rotation.y=angle;
    const matrix=mesh.computeWorldMatrix(true);
    const parentMatrix=parent.computeWorldMatrix(true);
    const socket=Vector3.TransformCoordinates(Vector3.FromArray(spec.socket),matrix);
    assert.ok(Vector3.Distance(socket,Vector3.TransformCoordinates(position,parentMatrix))<1e-5,"mount socket remains fixed during traverse");
    const actual=Vector3.TransformNormal(Vector3.FromArray(spec.normal),matrix).normalize();
    const expected=Vector3.TransformNormal(Vector3.FromArray(normal),parentMatrix).normalize();
    assert.ok(Vector3.Dot(actual,expected)>.99999,"weapon normal follows surface");
    const forward=Vector3.TransformNormal(Vector3.FromArray(spec.forward),matrix).normalize();
    assert.ok(Vector3.Dot(forward,Vector3.TransformNormal(Vector3.Forward(),traverse.computeWorldMatrix(true)).normalize())>.99999,"weapon forward follows traverse");
   }
   parent.dispose();
  }
 }
 for(const [name,ship] of Object.entries(manifest.ships)){
  const source=fs.readFileSync(new URL("../www/assets/ships/"+ship.asset,import.meta.url));
  const generated=componentGlb(source,ship);
  const asset=await LoadAssetContainerAsync(generated,scene,{pluginExtension:".glb"});
  try {
   for(const component of ship.components){
    const mesh=asset.meshes.find(m=>m.name===component.id);
    assert.ok(mesh,name+" missing "+component.id);
    assert.equal(mesh.getTotalVertices(),component.vertex_ranges.reduce((n,r)=>n+r[1],0));
    assert.equal(mesh.getTotalIndices(),3*component.triangle_ranges.reduce((n,r)=>n+r[1],0));
    assert.ok(mesh.material?.albedoTexture);
   }
   const root=asset.rootNodes.find(n=>KHR_materials_variants.GetAvailableVariants(n).includes("Red"));
   assert.ok(root,name+" missing faction variants");
   if(name==="scout"){
    const visual=new TransformNode("scout-test-visual",scene);
    visual.rotation.y=Math.PI;
    root.parent=visual;
    const meshes=ship.components.map(c=>asset.meshes.find(m=>m.name===c.id));
    for(const point of ship.hardpoints){
     const stock=meshes.find(m=>m.name===point.stock_component);
     const parent=authoredMountParent(meshes,"",point,visual);
     assert.equal(parent,stock.parent,"replacement and stock use the same authored frame");
     const contact=Vector3.FromArray(point.position);
     const matrix=parent.computeWorldMatrix(true);
     const socket=Vector3.TransformCoordinates(contact,matrix);
     const normal=Vector3.TransformNormal(Vector3.FromArray(point.normal),matrix);
     assert.ok(socket.x*normal.x>0,"scout mount normal points outwards");
     const replacement=new TransformNode("test-railgun",scene);
     const spec={normal:[0,1,0],forward:[1,0,0],socket:[.1,.2,.3],scale:.4,traverse:Math.PI/6,fallbackForward:point.forward};
     const traverse=mountWeapon(parent,replacement,contact,point.normal,0,spec,point.id);
     const fitted=Vector3.TransformCoordinates(Vector3.FromArray(spec.socket),replacement.computeWorldMatrix(true));
     assert.ok(Vector3.Distance(fitted,socket)<1e-5,"replacement socket matches authored stock contact");
     const other=ship.hardpoints.find(p=>p!==point);
     const otherSocket=Vector3.TransformCoordinates(Vector3.FromArray(other.position),matrix);
     assert.ok(fitted.x*otherSocket.x<0,"mixed loadout sockets occupy opposite sides");
     traverse.parent.dispose();
    }
    root.parent=null;visual.dispose();
   }
   if(name==="dreadnought"){
    const visual=new TransformNode("test-visual",scene);
    visual.rotation.y=Math.PI;
    root.parent=visual;
    const chassis=asset.meshes.find(m=>m.name==="chassis");
    for(const point of ship.hardpoints.filter(p=>p.slot==="weapon")){
     const component=ship.components.find(c=>c.id===point.parent_component);
     const socket=Vector3.TransformCoordinates(Vector3.FromArray(point.position).subtract(Vector3.FromArray(component.pivot)),chassis.computeWorldMatrix(true));
     const yaw=point.id.endsWith("positive-x")?-90:90;
     for(const forward of [Math.PI,Math.PI/2]){
      const mount=new TransformNode("test-mount",scene);mount.parent=chassis;
      mount.rotation.y=weaponMountYaw(chassis,yaw,forward);
      const direction=Vector3.TransformNormal(new Vector3(Math.sin(forward),0,Math.cos(forward)),mount.computeWorldMatrix(true)).normalize();
      assert.ok(direction.x*socket.x>0,point.id+" must fire outwards");
      assert.ok(Math.abs(direction.x-Math.sin(yaw*Math.PI/180))<1e-5,point.id+" canonical yaw");
      if(forward===Math.PI){
       const pulse=new TransformNode("test-pulse",scene);pulse.parent=mount;
       pulse.rotationQuaternion=pulseSurfaceRotation(mount,yaw,[0,1,0]);
       const matrix=pulse.computeWorldMatrix(true);
       assert.ok(Vector3.Dot(Vector3.TransformNormal(new Vector3(1,0,0),matrix).normalize(),Vector3.Up())>.99999,"pulse attachment faces up");
       assert.ok(Vector3.Dot(Vector3.TransformNormal(new Vector3(0,0,-1),matrix).normalize(),direction)>.99999,"pulse barrel remains aligned");
      }
      mount.dispose();
     }
    }
    // Exercise the current production mount with the actual authored pulse mesh.
    const scout=manifest.ships.scout;
    const sourcePoint=scout.hardpoints.find(p=>p.stock_component==="equipment-negative-x");
    const sourceComponent=scout.components.find(c=>c.id===sourcePoint.stock_component);
    const pulseAsset=await LoadAssetContainerAsync(componentGlb(fs.readFileSync(new URL("../www/assets/ships/"+scout.asset,import.meta.url)),scout),scene,{pluginExtension:".glb"});
    try {
     const source=pulseAsset.meshes.find(m=>m.name===sourceComponent.id);
     const spec={normal:sourcePoint.normal,forward:sourcePoint.forward,socket:Vector3.FromArray(sourcePoint.position).subtract(Vector3.FromArray(sourceComponent.pivot)).asArray(),scale:1,traverse:Math.PI/3};
     const results=[];
     for(const point of ship.hardpoints.filter(p=>p.slot==="weapon")){
      const pulse=source.clone("test-fitted-"+point.id,chassis,true);
      const component=ship.components.find(c=>c.id===point.parent_component);
      const contact=Vector3.FromArray(point.position).subtract(Vector3.FromArray(component.pivot));
      const yaw=point.id.endsWith("positive-x")?-90:90;
      const traverse=mountWeapon(chassis,pulse,contact,point.normal,yaw,{...spec,fallbackForward:point.forward},point.id);
      const matrix=pulse.computeWorldMatrix(true), parentMatrix=chassis.computeWorldMatrix(true);
      const socketError=Vector3.Distance(Vector3.TransformCoordinates(Vector3.FromArray(spec.socket),matrix),Vector3.TransformCoordinates(contact,parentMatrix));
      const normalDot=Vector3.Dot(Vector3.TransformNormal(Vector3.FromArray(spec.normal),matrix).normalize(),Vector3.TransformNormal(Vector3.FromArray(point.normal),parentMatrix).normalize());
      const forwardDot=Vector3.Dot(Vector3.TransformNormal(Vector3.FromArray(spec.forward),matrix).normalize(),new Vector3(Math.sin(yaw*Math.PI/180),0,Math.cos(yaw*Math.PI/180)));
      results.push({id:point.id,socketError,normalDot,forwardDot});
      traverse.parent.dispose();
     }
     console.log("Fitted dreadnought pulse mount diagnostics",JSON.stringify(results));
     for(const result of results){
      assert.ok(result.socketError<1e-5,result.id+" socket contact");
      assert.ok(result.normalDot>.99999,result.id+" surface normal");
      assert.ok(result.forwardDot>.99999,result.id+" canonical barrel direction");
     }
    } finally {pulseAsset.dispose();}
    root.parent=null;visual.dispose();
   }
   const blue=ship.components.map(c=>asset.meshes.find(m=>m.name===c.id).material);
   KHR_materials_variants.SelectVariant(root,"Red");
   for(const [i,c] of ship.components.entries()){
    const red=asset.meshes.find(m=>m.name===c.id).material;
    assert.notEqual(red,blue[i]);
    assert.ok(red.albedoTexture);
   }
   KHR_materials_variants.SelectVariant(root,"Blue");
   for(const [i,c] of ship.components.entries())assert.equal(asset.meshes.find(m=>m.name===c.id).material,blue[i]);
   const paints=captureComponentPaint(root,ship.components.map(c=>asset.meshes.find(m=>m.name===c.id)),KHR_materials_variants);
   // Compare every reconstructed world-space vertex against the stock mesh.
   const stock=await LoadAssetContainerAsync(new Uint8Array(source),scene,{pluginExtension:".glb"});
   try {
    const original=stock.meshes.find(m=>m.getTotalVertices()===ship.vertex_count);
    assert.ok(original);
    const sourcePositions=original.getVerticesData("position");
    original.computeWorldMatrix(true);
    for(const component of ship.components){
     const mesh=asset.meshes.find(m=>m.name===component.id);
     mesh.computeWorldMatrix(true);
     const positions=mesh.getVerticesData("position");
     const vertices=component.vertex_ranges.flatMap(([start,count])=>Array.from({length:count},(_,i)=>start+i));
     for(const [i,v] of vertices.entries()){
      const actual=Vector3.TransformCoordinates(Vector3.FromArray(positions,i*3),mesh.getWorldMatrix());
      const expected=Vector3.TransformCoordinates(Vector3.FromArray(sourcePositions,v*3),original.getWorldMatrix());
      assert.ok(Vector3.Distance(actual,expected)<1e-5,component.id+" assembled position");
     }
    }
    const a=asset.instantiateModelsToScene(n=>"a-"+n,false,{doNotInstantiate:true});
    const b=asset.instantiateModelsToScene(n=>"b-"+n,false,{doNotInstantiate:true});
    try {
     const find=(entries,prefix,id)=>entries.rootNodes.flatMap(n=>[n,...n.getDescendants(false)]).find(n=>n.name===prefix+id);
     const id=ship.components[0].id;
     const first=find(a,"a-",id), second=find(b,"b-",id);
     const sibling=find(a,"a-",ship.components[1].id);
     assert.ok(first&&second&&sibling);
     assert.equal(first.geometry,second.geometry);
     const paint=(entries,prefix,colour)=>applyComponentPaint(
      ship.components.map(c=>find(entries,prefix,c.id)),colour,paints,m=>m.name.slice(prefix.length));
     paint(a,"a-","Red");
     paint(b,"b-","Blue");
     for(const [i,component] of ship.components.entries()){
      const redMesh=find(a,"a-",component.id), blueMesh=find(b,"b-",component.id);
      assert.equal(blueMesh.material,blue[i]);
      assert.equal(redMesh.material,paints.get("Red").get(component.id));
      assert.notEqual(redMesh.material,blueMesh.material);
      assert.ok(redMesh.material?.albedoTexture);
     }
     paint(a,"a-","Blue");
     for(const [i,component] of ship.components.entries()){
      assert.equal(find(a,"a-",component.id).material,blue[i]);
      assert.equal(find(b,"b-",component.id).material,blue[i]);
     }
     const saved=first.position.clone(), other=second.position.clone(), siblingPosition=sibling.getAbsolutePosition().clone();
     first.position.x+=1;
     first.rotate(Vector3.Up(),0.5);
     first.setEnabled(false);
     assert.ok(!first.isEnabled()&&second.isEnabled()&&sibling.isEnabled());
     assert.ok(second.position.equals(other));
     assert.ok(Vector3.Distance(sibling.getAbsolutePosition(),siblingPosition)<1e-6);
     first.position.copyFrom(saved);
     first.rotationQuaternion?.set(0,0,0,1);
     first.rotation.setAll(0);
     first.setEnabled(true);
     assert.ok(first.isEnabled()&&first.position.equals(saved));
    } finally {a.dispose();b.dispose();}
   } finally {stock.dispose();}
   console.log(name,"component meshes and faction variants loaded");
  } finally {asset.dispose();}
 }
} finally {scene.dispose();engine.dispose();}

 // Exercise the production particle system against actual imported component frames.
 const ts=await import("typescript");
 const source=fs.readFileSync(new URL("../www/propulsion-particles.ts",import.meta.url),"utf8");
 const js=resolveBabylonImports(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
 const {PropulsionParticles}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
 const {FreeCamera}=await import("@babylonjs/core");
 const diagnosticEngine=new NullEngine(),diagnosticScene=new Scene(diagnosticEngine);
 new FreeCamera("diagnostic-camera",new Vector3(0,5,-10),diagnosticScene);
 try{
  for(const [name,ship] of Object.entries(manifest.ships)){
   const asset=await LoadAssetContainerAsync(componentGlb(fs.readFileSync(new URL("../www/assets/ships/"+ship.asset,import.meta.url)),ship),diagnosticScene,{pluginExtension:".glb"});
   const root=new TransformNode("diagnostic-"+name,diagnosticScene);
   const visual=new TransformNode("visual",diagnosticScene);visual.parent=root;visual.rotation.y=name==="capital"?0:Math.PI;
   const instance=asset.instantiateModelsToScene(n=>"diagnostic-"+n,false,{doNotInstantiate:true});
   for(const node of instance.rootNodes)node.parent=visual;
   for(const socket of ship.exhausts){
    const parent=root.getChildMeshes(false).find(m=>m.name==="diagnostic-"+socket.component);
    assert.ok(parent,"exhaust parent "+socket.component);
    const component=ship.components.find(c=>c.id===socket.component);
    const anchor=new TransformNode("exhaust",diagnosticScene);anchor.parent=parent;
    anchor.position.copyFrom(Vector3.FromArray(socket.position).subtract(Vector3.FromArray(component.pivot)));
    anchor.metadata={engineExhaust:true};
   }
   const particles=new PropulsionParticles(diagnosticScene);
   try{
    const ships=[{root,friendly:true,moving:false}];
    particles.update(ships,1/60,true);
    const sockets=root.getChildTransformNodes(false).filter(n=>n.metadata?.engineExhaust&&n.isEnabled());
    assert.equal(sockets.length,ship.exhausts.length,"discover enabled sockets");
    // NullEngine creates raw texture metadata but does not upload pixels or
    // mark the internal texture ready. Simulate that GPU completion only here.
    for(const p of diagnosticScene.particleSystems){
     const texture=p.particleTexture.getInternalTexture();
     assert.ok(texture,"raw texture allocated");
     console.log("NullEngine raw texture readiness",name,texture.isReady);
     texture.isReady=true;
    }
    for(let i=0;i<100&&!diagnosticScene.particleSystems.every(p=>p.isReady());i++){
     diagnosticScene.render();
     await new Promise(resolve=>setTimeout(resolve,20));
    }
    ships[0].moving=true;
    let peak=0;
    for(let i=0;i<60;i++){
     root.position.z+=.1;
     particles.update(ships,1/60,true);
     diagnosticScene.render();
     peak=Math.max(peak,...diagnosticScene.particleSystems.map(p=>p.getActiveCount()));
    }
    console.log("Propulsion diagnostics",JSON.stringify({name,sockets:sockets.map(n=>n.getAbsolutePosition().subtract(root.position).asArray()),peak,systems:diagnosticScene.particleSystems.map(p=>({rate:p.emitRate,started:p.isStarted(),ready:p.isReady(),direction:p.direction1.asArray(),size:[p.minSize,p.maxSize]}))}));
    assert.equal(diagnosticScene.particleSystems.length,ship.exhausts.length,"one emitter per socket");
    assert.ok(diagnosticScene.particleSystems.every(p=>p.emitRate>0),"movement enables emission");
    assert.ok(peak>0,"moving ship produces live particles");
    ships[0].moving=false;
    particles.update(ships,1/60,true);
    assert.ok(diagnosticScene.particleSystems.every(p=>p.emitRate===0),"stationary ship stops emission");
   }finally{particles.dispose();root.dispose();asset.dispose();}
   assert.equal(diagnosticScene.particleSystems.length,0,"emitters disposed");
  }
 }finally{diagnosticScene.dispose();diagnosticEngine.dispose();}
