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
    raw_count = len({root(v.index) for v in mesh.vertices})
    # Join coincident positions logically, without welding the actual mesh.
    # Search adjacent buckets so points on a bucket boundary still match.
    from itertools import product
    from math import floor
    epsilon = 1e-6
    buckets = {}
    for vertex in mesh.vertices:
        p = obj.matrix_world @ vertex.co
        key = tuple(floor(c / epsilon) for c in p)
        for offset in product((-1, 0, 1), repeat=3):
            nearby = tuple(k + d for k, d in zip(key, offset))
            for index, q in buckets.get(nearby, []):
                if (p - q).length <= epsilon:
                    parent[root(vertex.index)] = root(index)
        buckets.setdefault(key, []).append((vertex.index, p))
    groups = {}
    for vertex in mesh.vertices:
        groups.setdefault(root(vertex.index), []).append(obj.matrix_world @ vertex.co)
    islands = []
    for component, points in groups.items():
        islands.append({
            "component": component,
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
        "raw_island_count": raw_count,
        "island_count": len(islands),
        "islands": islands,
    })
if not reports:
    raise RuntimeError("No meshes imported")
print(json.dumps({"source": source.name, "meshes": reports}, indent=2))
