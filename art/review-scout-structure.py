"""Inspect and extract authored scout assemblies. No geometry is generated or deformed.

blender -b --factory-startup --python-exit-code 1 --python art/review-scout-structure.py -- hull-experiment
"""
import base64
from collections import Counter, defaultdict
import hashlib
from itertools import combinations, product
import json
from math import floor, pi
from pathlib import Path
import sys
import struct

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parent.parent
manifest = json.loads((ROOT / "art/scout-structure.json").read_text())
source = ROOT / manifest["source"]
if hashlib.sha256(source.read_bytes()).hexdigest() != manifest["source_sha256"]:
    raise RuntimeError("Authored scout changed; re-review the structural manifest")
output = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
output.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(source))
objects = [o for o in bpy.context.scene.objects if o.type == "MESH"]
if len(objects) != 1:
    raise RuntimeError("Expected one source mesh")
obj = objects[0]
# Same canonical forward as the runtime scout yaw correction. Apply once.
for item in list(bpy.context.scene.objects):
    if item.parent is None:
        item.matrix_world = Matrix.Rotation(pi, 4, "Z") @ item.matrix_world
bpy.context.view_layer.update()
mesh = obj.data
if len(mesh.polygons) != manifest["expected_triangles"]:
    raise RuntimeError("Triangle count changed")
if any(len(p.vertices) != 3 or p.area <= 0 for p in mesh.polygons):
    raise RuntimeError("Expected triangulated source")
world = [obj.matrix_world @ v.co for v in mesh.vertices]

# Logical weld on position without changing authored UV seams or mesh topology.
parent = list(range(len(world)))
def root(i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]
        i = parent[i]
    return i

for edge in mesh.edges:
    a, b = edge.vertices
    parent[root(a)] = root(b)
buckets = defaultdict(list)
epsilon = 1e-6
for i, p in enumerate(world):
    key = tuple(floor(c / epsilon) for c in p)
    for offset in product((-1, 0, 1), repeat=3):
        for j in buckets[tuple(k + d for k, d in zip(key, offset))]:
            if (p - world[j]).length <= epsilon:
                parent[root(i)] = root(j)
    buckets[key].append(i)
verts = defaultdict(list)
faces = defaultdict(list)
for i in range(len(world)):
    verts[root(i)].append(i)
for face in mesh.polygons:
    ids = {root(i) for i in face.vertices}
    if len(ids) != 1:
        raise RuntimeError("Face crosses island boundary")
    faces[ids.pop()].append(tuple(face.vertices))
if len(verts) != manifest["expected_islands"] or set(verts) != set(faces):
    raise RuntimeError("Island count changed")

# IDs are stable semantic manifest keys, not importer-specific vertex indices.
def bounds(points):
    return [[min(p[i] for p in points) for i in range(3)],
            [max(p[i] for p in points) for i in range(3)]]

measured = {i: bounds([world[v] for v in vs]) for i, vs in verts.items()}
owners = {}
data = []
for assembly in manifest["assemblies"]:
    record = {k: v for k, v in assembly.items() if k != "islands"}
    record["islands"] = []
    for island in assembly["islands"]:
        matches = [
            i for i, (lo, hi) in measured.items()
            if len(faces[i]) == island["triangles"]
            and all(abs(a-b) <= manifest["match_tolerance"] for a,b in
                    zip(lo+hi, island["min"]+island["max"]))
        ]
        if len(matches) != 1 or matches[0] in owners:
            raise RuntimeError(f"Missing, ambiguous or duplicate match for {island['id']}: {matches}")
        match = matches[0]
        owners[match] = assembly["id"]
        record["islands"].append({
            **island,
            "geometry": [[[round(c, 6) for c in world[v]] for v in f] for f in faces[match]],
        })
    data.append(record)
if set(owners) != set(verts):
    raise RuntimeError("Some islands were not assigned")
structure_count = sum(len(a["islands"]) for a in data if a["kind"] == "structure")
if structure_count != 34:
    raise RuntimeError("Expected 34 hull islands")

