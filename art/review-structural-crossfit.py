"""First cross-hull structural join: native scout forebooms on dreadnought chassis.

Two measured octagonal profile families are connected by purpose-built tapered
adapters. No complete hull is duplicated and no source module is rescaled.
"""
import base64
from collections import Counter, defaultdict
import json
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/"art"))
from structural_cut import (Corner,Triangle,bounds,clip,crossing,verify_interpolation,
                            ordered_loops,oriented_profile,simplify_profile,profile_error)

output=Path(sys.argv[sys.argv.index("--")+1]).resolve()
scout_report=json.loads((output/"scout-structure-report.json").read_text())
dread_report=json.loads((output/"dreadnought-structure-report.json").read_text())
SCOUT_CUT=-.045
ADAPTER_LENGTH=.40
OUTBOARD_OFFSET=.13
bpy.ops.wm.read_factory_settings(use_empty=True)

def glb_document(path):
    with path.open("rb") as f:
        if f.read(4)!=b"glTF":
            raise RuntimeError("Invalid GLB")
        f.read(8);length,kind=struct.unpack("<II",f.read(8))
        if kind!=0x4e4f534a:
            raise RuntimeError("No GLB JSON")
        return json.loads(f.read(length))

def variant_bindings(doc,p):
    variants=doc["extensions"]["KHR_materials_variants"]["variants"]
    return {variants[v]["name"]:doc["materials"][m["material"]]["name"]
            for m in p.get("extensions",{}).get("KHR_materials_variants",{}).get("mappings",[])
            for v in m["variants"]}

def import_parts(ship):
    # Blender may discard variant bindings on meshes with both a mapped
    # authored primitive and an unmapped cap on re-import. Recover exactly
    # those bindings from the source GLB JSON, not from material name guesses.
    path=output/f"{ship}-structure.glb"
    doc=glb_document(path)
    previous=set(bpy.data.objects)
    old_materials=set(bpy.data.materials)
    bpy.ops.import_scene.gltf(filepath=str(path))
    materials=set(bpy.data.materials)-old_materials
    nodes={n["name"]:n for n in doc["nodes"] if "mesh" in n}
    parts={}
    for obj in set(bpy.data.objects)-previous:
        if obj.type!="MESH":
            continue
        name=obj.name
        n=nodes[name]
        prims=doc["meshes"][n["mesh"]]["primitives"]
        part_bindings=[]
        for p in prims:
            binding=variant_bindings(doc,p)
            if not binding:
                continue
            authored=doc["materials"][p["material"]]["name"]
            slots=[i for i,m in enumerate(obj.data.materials)
                   if m.name==authored or m.name.startswith(authored+".")]
            if len(slots)!=1:
                raise RuntimeError(f"Ambiguous source material slot {ship}/{name}")
            slot=slots[0]
            variants={v.name:v.variant_idx for v in bpy.context.scene.gltf2_KHR_materials_variants_variants}
            for variant,material in binding.items():
                # Imported material references from this source only.
                candidates=[m for m in materials if m.name==material or m.name.startswith(material+".")]
                if len(candidates)!=1:
                    raise RuntimeError(f"Missing or ambiguous imported material {ship}/{material}")
                part_bindings.append((slot,variants[variant],candidates[0]))
        obj.data.gltf2_variant_mesh_data.clear()
        obj.data.gltf2_variant_default_materials.clear()
        for slot,idx,material in part_bindings:
            entry=obj.data.gltf2_variant_mesh_data.add()
            entry.material_slot_index=slot;entry.material=material
            entry.variants.add().variant.variant_idx=idx
        for slot in {v[0] for v in part_bindings}:
            default=obj.data.gltf2_variant_default_materials.add()
            default.material_slot_index=slot;default.default_material=obj.data.materials[slot]
        obj.name=f"{ship}/{name}"
        parts[name]=obj
    return parts

scout=import_parts("scout")
dread=import_parts("dreadnought")
for obj in list(scout.values())+list(dread.values()):
    obj.hide_render=True;obj.hide_set(True)
bpy.context.view_layer.update()

def metal(name, rgb):
    m=bpy.data.materials.new(name)
    m.diffuse_color=(*rgb,1);m.use_nodes=True
    shader=m.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value=m.diffuse_color
    shader.inputs["Metallic"].default_value=.6
    shader.inputs["Roughness"].default_value=.48
    return m

collar=metal("Adapter collars",(.23,.28,.34))
body=metal("Adapter structural alloy",(.12,.16,.20))
cap=metal("Scout cut face",(.12,.16,.20))

