"""Run with Blender 4.3+, using the original CC0 .blend as the input.
blender -b 'LowPoly Spaceships.blend' --python scripts/export-majadroid-ships.py -- www/assets/ships
"""
import bpy
import sys
from pathlib import Path
from mathutils import Vector

output = Path(sys.argv[sys.argv.index("--")+1]).resolve()
output.mkdir(parents=True, exist_ok=True)

# Neutral industrial materials. Keep the original UV palette's light/dark
# panel separation, but replace the image-based colours with our own palette.
def material(name, rgb, metallic=.15, emission=0):
    m=bpy.data.materials.new(name)
    m.diffuse_color=(*rgb,1)
    m.use_nodes=True
    bsdf=m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value=(*rgb,1)
    bsdf.inputs["Metallic"].default_value=metallic
    bsdf.inputs["Roughness"].default_value=.62
    bsdf.inputs["Emission Color"].default_value=(*rgb,1)
    bsdf.inputs["Emission Strength"].default_value=emission
    return m

palette=[
    material("Hull_dark",(.055,.083,.113)),
    material("Hull_mid",(.19,.24,.29)),
    material("Hull_steel",(.39,.45,.49)),
    material("Hull_light",(.62,.67,.69)),
    material("Canopy",(.022,.065,.10),.1),
    material("FactionAccent",(.035,.52,.27),.05,.45),
    material("EngineGlow",(.035,.37,.75),.1,1.3),
]

# The source hulls point towards Blender -Y. Blender's glTF Y-up export
# maps that to +Z. Each mesh's local origin is centred on the tactical hex.
ships=[
    ("scout","M1_Ship_1",1.48,.89,.32,{74,77},{3,23}),
    ("dreadnought","M4_Ship_2",3.78,2.08,.65,{11,30,212},{175,187}),
]
for name,source_name,length,width,height,accent_faces,glass_faces in ships:
    source=bpy.data.objects[source_name]
    src_material=source.data.materials[0]
    image=next(n.image for n in src_material.node_tree.nodes if n.type=="TEX_IMAGE")
    pixels=list(image.pixels)
    iw,ih=image.size
    copy=source.copy(); copy.data=source.data.copy();copy.name=name
    bpy.context.scene.collection.objects.link(copy)
    copy.location=(0,0,0);copy.rotation_euler=(0,0,0);copy.scale=(1,1,1)
    uv=copy.data.uv_layers.active.data
    copy.data.materials.clear()
    for m in palette: copy.data.materials.append(m)
    rear=max(v.co.y for v in copy.data.vertices)
    for p in copy.data.polygons:
        # Sample the palette/photo texture at source polygon UV centres, only
        # using luminance. No source photographs are shipped in the GLBs.
        coord=sum((uv[i].uv for i in p.loop_indices),Vector((0,0)))/len(p.loop_indices)
        x=min(iw-1,max(0,int(coord.x*iw)));y=min(ih-1,max(0,int(coord.y*ih)))
        rgb=pixels[(y*iw+x)*4:(y*iw+x)*4+3]
        lum=.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]
        p.material_index=0 if lum<.10 else 1 if lum<.32 else 2 if lum<.67 else 3
        if p.index in accent_faces: p.material_index=5
        elif p.index in glass_faces: p.material_index=4
        elif p.normal.y>.75 and p.center.y>rear*.65 and p.center.x>2: p.material_index=6
    bpy.ops.object.select_all(action="DESELECT")
    copy.select_set(True);bpy.context.view_layer.objects.active=copy
    for mod in list(copy.modifiers): bpy.ops.object.modifier_apply(modifier=mod.name)
    bounds=[(min(v.co[i] for v in copy.data.vertices),max(v.co[i] for v in copy.data.vertices)) for i in range(3)]
    for v in copy.data.vertices:
        for i,target in enumerate((width,length,height)):
            lo,hi=bounds[i]
            v.co[i]=(v.co[i]-(lo+hi)/2)*target/(hi-lo)
    copy.data.update()
    # Reference transforms in the actual geometry coordinate system, for
    # validating the runtime forward axis and future attachment placement.
    refs=[]
    for ref_name,y in (("NoseReference",-length/2),("AftReference",length/2)):
        ref=bpy.data.objects.new(ref_name,None);bpy.context.scene.collection.objects.link(ref)
        ref.parent=copy;ref.location=(0,y,0);ref.select_set(True);refs.append(ref)
    # Export each ship only, preserving named per-surface material primitives.
    bpy.ops.export_scene.gltf(filepath=str(output/(name+".glb")),export_format="GLB",use_selection=True,export_yup=True,export_apply=True,export_texcoords=False,export_normals=True,export_materials="EXPORT",export_cameras=False,export_lights=False)
    print("EXPORTED",name,len(copy.data.vertices),"vertices",len(copy.data.polygons),"faces")
    for ref in refs:bpy.data.objects.remove(ref,do_unlink=True)
    bpy.data.objects.remove(copy,do_unlink=True)