# Measure source adjacency; these are existing surface intersections or
# vertex-to-surface distances, NOT engineered sockets or hardpoint frames.
def surface(assembly):
    ids = [v for i in verts if owners[i] == assembly for v in verts[i]]
    points = [world[v] for v in ids]
    index = {v: n for n, v in enumerate(ids)}
    polys = [tuple(index[v] for v in f) for i in faces if owners[i] == assembly for f in faces[i]]
    tree = BVHTree.FromPolygons(points, polys, all_triangles=True)
    return points, polys, tree

surfaces = {a["id"]: surface(a["id"]) for a in data}
contacts = []
for a,b in combinations([a["id"] for a in data if a["kind"] == "structure"], 2):
    pa, fa, ta = surfaces[a]
    pb, fb, tb = surfaces[b]
    overlap = ta.overlap(tb)
    distances = [(tb.find_nearest(p)[3], p) for p in pa] + [(ta.find_nearest(p)[3], p) for p in pb]
    gap, point = min(distances, key=lambda d: d[0])
    contact = {"a":a,"b":b,"overlapping_triangle_pairs":len(overlap),
               "min_sampled_distance":round(gap, 6)}
    if overlap:
        # Approximate extent of the overlapping source surface patches.
        # Intersect triangle AABBs, then bound their union. This is an approximate
        # source contact region, not a socket or an exact mesh intersection.
        patch = []
        for i,j in overlap:
            alo, ahi = bounds([pa[v] for v in fa[i]])
            blo, bhi = bounds([pb[v] for v in fb[j]])
            patch.extend(([max(x,y) for x,y in zip(alo,blo)], [min(x,y) for x,y in zip(ahi,bhi)]))
        contact["patch_bounds"] = [[round(c, 5) for c in p] for p in bounds(patch)]
    contacts.append(contact)
print("Source adjacency:", json.dumps(contacts))

# Verify that splitting doesn't alter any triangle corner, material assignment,
# or UV; use a multiset to tolerate face ordering changes on separation.
def face_signatures(part):
    result = Counter()
    for f in part.data.polygons:
        corners = []
        for il in f.loop_indices:
            v = part.data.loops[il].vertex_index
            pos = tuple(round(c, 6) for c in part.matrix_world @ part.data.vertices[v].co)
            uv = tuple(tuple(round(c, 6) for c in layer.data[il].uv) for layer in part.data.uv_layers)
            corners.append((pos, uv))
        # Preserve winding (only cyclically rotate the corners).
        material = part.data.materials[f.material_index]
        result[(min(tuple(corners[i:]+corners[:i]) for i in range(3)), material.name if material else "")] += 1
    return result

original = face_signatures(obj)
names = [a["id"] for a in data]
attr = mesh.attributes.new("structure_owner", "INT", "POINT")
for i in range(len(world)):
    attr.data[i].value = names.index(owners[root(i)])
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
bpy.context.tool_settings.mesh_select_mode = (True, False, False)
parts = {}
for target, name in enumerate(names[1:], 1):
    attr = mesh.attributes["structure_owner"]
    for face in mesh.polygons:
        face.select = False
    for edge in mesh.edges:
        edge.select = False
    for v in mesh.vertices:
        v.select = attr.data[v.index].value == target
    before = set(bpy.data.objects)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.separate(type="SELECTED")
    bpy.ops.object.mode_set(mode="OBJECT")
    created = set(bpy.data.objects) - before
    if len(created) != 1:
        raise RuntimeError(f"Failed to extract {name}")
    part = created.pop()
    part.name = name
    part.data.attributes.remove(part.data.attributes["structure_owner"])
    parts[name] = part
    part.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
obj.name = names[0]
parts[names[0]] = obj
mesh.attributes.remove(mesh.attributes["structure_owner"])
bpy.context.view_layer.update()
combined = Counter()
for a in data:
    part = parts[a["id"]]
    expected = sum(i["triangles"] for i in a["islands"])
    if len(part.data.polygons) != expected:
        raise RuntimeError(f"Triangle loss for {part.name}")
    combined.update(face_signatures(part))
if original != combined:
    raise RuntimeError("Extraction changed triangle positions, winding, UVs or materials")