def source_triangles(obj):
    mesh=obj.data
    if not hasattr(mesh,"corner_normals"):
        mesh.calc_normals_split()
    normal_matrix=obj.matrix_world.to_3x3().inverted().transposed()
    for f in mesh.polygons:
        if len(f.vertices)!=3:
            raise RuntimeError("Expected triangulated parts")
        cs=[]
        for il in f.loop_indices:
            n=mesh.corner_normals[il].vector if hasattr(mesh,"corner_normals") else mesh.loops[il].normal
            cs.append(Corner(obj.matrix_world @ mesh.vertices[mesh.loops[il].vertex_index].co,
                             tuple(uv.data[il].uv.copy() for uv in mesh.uv_layers),
                             (normal_matrix@n).normalized()))
        yield Triangle(tuple(cs),f.material_index,"source",f.index)

def make_foreboom(obj, side, target):
    """Retain actual scout geometry ahead of a plane; cut only the spar, not the outer rail."""
    retained=[];segments=[];source_count=0;subdivided=0
    source_mesh=obj.data
    for tri in source_triangles(obj):
        source_count+=1
        ys=[c.position.y for c in tri.corners]
        if any(abs(y-SCOUT_CUT)<1e-6 for y in ys):
            raise RuntimeError("Scout cut hits an authored vertex")
        negative=[Triangle(cs,tri.material,"foreboom",tri.source_face) for cs in clip(tri,True,SCOUT_CUT)]
        positive=[Triangle(cs,tri.material,"discarded rear",tri.source_face) for cs in clip(tri,False,SCOUT_CUT)]
        if min(ys)<SCOUT_CUT<max(ys):
            points=[crossing(a,b,SCOUT_CUT).position for a,b in zip(tri.corners,tri.corners[1:]+tri.corners[:1])
                    if (a.position.y-SCOUT_CUT)*(b.position.y-SCOUT_CUT)<0]
            if len(points)!=2:
                raise RuntimeError("Unexpected scout cut segment")
            segments.append(points);subdivided+=1
            for f in negative+positive:
                verify_interpolation(tri,f)
        if abs(sum(t.area for t in negative+positive)-tri.area)>max(2e-7,tri.area*2e-5):
            raise RuntimeError("Scout cut changed source surface area")
        if any(t.area<=1e-10 for t in negative+positive):
            raise RuntimeError("Degenerate clipped scout triangle")
        retained.extend(negative)
    loops=ordered_loops(segments)
    if len(loops)!=1 or len(loops[0])!=16:
        raise RuntimeError("Expected one closed 16-edge scout spar profile")
    centre,loop=oriented_profile(loops[0])
    cap_slot=len(source_mesh.materials)
    for a,b in zip(loop,loop[1:]+loop[:1]):
        cs=tuple(Corner(p.copy(),tuple(Vector((p.x-centre.x,p.z-centre.z)) for _ in source_mesh.uv_layers),
                        Vector((0,1,0))) for p in (centre,a,b))
        retained.append(Triangle(cs,cap_slot,"interface-cap",None))
    mesh=source_mesh.copy()
    uv_names=[uv.name for uv in source_mesh.uv_layers]
    mesh.clear_geometry();mesh.materials.append(cap)
    for uv in list(mesh.uv_layers):
        mesh.uv_layers.remove(uv)
    mesh.from_pydata([c.position-centre for t in retained for c in t.corners],[],
                     [(i*3,i*3+1,i*3+2) for i in range(len(retained))])
    for n in uv_names:
        mesh.uv_layers.new(name=n)
    normals=[]
    for f,t in zip(mesh.polygons,retained):
        f.material_index=t.material;f.use_smooth=True
        for il,c in zip(f.loop_indices,t.corners):
            for i,uv in enumerate(mesh.uv_layers):
                uv.data[il].uv=c.uv[i]
            normals.append(c.normal.normalized())
    mesh.normals_split_custom_set(normals);mesh.update()
    for f,t in zip(mesh.polygons,retained):
        for il,c in zip(f.loop_indices,t.corners):
            if (mesh.vertices[mesh.loops[il].vertex_index].co+centre-c.position).length>2e-6:
                raise RuntimeError("Rebuilt foreboom changed source position")
            for i,uv in enumerate(mesh.uv_layers):
                if (uv.data[il].uv-c.uv[i]).length>2e-6:
                    raise RuntimeError(f"Rebuilt foreboom changed interpolated UV {i}: {uv.data[il].uv[:]} != {c.uv[i][:]}")
    name="scout-foreboom-"+side
    result=bpy.data.objects.new(name,mesh);bpy.context.collection.objects.link(result)
    result.location=target
    profile=[p-centre for p in loop]
    stats={"source_triangles":source_count,"source_faces_cut":subdivided,
           "retained_surface_triangles":len(retained)-16,"cap_triangles":16}
    return result, profile,stats

