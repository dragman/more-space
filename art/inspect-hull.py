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
args = sys.argv[sys.argv.index('--') + 1:]
preview = len(args) == 3 and args[1] == '--preview'
manifest = json.loads(Path(args[1]).read_text()) if len(args) == 3 and not preview else None
output = Path(args[2]).resolve() if manifest else None
assignments = {}
for obj in list(bpy.context.scene.objects):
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
    if manifest:
        if len(groups) != manifest['expected_islands'] or len(mesh.polygons) != manifest['expected_triangles']:
            raise RuntimeError('Source topology changed')
        owners = {}
        for name, assembly in manifest['assemblies'].items():
            if assembly['components'] == 'remainder':
                continue
            for component in assembly['components']:
                if component not in groups or component in owners:
                    raise RuntimeError(f'Invalid component {component}')
                owners[component] = name
        assignments[obj.name] = [owners.get(root(v.index), 'hull') for v in mesh.vertices]
    if preview:
        import colorsys
        mesh.materials.clear()
        ids = sorted(groups)
        for i, component in enumerate(ids):
            mat = bpy.data.materials.new(str(component))
            mat.diffuse_color = (*colorsys.hsv_to_rgb((i * 0.61803398875) % 1, 0.72, 0.85), 1)
            mat.use_nodes = True
            mat.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value = mat.diffuse_color
            mesh.materials.append(mat)
        slots = {component: i for i, component in enumerate(ids)}
        for face in mesh.polygons:
            face.material_index = slots[root(face.vertices[0])]
        # Labels at component bounding-box centres; render separately from the mesh.
        for component, points in groups.items():
            from mathutils import Vector
            center = Vector(tuple((min(p[i] for p in points)+max(p[i] for p in points))/2 for i in range(3)))
            label = bpy.data.curves.new(str(component), 'FONT')
            label.body = str(component)
            label.size = 0.085
            label.align_x = 'CENTER'
            text_obj = bpy.data.objects.new('label_'+str(component), label)
            bpy.context.scene.collection.objects.link(text_obj)
            text_obj.location = center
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

