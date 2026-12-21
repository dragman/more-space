"""Read-only GLB topology report using Blender's importer.

blender -b --factory-startup --python-exit-code 1 --python art/inspect-hull.py -- www/assets/ships/scout.glb
"""
import json
import sys
from pathlib import Path

import bpy

source = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(source))
reports = []
for obj in bpy.context.scene.objects:
    if obj.type != "MESH":
        continue
    mesh = obj.data
    parent = list(range(len(mesh.vertices)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for edge in mesh.edges:
        a, b = edge.vertices
        parent[root(a)] = root(b)
    groups = {}
    for vertex in mesh.vertices:
        groups.setdefault(root(vertex.index), []).append(obj.matrix_world @ vertex.co)
    islands = []
    for points in groups.values():
        islands.append({
            "vertices": len(points),
            "min": [min(p[i] for p in points) for i in range(3)],
            "max": [max(p[i] for p in points) for i in range(3)],
        })
    islands.sort(key=lambda island: -island["vertices"])
    reports.append({
        "name": obj.name,
        "vertices": len(mesh.vertices),
        "faces": len(mesh.polygons),
        "uv_layers": [uv.name for uv in mesh.uv_layers],
        "materials": [m.name for m in mesh.materials if m],
        "island_count": len(islands),
        "largest_islands": islands[:20],
    })
if not reports:
    raise RuntimeError("No meshes imported")
print(json.dumps({"source": source.name, "meshes": reports}, indent=2))