def make_adapter(side,large_ring,small_ring):
    """Loft two real eight-corner cross-sections, with integral end collars."""
    large=simplify_profile(large_ring);small=simplify_profile(small_ring)
    # Keep a short unscaled collar at each end. Only the newly generated
    # transition changes cross-section; both source bodies remain rigid.
    rings=[large,[p+Vector((0,-.035,0)) for p in large],
           [p+Vector((0,.07,0)) for p in small],small]
    vertices=[p for ring in rings for p in ring]
    faces=[];materials=[]
    for k in range(3):
        for j in range(8):
            a=k*8+j;b=k*8+(j+1)%8;c=(k+1)*8+(j+1)%8;d=(k+1)*8+j
            faces.extend([(a,d,c),(a,c,b)]);materials.extend([0 if k in (0,2) else 1]*2)
    # Rings face +Y and proceed forward (-Y).
    for j in range(1,7):
        faces.append((0,j,j+1));materials.append(0)
        faces.append((24,24+j+1,24+j));materials.append(0)
    counts=Counter(tuple(sorted((a,b))) for f in faces for a,b in zip(f,f[1:]+f[:1]))
    directed=Counter((a,b) for f in faces for a,b in zip(f,f[1:]+f[:1]))
    if any(n!=2 for n in counts.values()) or any(directed[a,b]!=directed[b,a] for a,b in counts):
        raise RuntimeError("Adapter is not a closed manifold mesh")
    if any((vertices[b]-vertices[a]).cross(vertices[c]-vertices[a]).length<1e-9 for a,b,c in faces):
        raise RuntimeError("Degenerate adapter triangle")
    # Verify outward winding with signed volume.
    volume=sum(vertices[a].dot(vertices[b].cross(vertices[c]))/6 for a,b,c in faces)
    if volume<0:
        faces=[tuple(reversed(f)) for f in faces];volume=-volume
    if volume<=1e-6:
        raise RuntimeError("Adapter has no enclosed volume")
    anchor=sum(large_ring,Vector())/len(large_ring)
    mesh=bpy.data.meshes.new("adapter-"+side)
    mesh.from_pydata([p-anchor for p in vertices],[],faces);mesh.materials.append(collar);mesh.materials.append(body)
    for f,m in zip(mesh.polygons,materials):
        f.material_index=m
    mesh.update()
    obj=bpy.data.objects.new("adapter-"+side,mesh);bpy.context.collection.objects.link(obj)
    obj.location=anchor
    error=max(profile_error(large,large_ring),profile_error(small,small_ring))
    if error>2e-5:
        raise RuntimeError(f"Adapter deviates from source profile by {error}")
    return obj,large,small,error

objects={}
metadata={}
# Preserve native dreadnought body and existing engine pods verbatim.
for part in dread_report["assemblies"]:
    name=part["id"]
    if name.startswith("boom-"):
        continue
    obj=dread[name];obj.name="dread-"+name;obj.hide_set(False);obj.hide_render=False
    objects[obj.name]=obj
    metadata[obj.name]={"id":obj.name,"name":part["name"],"kind":part["kind"],"colour":part["colour"],
                        "description":"Dreadnought source assembly, original placement; "+part["description"],
                        "source":"Dreadnought", "source_module":"dreadnought/"+name}
