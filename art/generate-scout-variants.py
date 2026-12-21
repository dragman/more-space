"""Generate deterministic scout variants; keep equipment rigid and transport its anchors."""
import json
import math
import html
import sys
from pathlib import Path
import bpy
from mathutils import Matrix, Vector

folder = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
source = folder / "scout-components.glb"
out = folder / "scout-variants"
out.mkdir(exist_ok=True)
records = []
# Deliberate design-space probes, not random near-neighbours.
presets = [
    ("control",0,0,0,0,0,0),
    ("interceptor",.65,-.35,-.25,.15,0,0),
    ("heavy",-.15,.55,.55,-.15,.2,0),
    ("needle",.85,-.5,-.2,.25,-.1,0),
    ("wide-wing",-.25,.65,-.35,0,.35,0),
    ("forward-flare",.1,.15,.1,-.55,0,0),
    ("rear-flare",.1,.15,.1,.55,0,0),
    ("waisted",.35,.25,.1,0,-.55,0),
    ("central-bulge",-.1,.05,.2,0,.65,0),
    ("compact",-.45,.05,.25,0,0,0),
    ("tall",.05,-.2,.85,0,0,0),
    ("unarmed",.25,-.15,0,0,.15,1),
    ("broad-unarmed",-.2,.45,.15,0,.2,1),
    ("twin-hull",0,0,0,0,0,1),
    ("staggered-twin-hull",0,0,0,0,0,1),
    ("triple-hull",0,0,0,0,0,1),
]
for seed, preset in enumerate(presets):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(source))
    # The legacy scout GLB faces +Y in Blender. Normalise the entire
    # assembly to canonical -Y before mutating or exporting it.
    rotation = Matrix.Rotation(math.pi, 4, "Z")
    for obj in list(bpy.context.scene.objects):
        if obj.parent is None:
            obj.matrix_world = rotation @ obj.matrix_world
    bpy.context.view_layer.update()
    # Legacy reference markers describe the intended axis, not the actual nose.
    nose = bpy.data.objects.get("NoseReference")
    aft = bpy.data.objects.get("AftReference")
    if nose is not None and aft is not None:
        nose.name = "TemporaryNoseReference"
        aft.name = "NoseReference"
        nose.name = "AftReference"
    hull = bpy.data.objects["hull"]
    world = hull.matrix_world.copy()
    points = [world @ v.co for v in hull.data.vertices]
    lo = min(p.y for p in points)
    hi = max(p.y for p in points)
    label, length, width, depth, taper, bulge, unarmed = preset
    genome = dict(length=length,width=width,depth=depth,taper=taper,bulge=bulge,unarmed=unarmed)
    def deform(p):
        t = 2 * (p.y-lo)/(hi-lo)-1
        return Vector((p.x*(1+genome["width"]+genome["taper"]*t+
                            genome["bulge"]*(1-t*t)),
                       (p.y-(lo+hi)/2)*(1+genome["length"])+(lo+hi)/2,
                       p.z*(1+genome["depth"])))
    inv = world.inverted()
    for v,p in zip(hull.data.vertices,points):
        v.co = inv @ deform(p)
    hull.data.update()
    # Transport original attachment anchors; rigid equipment is not stretched.
    for obj in list(bpy.context.scene.objects):
        if obj.type == "MESH" and obj != hull:
            if unarmed and obj.name.startswith("weapon_"):
                bpy.data.objects.remove(obj, do_unlink=True)
                continue
            matrix = obj.matrix_world.copy()
            matrix.translation = deform(matrix.translation)
            obj.matrix_world = matrix
        elif obj.name in ("NoseReference","AftReference"):
            matrix = obj.matrix_world.copy()
            matrix.translation = deform(matrix.translation)
            obj.matrix_world = matrix
    # First architectural probes: recombine complete authored structural
    # hulls, excluding detachable weapons. Preserve UVs and materials.
    if label in ("twin-hull", "staggered-twin-hull", "triple-hull"):
        bpy.context.view_layer.update()
        span = max(p.x for p in points) - min(p.x for p in points)
        original = hull.matrix_world.copy()
        offsets = [(-.38,0),(.38,0)]
        if label == "staggered-twin-hull":
            offsets = [(-.38,-.18),(.38,.18)]
        elif label == "triple-hull":
            offsets = [(-.68,.25),(0,-.25),(.68,.25)]
        for i,(x,y) in enumerate(offsets):
            part = hull if i == 0 else hull.copy()
            if i:
                part.data = hull.data.copy()
                bpy.context.collection.objects.link(part)
            part.matrix_world = original.copy()
            part.matrix_world.translation += Vector((x*span,y*(hi-lo),0))
        # These are silhouette probes, not validated connected structures.
        genome["structure"] = label
    for face in hull.data.polygons:
        if not math.isfinite(face.area) or face.area <= 0:
            raise RuntimeError(f"Degenerate face in seed {seed}")
    name = f"scout-{seed:02d}"
    bpy.ops.export_scene.gltf(filepath=str(out / (name+".glb")), export_format="GLB")
    records.append({"asset":name,"seed":seed,"label":label,"genome":genome})
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.3,.3,.3,1)
    for pos in ((2,-2,4),(-3,1,2),(0,3,3)):
        bpy.ops.object.light_add(type="AREA",location=pos)
        light=bpy.context.object
        light.data.energy=300
        light.data.size=3
        light.rotation_euler=(-light.location).to_track_quat("-Z","Y").to_euler()
    bpy.ops.object.camera_add()
    camera=bpy.context.object
    camera.data.type="ORTHO"
    camera.data.ortho_scale=4.0
    scene.camera=camera
    scene.render.resolution_x=512
    scene.render.resolution_y=512
    scene.render.resolution_percentage=100
    scene.render.image_settings.file_format="PNG"
    for view,pos in (("top",(0,0,4)),("oblique",(2,-3,3))):
        camera.location=Vector(pos)
        camera.rotation_euler = (0, 0, math.pi) if view == "top" else (-camera.location).to_track_quat("-Z","Y").to_euler()
        scene.render.filepath=str(out / f"{name}-{view}.png")
        bpy.ops.render.render(write_still=True)
(out / "genomes.json").write_text(json.dumps(records,indent=2))

# A self-contained review page, with embedded compressed previews.
import base64
cards = []
for record in records:
    images = []
    for view in ("top","oblique"):
        image = bpy.data.images.load(str(out / f"{record['asset']}-{view}.png"), check_existing=False)
        image.scale(384,384)
        image.file_format = "JPEG"
        jpg = out / f"{record['asset']}-{view}.jpg"
        image.filepath_raw = str(jpg)
        image.save()
        bpy.data.images.remove(image)
        encoded = base64.b64encode(jpg.read_bytes()).decode("ascii")
        images.append(f'<img alt="{view}" src="data:image/jpeg;base64,{encoded}">')
        jpg.unlink()
    cards.append('<article><h2>'+html.escape(record["label"])+'</h2><div class="views">'+''.join(images)+'</div><small>'+html.escape(json.dumps(record["genome"]))+'</small></article>')
(folder / "scout-review.html").write_text("""<!doctype html><html><meta charset="utf-8"><title>Scout design probes</title><style>body{background:#17191d;color:#eee;font:16px system-ui;margin:24px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}article{background:#252830;padding:12px;border-radius:8px}h2{font-size:18px;margin:0 0 8px}.views{display:flex}img{width:50%;object-fit:contain}small{overflow-wrap:anywhere}</style><h1>Scout design probes</h1><p>Canonical forward: Blender −Y / glTF +Z. Top views face upwards.</p><main>"""+''.join(cards)+"</main></html>")
