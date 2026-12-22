import fs from "node:fs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";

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
  const referenced = new Set(triangles.flatMap(t => indices.slice(t * 3, t * 3 + 3)));
  assert.deepEqual(referenced, new Set(vertices), id + " triangle/vertex membership mismatch");
  for (let axis = 0; axis < 3; axis++) {
   const values = vertices.map(v => positions[v][axis]);
   const low = Math.min(...values), high = Math.max(...values);
   assert.ok(Math.abs(low - component.bounds[0][axis]) < 1e-6);
   assert.ok(Math.abs(high - component.bounds[1][axis]) < 1e-6);
   assert.ok(Math.abs((low + high) / 2 - component.pivot[axis]) < 1e-6);
  }
  if (component.kind === "equipment") {
   equipment.push(component.equipment.slot);
   const {position, normal, forward} = component.equipment.stock_mount;
   assert.ok(position.every((v,i) => v >= component.bounds[0][i] - 1e-6 && v <= component.bounds[1][i] + 1e-6));
   assert.equal(Math.hypot(...normal), 1);
   assert.equal(Math.hypot(...forward), 1);
   assert.ok(Math.abs(normal.reduce((sum, v, i) => sum + v * forward[i], 0)) < 1e-6);
   assert.deepEqual(forward, ship.forward);
  } else assert.equal(component.equipment, undefined);
 }
 assert.ok(vertexOwner.every(Boolean), name + " unassigned vertices");
 assert.ok(triangleOwner.every(Boolean), name + " unassigned triangles");
 assert.deepEqual(equipment.sort(), name === "scout" ? ["weapon","weapon"] : name === "dreadnought" ? ["engine","engine"] : []);
 console.log(name, ids.size, "components;", ship.vertex_count, "vertices and", ship.triangle_count, "triangles accounted for");
}