chassis=dread["chassis"]
chassis_meta=next(a for a in dread_report["assemblies"] if a["id"]=="chassis")
connections=[];cut_stats={}
for side in ("negative-x","positive-x"):
    sign=-1 if side=="negative-x" else 1
    p=next(p for p in chassis_meta["ports"] if p["id"]==side)
    large_centre=chassis.matrix_world @ Vector(p["position"])
    large_ring=[large_centre+Vector(v) for v in p["profile"]]
    target=large_centre+Vector((sign*OUTBOARD_OFFSET,-ADAPTER_LENGTH,0))
    foreboom,small_profile,stats=make_foreboom(scout["boom-"+side],side,target)
    small_ring=[target+v for v in small_profile]
    adapter,large,small,error=make_adapter(side,large_ring,small_ring)
    cut_stats[side]=stats
    for obj,kind,name,color,desc,source in (
        (foreboom,"structure","Scout forward spar "+side,"#729cf0" if sign==-1 else "#9c83e9",
         "Original scout forward geometry ahead of a measured closed cut; native size, translated only.","Scout"),
        (adapter,"structure","Octagonal L-to-S adapter "+side,"#d5ad64",
         "New rigid tapered collar, lofted between the actual dreadnought and scout profiles. Neutral alloy.","Generated adapter")):
        objects[obj.name]=obj
        metadata[obj.name]={"id":obj.name,"name":name,"kind":kind,"colour":color,"description":desc,
                            "source":source,"library_addition":True,
                            "source_module":"scout/boom-"+side if obj==foreboom else None}
    # Record frame and profile for each end, with opposing outward normals.
    def port(id,profile,centre,origin,normal,mate,profile_id):
        return {"id":id,"profile_id":profile_id,"position":list(centre-origin),"normal":[0,normal,0],"up":[0,0,1],
                "profile":[list(v-centre) for v in profile],"size":[max(v.x for v in profile)-min(v.x for v in profile),
                max(v.z for v in profile)-min(v.z for v in profile)],"mates_with":mate,"status":"validated cross-hull adapter"}
    large_id="octagonal-large/"+side;small_id="octagonal-small/"+side
    metadata[adapter.name]["ports"]=[
        port("large",large_ring,large_centre,adapter.location,1,{"assembly":"dread-chassis","port":side},large_id),
        port("small",small_ring,target,adapter.location,-1,{"assembly":foreboom.name,"port":"small"},small_id)]
    metadata[foreboom.name]["ports"]=[
        port("small",small_ring,target,foreboom.location,1,{"assembly":adapter.name,"port":"small"},small_id)]
    metadata["dread-chassis"].setdefault("ports",[]).append(
        port(side,large_ring,large_centre,chassis.location,-1,{"assembly":adapter.name,"port":"large"},large_id))
    connections.extend([
        {"family":"octagonal-large","side":side,"a":"dread-chassis","b":adapter.name,"max_profile_error":error},
        {"family":"octagonal-small","side":side,"a":adapter.name,"b":foreboom.name,"max_profile_error":error}])
bpy.context.view_layer.update()

# Verify actual frame reciprocity and planar coincidence in the hybrid.
for item in metadata.values():
    for p in item.get("ports",[]):
        mate=next(q for q in metadata[p["mates_with"]["assembly"]]["ports"] if q["id"]==p["mates_with"]["port"])
        a=objects[item["id"]].matrix_world @ Vector(p["position"])
        b=objects[p["mates_with"]["assembly"]].matrix_world @ Vector(mate["position"])
        if (a-b).length>2e-6 or (Vector(p["normal"])+Vector(mate["normal"])).length>1e-6 or p["profile_id"]!=mate["profile_id"]:
            raise RuntimeError("Cross-hull mating frame mismatch")

# Surface collision audit: only the intended paired seams may touch. Existing
# dread-to-dread source intersections are intentionally not changed here.
def tree(obj):
    return BVHTree.FromPolygons([obj.matrix_world@v.co for v in obj.data.vertices],
                                [tuple(p.vertices) for p in obj.data.polygons],all_triangles=True)
trees={name:tree(obj) for name,obj in objects.items()}
allowed={frozenset((c["a"],c["b"])) for c in connections}
new_parts={n for n,m in metadata.items() if m.get("library_addition")}
collisions=[]
names=list(objects)
for i,a in enumerate(names):
    for b in names[i+1:]:
        if not ({a,b}&new_parts) or frozenset((a,b)) in allowed:
            continue
        pairs=trees[a].overlap(trees[b])
        if pairs:
            collisions.append({"a":a,"b":b,"pairs":len(pairs)})
if collisions:
    raise RuntimeError(f"Unexpected cross-hull surface intersections: {collisions}")

# Export only the new connected assembly, including the original engine pods.
bpy.ops.object.select_all(action="DESELECT")
for obj in objects.values():
    obj.select_set(True)
export=output/"hybrid-structure.glb"
bpy.ops.export_scene.gltf(filepath=str(export),export_format="GLB",use_selection=True)
doc=glb_document(export)
if {v["name"] for v in doc["extensions"]["KHR_materials_variants"]["variants"]}!={"Blue","Red"}:
    raise RuntimeError("Hybrid faction variants changed")
nodes={n["name"]:n for n in doc["nodes"] if "mesh" in n}
if set(nodes)!=set(objects):
    raise RuntimeError("Missing hybrid module nodes")
