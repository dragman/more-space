"""Run with Blender 4.3+, using the original CC0 .blend as the input.
blender -b 'LowPoly Spaceships.blend' --python art/export-majadroid-ships.py -- www/assets/ships
"""
import bpy
import sys
from pathlib import Path
import numpy as np

output = Path(sys.argv[sys.argv.index("--")+1]).resolve()
output.mkdir(parents=True, exist_ok=True)

# Retain the original CC0 UV atlas, including its photographic detail, but
# reduce saturation and apply a restrained blue-grey colour grade.
def tinted_atlas(source, name):
    rgba=np.empty(len(source.pixels),dtype=np.float32)
    source.pixels.foreach_get(rgba)
    rgba=rgba.reshape((-1,4))
    rgb=rgba[:,:3]
    grey=rgb @ np.array([.2126,.7152,.0722],dtype=np.float32)
    rgb[:]=np.clip((rgb*.48+grey[:,None]*.52)*np.array([.92,.99,1.06]),0,1)
    image=bpy.data.images.new(name,width=source.size[0],height=source.size[1],alpha=True)
    image.pixels.foreach_set(rgba.ravel())
    image.update()
    image.pack()
    return image

def material(name, rgb, metallic=.12, emission=0, atlas=None):
    m=bpy.data.materials.new(name)
    m.diffuse_color=(*rgb,1)
    m.use_nodes=True
    bsdf=m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value=(*rgb,1)
    bsdf.inputs["Metallic"].default_value=metallic
    bsdf.inputs["Roughness"].default_value=.64
    bsdf.inputs["Emission Color"].default_value=(*rgb,1)
    bsdf.inputs["Emission Strength"].default_value=emission
    if atlas:
        tex=m.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image=atlas
        m.node_tree.links.new(tex.outputs["Color"],bsdf.inputs["Base Color"])
    return m

# The source hulls point towards Blender -Y. Blender's glTF Y-up export
# maps that to +Z. Each mesh's local origin is centred on the tactical hex.
ships=[
    ("scout","M1_Ship_1",1.48,.89,.32,{74,77}),
    ("dreadnought","M4_Ship_2",3.78,2.08,.65,{11,30,212}),
]
for name,source_name,length,width,height,accent_faces in ships:
    source=bpy.data.objects[source_name]
    src_material=source.data.materials[0]
    image=next(n.image for n in src_material.node_tree.nodes if n.type=="TEX_IMAGE")
    atlas=tinted_atlas(image,name+"-tinted-atlas")
    palette=[
        material("HullTextured",(1,1,1),atlas=atlas),
        material("FactionAccent",(1,1,1),.05,0,atlas=atlas),
        material("EngineGlow",(.035,.37,.75),.1,1.3),
    ]
    copy=source.copy(); copy.data=source.data.copy();copy.name=name
    bpy.context.scene.collection.objects.link(copy)
    copy.location=(0,0,0);copy.rotation_euler=(0,0,0);copy.scale=(1,1,1)
    copy.data.materials.clear()
    for m in palette: copy.data.materials.append(m)
    rear=max(v.co.y for v in copy.data.vertices)
    for p in copy.data.polygons:
        p.material_index=0
        if p.index in accent_faces: p.material_index=1
        elif p.normal.y>.75 and p.center.y>rear*.65 and p.center.x>2: p.material_index=2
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
    bpy.ops.export_scene.gltf(filepath=str(output/(name+".glb")),export_format="GLB",use_selection=True,export_yup=True,export_apply=True,export_texcoords=True,export_image_format="JPEG",export_jpeg_quality=88,export_normals=True,export_materials="EXPORT",export_cameras=False,export_lights=False)
    print("EXPORTED",name,len(copy.data.vertices),"vertices",len(copy.data.polygons),"faces")
    for ref in refs:bpy.data.objects.remove(ref,do_unlink=True)
    bpy.data.objects.remove(copy,do_unlink=True)
    for m in palette:bpy.data.materials.remove(m)
    bpy.data.images.remove(atlas)
