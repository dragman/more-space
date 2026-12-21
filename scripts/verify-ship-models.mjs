import fs from "node:fs";
import assert from "node:assert/strict";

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