for name,node in nodes.items():
    ps=doc["meshes"][node["mesh"]]["primitives"]
    authored=[p for p in ps if doc["materials"][p["material"]]["name"].startswith("Blue")]
    if not name.startswith("adapter-"):
        if not authored or any(set(variant_bindings(doc,p))!={"Blue","Red"} for p in authored):
            raise RuntimeError(f"Hybrid lost source faction bindings: {name}")
    mesh=objects[name].data
    variant_names={v.variant_idx:v.name for v in bpy.context.scene.gltf2_KHR_materials_variants_variants}
    expected=defaultdict(dict)
    for entry in mesh.gltf2_variant_mesh_data:
        for v in entry.variants:
            expected[mesh.materials[entry.material_slot_index].name][variant_names[v.variant.variant_idx]]=entry.material.name
    for p in ps:
        material=doc["materials"][p["material"]]["name"]
        if variant_bindings(doc,p)!=expected[material]:
            raise RuntimeError(f"Hybrid export changed source material mapping: {name}/{material}")
    count=sum(doc["accessors"][p["indices"]]["count"]//3 for p in ps)
    if count!=len(objects[name].data.polygons):
        raise RuntimeError(f"Hybrid export changed triangle count: {name}")

# Build the same inspectable report used by the existing gallery. Each derived
# part gets its own library entry and the actual assembly positions are shown.
data=[]
for name,obj in objects.items():
    geometry=defaultdict(list)
    for t in source_triangles(obj):
        material=obj.data.materials[t.material].name
        key=name+"/interface" if "cut face" in material.lower() else name+"/alloy" if name.startswith("adapter-") else name+"/surface"
        geometry[key].append([list(c.position) for c in t.corners])
    records=[]
    for key,ts in geometry.items():
        lo,hi=bounds([v for t in ts for v in t])
        records.append({"id":key,"name":key.split("/")[-1],"triangles":len(ts),"min":lo,"max":hi,
                        "geometry":[[[round(c,6) for c in p] for p in t] for t in ts]})
    data.append({**metadata[name],"islands":records,"origin":list(obj.location)})
# Render with a common camera and scale, both source textures and adapters.
scene=bpy.context.scene;scene.render.engine="CYCLES";scene.cycles.samples=32;scene.cycles.use_denoising=False
scene.render.resolution_x=640;scene.render.resolution_y=640;scene.render.resolution_percentage=100
scene.render.image_settings.file_format="JPEG";scene.render.image_settings.quality=90
scene.world=bpy.data.worlds.new("Crossfit studio");scene.world.use_nodes=True
scene.world.node_tree.nodes["Background"].inputs[0].default_value=(.28,.28,.28,1)
for pos in ((4,-4,8),(-6,2,4),(0,6,6)):
    bpy.ops.object.light_add(type="AREA",location=pos)
    light=bpy.context.object;light.data.energy=1000;light.data.size=6
    light.rotation_euler=(-light.location).to_track_quat("-Z","Y").to_euler()
bpy.ops.object.camera_add()
camera=bpy.context.object;camera.data.type="ORTHO";camera.data.ortho_scale=4.4;scene.camera=camera
images={}
for kind in ("equipped","stripped"):
    for a in data:
        objects[a["id"]].hide_render=kind=="stripped" and a["kind"]=="equipment"
    for view,pos in (("top",(0,0,8)),("oblique",(4,-6,6))):
        camera.location=Vector(pos);camera.rotation_euler=(0,0,3.141592653589793) if view=="top" else (-camera.location).to_track_quat("-Z","Y").to_euler()
        path=output/f"hybrid-structure-{kind}-{view}.jpg"
        scene.render.filepath=str(path);bpy.ops.render.render(write_still=True)
        images[f"{kind}-{view}"]="data:image/jpeg;base64,"+base64.b64encode(path.read_bytes()).decode()
report={"ship":"Hybrid","assemblies":data,"contacts":[],"connections":connections,
        "triangle_count":sum(len(o.data.polygons) for o in objects.values()),
        "verified_reassembly":True,"verified_export_variants":{"Blue":"Blue","Red":"Red"},
        "source_sha256":{"scout":scout_report["source_sha256"],"dreadnought":dread_report["source_sha256"]},
        "scout_cut_y":SCOUT_CUT,"adapter_length":ADAPTER_LENGTH,"outboard_offset":OUTBOARD_OFFSET,
        "cut_stats":cut_stats,"unexpected_surface_intersections":collisions,"images":images}
(output/"hybrid-structure-report.json").write_text(json.dumps(report,indent=2))
print(f"Verified {len(connections)} paired interfaces; no unintended surface intersections; {report['triangle_count']} triangles.")