if manifest:
    if len(assignments) != 1:
        raise RuntimeError('Expected exactly one source mesh')
    obj = bpy.data.objects[next(iter(assignments))]
    labels = assignments[obj.name]
    mesh = obj.data
    counts = {}
    for polygon in mesh.polygons:
        names = {labels[i] for i in polygon.vertices}
        if len(names) != 1:
            raise RuntimeError('Face crosses assembly boundary')
        name = names.pop()
        counts[name] = counts.get(name, 0) + 1
    if set(counts) != set(manifest['assemblies']):
        raise RuntimeError('Empty assembly')
    # Separate by vertex selection; retain original mesh attributes and transforms.
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.context.tool_settings.mesh_select_mode = (True, False, False)
    for name in manifest['assemblies']:
        if name == 'hull':
            continue
        # Recompute selection from the original vertex positions via a temporary attribute.
        # Each separation retains this attribute on the remaining mesh.
        if 'assembly_id' not in mesh.attributes:
            attr = mesh.attributes.new('assembly_id', 'INT', 'POINT')
            for i, label in enumerate(labels):
                attr.data[i].value = list(manifest['assemblies']).index(label)
        attr = mesh.attributes['assembly_id']
        target = list(manifest['assemblies']).index(name)
        for face in mesh.polygons:
            face.select = False
        for edge in mesh.edges:
            edge.select = False
        for vertex in mesh.vertices:
            vertex.select = attr.data[vertex.index].value == target
        before = set(bpy.data.objects)
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.separate(type='SELECTED')
        bpy.ops.object.mode_set(mode='OBJECT')
        created = set(bpy.data.objects) - before
        if len(created) != 1:
            raise RuntimeError(f'Failed to separate {name}')
        part = created.pop()
        part.name = name
        part.data.attributes.remove(part.data.attributes['assembly_id'])
        part.select_set(False)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
    obj.name = 'hull'
    mesh.attributes.remove(mesh.attributes['assembly_id'])
    for name, count in counts.items():
        if len(bpy.data.objects[name].data.polygons) != count:
            raise RuntimeError(f'Triangle count mismatch: {name}')
    # Centre each detachable mesh origin on its inboard mounting face.
    from mathutils import Vector, Matrix
    attachments = {}
    for name in counts:
        if name == 'hull':
            continue
        part = bpy.data.objects[name]
        points = [part.matrix_world @ v.co for v in part.data.vertices]
        lo = Vector(tuple(min(p[i] for p in points) for i in range(3)))
        hi = Vector(tuple(max(p[i] for p in points) for i in range(3)))
        anchor = (lo + hi) / 2
        anchor.x = lo.x if anchor.x > 0 else hi.x
        old = part.matrix_world.copy()
        new = old.copy()
        new.translation = anchor
        part.data.transform(new.inverted() @ old)
        part.matrix_world = new
        attachments[name] = list(anchor)
    output.mkdir(parents=True, exist_ok=True)
    (output / f'{source.stem}-attachments.json').write_text(json.dumps(attachments, indent=2))
    bpy.ops.export_scene.gltf(filepath=str(output / f'{source.stem}-components.glb'), export_format='GLB')
    # Inspect the actual GLB JSON rather than assuming Blender preserved variants.
    import struct
    def glb_json(path):
        with path.open('rb') as stream:
            stream.read(12)
            length, kind = struct.unpack('<II', stream.read(8))
            if kind != 0x4E4F534A:
                raise RuntimeError('Missing GLB JSON chunk')
            return json.loads(stream.read(length))
    def variant_report(doc):
        ext = 'KHR_materials_variants'
        variants = doc.get('extensions', {}).get(ext, {}).get('variants', [])
        return {
            'variants': [v['name'] for v in variants],
            'materials': [m.get('name') for m in doc.get('materials', [])],
            'meshes': {m.get('name'): [p.get('extensions', {}).get(ext, {}).get('mappings', []) for p in m['primitives']] for m in doc.get('meshes', [])},
        }
    original = variant_report(glb_json(source))
    exported = variant_report(glb_json(output / f'{source.stem}-components.glb'))
    (output / f'{source.stem}-variants.json').write_text(json.dumps({'source': original, 'exported': exported}, indent=2))
    print('Variant audit:', json.dumps({'source': original, 'exported': exported}))
    (output / f'{source.stem}-components-report.json').write_text(json.dumps(counts, indent=2))

if preview:
    from mathutils import Vector
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    scene.world = bpy.data.worlds.new('Diagnostic studio')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes['Background'].inputs[0].default_value = (0.5, 0.5, 0.5, 1)
    scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.8
    for pos in ((3,-4,5), (-3,4,5), (0,0,-5)):
        bpy.ops.object.light_add(type='AREA', location=pos)
        light = bpy.context.object
        light.data.energy = 500
        light.data.size = 5
        light.rotation_euler = (-light.location).to_track_quat('-Z','Y').to_euler()
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = 4.6
    scene.camera = camera
    scene.render.resolution_x = 1200
    scene.render.resolution_y = 1200
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    folder = Path(args[2]).resolve()
    folder.mkdir(parents=True, exist_ok=True)
    labels = [o for o in scene.objects if o.name.startswith('label_')]
    for view, pos in [('top',(0,0,6)), ('underside',(0,0,-6)), ('oblique',(4,-5,5))]:
        camera.location = Vector(pos)
        camera.rotation_euler = (-camera.location).to_track_quat('-Z','Y').to_euler()
        for label in labels:
            label.rotation_euler = camera.rotation_euler
        # Render uncluttered colour view; label locations are provided in topology report.
        for label in labels:
            label.hide_render = True
        scene.render.filepath = str(folder / f'{source.stem}-components-{view}.png')
        bpy.ops.render.render(write_still=True)
    (folder / f'{source.stem}-component-colours.json').write_text(json.dumps({m.name:list(m.diffuse_color) for m in bpy.data.materials if m.name.isdigit()}, indent=2))
