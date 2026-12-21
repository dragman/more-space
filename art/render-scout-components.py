"""Render original and component GLBs with identical orthographic cameras."""
import sys
from pathlib import Path
import bpy
from mathutils import Vector

source, output = map(Path, sys.argv[sys.argv.index("--") + 1:][:2])
output = output.resolve()
source = source.resolve()
for state in ("crossfit",) if source.stem == "dreadnought" and "--crossfit" in sys.argv else ("original", "assembled", "stripped", "exploded"):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(source if state == "original" else output / f"{source.stem}-components.glb"))
    if state in ("stripped", "exploded"):
        for name, sign in [(o.name, 1 if o.name.endswith("positive_x") else -1) for o in bpy.data.objects if o.type == "MESH" and o.name.endswith(("positive_x", "negative_x"))]:
            part = bpy.data.objects[name]
            if state == "stripped":
                part.hide_render = True
            else:
                from mathutils import Matrix
                part.matrix_world = Matrix.Translation((sign * 0.45, 0, 0)) @ part.matrix_world
    if state == "crossfit":
        mounts = {o.name.split('_')[-2]: o.matrix_world.translation.copy() for o in bpy.context.scene.objects if o.type == 'MESH' and o.name.startswith('pod_')}
        if set(mounts) != {'positive', 'negative'}:
            raise RuntimeError(f'Missing dreadnought mounts: {mounts}')
        for o in list(bpy.context.scene.objects):
            if o.type == 'MESH' and o.name.startswith('pod_'):
                bpy.data.objects.remove(o, do_unlink=True)
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(output / 'scout-components.glb'))
        parts = set(bpy.data.objects) - before
        weapons = [o for o in parts if o.type == 'MESH' and o.name.startswith('weapon_')]
        if len(weapons) != 2:
            raise RuntimeError('Expected two scout weapon assemblies')
        from mathutils import Matrix
        for part in weapons:
            side = part.name.split('_')[-2]
            world = part.matrix_world.copy()
            part.parent = None
            world.translation = mounts[side]
            part.matrix_world = world
        for o in parts:
            if o not in weapons:
                bpy.data.objects.remove(o, do_unlink=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.3, 0.3, 0.3, 1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0.6
    for pos, power, size in (((2,-2,4), 350, 3), ((-3,1,2), 250, 3), ((0,3,3), 300, 2)):
        bpy.ops.object.light_add(type="AREA", location=pos)
        light = bpy.context.object
        light.data.energy = power
        light.data.shape = "DISK"
        light.data.size = size
        light.rotation_euler = (-light.location).to_track_quat("-Z", "Y").to_euler()
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 2.4 if source.stem == 'scout' else 5.5
    scene.camera = camera
    scene.render.resolution_x = 800
    scene.render.resolution_y = 800
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    for view, pos in (("top", (0,0,4)), ("oblique", (2,-3,3)), ("underside", (0,0,-4))):
        camera.location = Vector(pos)
        camera.rotation_euler = (-camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(output / (f"{state}-{view}.png" if source.stem == "scout" else f"{source.stem}-{state}-{view}.png"))
        bpy.ops.render.render(write_still=True)