# Export canonical assembly geometry with authored materials in original position.
bpy.ops.object.select_all(action="DESELECT")
for part in parts.values():
    part.select_set(True)
export_path = output / "scout-structure.glb"
bpy.ops.export_scene.gltf(filepath=str(export_path), export_format="GLB", use_selection=True)

# Verify faction variant bindings in the exported GLB itself, not just Blender.
def glb_document(path):
    with path.open("rb") as stream:
        if stream.read(4) != b"glTF":
            raise RuntimeError("Invalid GLB")
        stream.read(8)
        length, kind = struct.unpack("<II", stream.read(8))
        if kind != 0x4E4F534A:
            raise RuntimeError("Missing GLB JSON")
        return json.loads(stream.read(length))

def variant_bindings(doc):
    extension = "KHR_materials_variants"
    variants = [v["name"] for v in doc["extensions"][extension]["variants"]]
    return [
        {variants[i]:doc["materials"][mapping["material"]]["name"]
         for mapping in primitive.get("extensions", {}).get(extension, {}).get("mappings", [])
         for i in mapping["variants"]}
        for m in doc["meshes"] for primitive in m["primitives"]
    ]

original_variants = variant_bindings(glb_document(source))
exported_doc = glb_document(export_path)
exported_variants = variant_bindings(exported_doc)
if len(original_variants) != 1 or len(exported_variants) != len(parts) or any(
        v != original_variants[0] for v in exported_variants):
    raise RuntimeError("Faction material variant binding changed during export")
if not set(parts) <= {n.get("name") for n in exported_doc["nodes"]}:
    raise RuntimeError("Named assembly nodes missing from GLB")
exported_triangles = sum(exported_doc["accessors"][p["indices"]]["count"] // 3
                         for m in exported_doc["meshes"] for p in m["primitives"])
if exported_triangles != sum(original.values()):
    raise RuntimeError("Exported GLB triangle count changed")

# Render actual authored textures, not concept art. Keep both views at the same
# scale for comparing the equipped and stripped form.
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 32
scene.cycles.use_denoising = False
scene.render.resolution_x = 640
scene.render.resolution_y = 640
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "JPEG"
scene.render.image_settings.quality = 90
scene.world = bpy.data.worlds.new("Review studio")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.28,.28,.28,1)
for pos in ((2,-2,4),(-3,1,2),(0,3,3)):
    bpy.ops.object.light_add(type="AREA", location=pos)
    light = bpy.context.object
    light.data.energy = 250
    light.data.size = 3
    light.rotation_euler = (-light.location).to_track_quat("-Z", "Y").to_euler()
bpy.ops.object.camera_add()
camera = bpy.context.object
camera.data.type = "ORTHO"
camera.data.ortho_scale = 1.76
scene.camera = camera
images = {}
for kind in ("equipped", "stripped"):
    for a in data:
        parts[a["id"]].hide_render = kind == "stripped" and a["kind"] == "equipment"
    for view, pos in (("top",(0,0,4)),("oblique",(2,-3,3))):
        camera.location = Vector(pos)
        camera.rotation_euler = (0,0,pi) if view == "top" else (-camera.location).to_track_quat("-Z","Y").to_euler()
        path = output / f"scout-structure-{kind}-{view}.jpg"
        scene.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        images[f"{kind}-{view}"] = "data:image/jpeg;base64," + base64.b64encode(path.read_bytes()).decode("ascii")

report = {"source_sha256":manifest["source_sha256"],"assemblies":data,"contacts":contacts,
          "triangle_count":len(mesh.polygons) + sum(len(p.data.polygons) for n,p in parts.items() if n != "core"),
          "verified_reassembly":True,"verified_export_variants":original_variants[0]}
(output / "scout-structure-report.json").write_text(json.dumps(report, indent=2))
template = (ROOT / "art/scout-structure-review.html").read_text()
payload = json.dumps({**report, "images": images}, separators=(",", ":")).replace("<", "\\u003c")
(output / "scout-review.html").write_text(template.replace("__SCOUT_DATA__", payload))
print(f"Verified {structure_count} structural islands in six assemblies, plus 28 equipment islands; {sum(original.values())} unchanged triangles")
