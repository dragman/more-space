"""Cut authored dreadnought booms into structural modules and validate their mating profiles.

Run Blender in background; only writes experimental output.
"""
import base64
from collections import defaultdict
from dataclasses import dataclass
import hashlib
from itertools import product
import json
from math import floor, pi
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parent.parent
manifest = json.loads((ROOT / "art/dreadnought-structure.json").read_text())
source = ROOT / manifest["source"]
output = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
output.mkdir(parents=True, exist_ok=True)
if hashlib.sha256(source.read_bytes()).hexdigest() != manifest["source_sha256"]:
    raise RuntimeError("Source changed; re-review the cut plane and island manifest")
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(source))
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
if len(meshes) != 1:
    raise RuntimeError("Expected one source mesh")
source_obj = meshes[0]
for item in list(bpy.context.scene.objects):
    if item.parent is None:
        item.matrix_world = Matrix.Rotation(pi, 4, "Z") @ item.matrix_world
bpy.context.view_layer.update()
mesh = source_obj.data
if len(mesh.polygons) != manifest["expected_triangles"] or any(len(f.vertices) != 3 for f in mesh.polygons):
    raise RuntimeError("Source triangle topology changed")
world = [source_obj.matrix_world @ v.co for v in mesh.vertices]
normal_matrix = source_obj.matrix_world.to_3x3().inverted().transposed()
if not hasattr(mesh, "corner_normals"):
    mesh.calc_normals_split()

# Logical island membership, independent of Blender's importer vertex ordering.
parent = list(range(len(world)))
def root(i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]
        i = parent[i]
    return i

for edge in mesh.edges:
    a,b = edge.vertices
    parent[root(a)] = root(b)
buckets = defaultdict(list)
for i,p in enumerate(world):
    key = tuple(floor(c / 1e-6) for c in p)
    for offset in product((-1,0,1),repeat=3):
        for j in buckets[tuple(k+d for k,d in zip(key,offset))]:
            if (p-world[j]).length <= 1e-6:
                parent[root(i)] = root(j)
    buckets[key].append(i)
groups = defaultdict(list)
for f in mesh.polygons:
    ids = {root(i) for i in f.vertices}
    if len(ids) != 1:
        raise RuntimeError("Face crosses logical island boundary")
    groups[ids.pop()].append(f.index)
if len(groups) != manifest["expected_islands"]:
    raise RuntimeError("Source island count changed")

def bounds(points):
    return [[min(p[i] for p in points) for i in range(3)], [max(p[i] for p in points) for i in range(3)]]

measured = {i: bounds([world[v] for f in fs for v in mesh.polygons[f].vertices]) for i,fs in groups.items()}
owners = {}
labels = {}
for a in manifest["assemblies"]:
    for island in a["islands"]:
        matches = [i for i,(lo,hi) in measured.items() if len(groups[i]) == island["triangles"]
                   and all(abs(x-y)<=manifest["match_tolerance"] for x,y in zip(lo+hi,island["min"]+island["max"]))]
        if len(matches)!=1 or matches[0] in owners:
            raise RuntimeError(f"Ambiguous or missing source island {island['id']}")
        owners[matches[0]]=a["id"]
        labels[matches[0]]=island
if set(owners)!=set(groups):
    raise RuntimeError("Unassigned source islands")

@dataclass
class Corner:
    position: Vector
    uv: tuple
    normal: Vector
    def lerp(self, other, t):
        return Corner(self.position.lerp(other.position,t),
                      tuple(a.lerp(b,t) for a,b in zip(self.uv,other.uv)),
                      self.normal.lerp(other.normal,t))

@dataclass
class Triangle:
    corners: tuple
    material: int
    island: str
    source_face: int | None
    @property
    def area(self):
        a,b,c=[v.position for v in self.corners]
        return (b-a).cross(c-a).length/2

def read_face(f, island):
    cs=[]
    for il in f.loop_indices:
        v=mesh.loops[il].vertex_index
        n=mesh.corner_normals[il].vector if hasattr(mesh,"corner_normals") else mesh.loops[il].normal
        cs.append(Corner(world[v].copy(), tuple(uv.data[il].uv.copy() for uv in mesh.uv_layers),
                         (normal_matrix @ n).normalized()))
    return Triangle(tuple(cs),f.material_index,island,f.index)

plane=manifest["cut_y"]
cut_id=next(i for i,a in owners.items() if a=="chassis")
parts=defaultdict(list)
segments=[]
source_faces={}
fragments=defaultdict(list)

def crossing(a,b):
    t=(plane-a.position.y)/(b.position.y-a.position.y)
    c=a.lerp(b,t)
    c.position.y=plane
    return c

def clip(tri, negative):
    polygon=[]
    for a,b in zip(tri.corners,tri.corners[1:]+tri.corners[:1]):
        inside_a=(a.position.y<plane) if negative else (a.position.y>plane)
        inside_b=(b.position.y<plane) if negative else (b.position.y>plane)
        if inside_a:
            polygon.append(a)
        if inside_a!=inside_b:
            polygon.append(crossing(a,b))
    return [tuple((polygon[0],polygon[i],polygon[i+1])) for i in range(1,len(polygon)-1)]

for i,fs in groups.items():
    for idx in fs:
        tri=read_face(mesh.polygons[idx],labels[i]["id"])
        if tri.area<=1e-10:
            raise RuntimeError("Degenerate source triangle")
        source_faces[idx]=tri
        if i!=cut_id:
            parts[owners[i]].append(tri)
            fragments[idx].append(tri)
            continue
        ys=[c.position.y for c in tri.corners]
        if any(abs(y-plane)<1e-6 for y in ys):
            raise RuntimeError("Cut is coincident with an authored vertex; choose a deliberate cross-section")
        if min(ys)<plane<max(ys):
            points=[crossing(a,b).position for a,b in zip(tri.corners,tri.corners[1:]+tri.corners[:1])
                    if (a.position.y-plane)*(b.position.y-plane)<0]
            if len(points)!=2:
                raise RuntimeError("Invalid cut segment")
            segments.append(points)
        for negative in (True,False):
            for corners in clip(tri,negative):
                if negative:
                    xs=[c.position.x for c in corners]
                    if min(xs)<0<max(xs):
                        raise RuntimeError("Cut ahead of chassis junction did not isolate both booms")
                    name="boom-negative-x" if max(xs)<0 else "boom-positive-x"
                else:
                    name="chassis"
                fragment=Triangle(corners,tri.material,name+"/cut-section",idx)
                if fragment.area<=1e-10:
                    raise RuntimeError("Degenerate clipped triangle")
                parts[name].append(fragment)
                fragments[idx].append(fragment)

# Verify source surface coverage per triangle, including winding, UV interpolation
# and unchanged material. Any increase in triangles must come from a cut or cap.
def verify_interpolation(original, fragment):
    a,b,c=[v.position for v in original.corners]
    ab,ac=b-a,c-a
    d00,d01,d11=ab.dot(ab),ab.dot(ac),ac.dot(ac)
    denom=d00*d11-d01*d01
    if denom<=0:
        raise RuntimeError("Degenerate source barycentric basis")
    if (fragment.corners[1].position-fragment.corners[0].position).cross(
            fragment.corners[2].position-fragment.corners[0].position).dot(ab.cross(ac))<=0:
        raise RuntimeError("Winding changed")
    if fragment.material!=original.material:
        raise RuntimeError("Material changed")
    for v in fragment.corners:
        delta=v.position-a
        t=(d11*delta.dot(ab)-d01*delta.dot(ac))/denom
        u=(d00*delta.dot(ac)-d01*delta.dot(ab))/denom
        w=1-t-u
        if min(t,u,w)<-2e-4 or (w*a+t*b+u*c-v.position).length>2e-5:
            raise RuntimeError("Clipped corner left source triangle")
        for i,uv in enumerate(v.uv):
            expected=original.corners[0].uv[i]*w+original.corners[1].uv[i]*t+original.corners[2].uv[i]*u
            if (uv-expected).length>2e-4:
                raise RuntimeError("UV interpolation changed")

for idx,original in source_faces.items():
    fs=fragments[idx]
    if not fs or abs(sum(t.area for t in fs)-original.area)>max(2e-7,original.area*2e-5):
        raise RuntimeError(f"Surface coverage changed for source triangle {idx}")
    # Uncut faces are used verbatim. Only subdivided faces need numerical
    # barycentric verification (some distant detail triangles are very thin).
    if len(fs)>1:
        for f in fs:
            verify_interpolation(original,f)
    elif fs[0].corners!=original.corners or fs[0].material!=original.material:
        raise RuntimeError("Uncut face changed")

# Order the measured cut segments into two closed loops, one on each boom.
# Quantisation joins UV-seam duplicates without modifying source topology.
def point_key(p):
    return tuple(round(c,5) for c in p)
adj=defaultdict(set)
positions={}
for p,q in segments:
    a,b=point_key(p),point_key(q)
    if a==b:
        raise RuntimeError("Collapsed cut edge")
    adj[a].add(b);adj[b].add(a)
    positions[a]=p;positions[b]=q
if any(len(n)!=2 for n in adj.values()):
    raise RuntimeError("Cut boundary is not a closed manifold loop")
loops=[]
remaining=set(adj)
while remaining:
    start=min(remaining)
    path=[start];previous=None;current=start
    while True:
        nxt=sorted(adj[current]-({previous} if previous else set()))[0]
        if nxt==start:
            break
        if nxt in path:
            raise RuntimeError("Self-intersecting cut path")
        path.append(nxt);previous,current=current,nxt
    remaining.difference_update(path)
    loops.append([positions[k] for k in path])
if len(loops)!=2 or any(len(loop)!=16 for loop in loops):
    raise RuntimeError("Expected two closed 16-edge mating profiles")

cap_material=bpy.data.materials.new("Structural cut face (experimental)")
cap_material.diffuse_color=(.12,.16,.20,1)
cap_material.use_nodes=True
cap_material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value=cap_material.diffuse_color
cap_material.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value=.55
cap_material.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value=.52
cap_slot=len(mesh.materials)
ports=defaultdict(list)
anchors={"chassis":Vector((0,0,0))}
for loop in loops:
    lo,hi=bounds(loop)
    side="negative-x" if hi[0]<0 else "positive-x"
    if not (hi[0]<0 or lo[0]>0):
        raise RuntimeError("Profile crosses centreline")
    name="boom-"+side
    centre=sum(loop,Vector())/len(loop)
    anchors[name]=centre
    # Fan from a convex measured profile, preserving collinear boundary edges.
    # Orient the loop towards +Y, the outward normal of the forward boom.
    signed=sum((p-centre).cross(q-centre).y for p,q in zip(loop,loop[1:]+loop[:1]))
    if signed<0:
        loop.reverse()
    if any((p-centre).cross(q-centre).y<=1e-9 for p,q in zip(loop,loop[1:]+loop[:1])):
        raise RuntimeError("Cut profile cannot be filled by a consistently oriented convex fan")
    if any((q-p).cross(r-q).y< -1e-6 for p,q,r in zip(loop,loop[1:]+loop[:1],loop[2:]+loop[:2])):
        raise RuntimeError("Non-convex mating profile")
    # Matching, deliberately capped interfaces. Cap UVs are planar and use
    # only the experimental neutral material, never the authored texture.
    for part,sign in ((name,1),("chassis",-1)):
        normal=Vector((0,sign,0))
        def corner(p):
            uv=Vector((p.x-lo[0],p.z-lo[2]))
            return Corner(p.copy(),tuple(uv.copy() for _ in mesh.uv_layers),normal)
        cap_id=part+"/interface/"+side
        for p,q in zip(loop,loop[1:]+loop[:1]):
            corners=tuple(corner(v) for v in ((centre,p,q) if sign==1 else (centre,q,p)))
            parts[part].append(Triangle(corners,cap_slot,cap_id,None))
        anchor=anchors.get(part,Vector())
        ports[part].append({"id":side,"profile_id":"dreadnought-cut-"+side,
                            "position":list(centre-anchor),"normal":list(normal),"up":[0,0,1],
                            "profile":[list(p-centre) for p in loop],
                            "size":[hi[0]-lo[0],hi[2]-lo[2]],
                            "mates_with":{"assembly":"chassis" if sign==1 else name,"port":side},
                            "status":"paired source cut"})
if len(ports["chassis"])!=2:
    raise RuntimeError("Expected two chassis ports")
for boom in ("boom-negative-x","boom-positive-x"):
    p=ports[boom][0]
    q=next(x for x in ports["chassis"] if x["profile_id"]==p["profile_id"])
    if (Vector(p["normal"])+Vector(q["normal"])).length>1e-6 or p["profile"]!=q["profile"] or             (anchors[boom]+Vector(p["position"])-Vector(q["position"])).length>1e-6:
        raise RuntimeError("Mating frames do not reassemble")
cap_count=sum(t.source_face is None for ts in parts.values() for t in ts)
if cap_count!=64:
    raise RuntimeError("Unexpected cut cap count")

# Retain the source mesh's material-variant metadata, make new mesh geometry
# with the original/interpolated UVs and corner normals. Unique face vertices
# retain authored UV and hard-normal seams; matching surfaces are geometric.
objects={}
data=[]
uv_names=[u.name for u in mesh.uv_layers]
for a in manifest["assemblies"]:
    name=a["id"]; ts=parts[name]
    anchor=anchors.get(name,Vector())
    new_mesh=mesh.copy()
    new_mesh.clear_geometry()
    new_mesh.materials.append(cap_material)
    new_mesh.from_pydata([c.position-anchor for t in ts for c in t.corners],[],
                         [(i*3,i*3+1,i*3+2) for i in range(len(ts))])
    uvs=[new_mesh.uv_layers.new(name=n) for n in uv_names]
    normals=[]
    for f,t in zip(new_mesh.polygons,ts):
        f.material_index=t.material
        f.use_smooth=True
        for il,c in zip(f.loop_indices,t.corners):
            for i,uv in enumerate(uvs):
                uv.data[il].uv=c.uv[i]
            normals.append(c.normal.normalized())
    new_mesh.normals_split_custom_set(normals)
    new_mesh.update()
    obj=bpy.data.objects.new(name,new_mesh);bpy.context.collection.objects.link(obj)
    obj.location=anchor;objects[name]=obj
    records=[]
    for key in dict.fromkeys(t.island for t in ts):
        triangles=[t for t in ts if t.island==key]
        points=[c.position for t in triangles for c in t.corners]
        lo,hi=bounds(points)
        records.append({"id":key,"name":"cut interface cap" if "/interface/" in key else
                        "cut from connected chassis" if key.endswith("/cut-section") else
                        next(x["name"] for x in a["islands"] if x["id"]==key),
                        "triangles":len(triangles),"min":lo,"max":hi,
                        "geometry":[[[round(v,6) for v in c.position] for c in t.corners] for t in triangles]})
    data.append({**{k:v for k,v in a.items() if k!="islands"},"islands":records,
                 "ports":ports[name],"origin":list(anchor)})
bpy.context.view_layer.update()
for name,obj in objects.items():
    for f,t in zip(obj.data.polygons,parts[name]):
        if f.material_index!=t.material or len(f.loop_indices)!=3:
            raise RuntimeError("Rebuilt mesh changed face attributes")
        for il,c in zip(f.loop_indices,t.corners):
            v=obj.data.vertices[obj.data.loops[il].vertex_index]
            if (obj.matrix_world @ v.co-c.position).length>2e-6:
                raise RuntimeError("Rebuilt mesh position changed")
            for uv,expected_uv in zip(obj.data.uv_layers,c.uv):
                if (uv.data[il].uv-expected_uv).length>2e-6:
                    raise RuntimeError("Rebuilt mesh UV changed")
if sum(len(o.data.polygons) for o in objects.values())!=sum(map(len,parts.values())):
    raise RuntimeError("Extracted mesh lost triangles")
source_obj.hide_render=True
source_obj.hide_set(True)
bpy.ops.object.select_all(action="DESELECT")
for obj in objects.values():
    obj.select_set(True)
export=output/"dreadnought-structure.glb"
bpy.ops.export_scene.gltf(filepath=str(export),export_format="GLB",use_selection=True)

def glb(path):
    with path.open("rb") as f:
        if f.read(4)!=b"glTF":
            raise RuntimeError("Invalid GLB")
        f.read(8);length,kind=struct.unpack("<II",f.read(8))
        if kind!=0x4e4f534a:
            raise RuntimeError("No GLB JSON")
        return json.loads(f.read(length))

def mappings(doc,primitive):
    variants=doc["extensions"]["KHR_materials_variants"]["variants"]
    return {variants[v]["name"]:doc["materials"][m["material"]]["name"]
            for m in primitive.get("extensions",{}).get("KHR_materials_variants",{}).get("mappings",[])
            for v in m["variants"]}

original_doc=glb(source)
expected=mappings(original_doc,original_doc["meshes"][0]["primitives"][0])
doc=glb(export)
named={n.get("name"):n for n in doc["nodes"] if "mesh" in n}
if set(named)!=set(objects):
    raise RuntimeError("Export missing named library modules")
count=0
for name,node in named.items():
    prims=doc["meshes"][node["mesh"]]["primitives"]
    surface_prims=[p for p in prims if doc["materials"][p["material"]]["name"]!=cap_material.name]
    if not surface_prims or any(mappings(doc,p)!=expected for p in surface_prims):
        raise RuntimeError(f"Authored material variant mapping lost for {name}")
    for p in prims:
        count+=doc["accessors"][p["indices"]]["count"]//3
if count!=sum(map(len,parts.values())):
    raise RuntimeError("Export lost triangles")

# Show actual surface appearance, including a chassis with one boom removed to
# reveal the capped interface. This is an inspection, not a generated ship.
scene=bpy.context.scene
scene.render.engine="CYCLES";scene.cycles.samples=32;scene.cycles.use_denoising=False
scene.render.resolution_x=640;scene.render.resolution_y=640;scene.render.resolution_percentage=100
scene.render.image_settings.file_format="JPEG";scene.render.image_settings.quality=90
scene.world=bpy.data.worlds.new("Review studio");scene.world.use_nodes=True
scene.world.node_tree.nodes["Background"].inputs[0].default_value=(.28,.28,.28,1)
for pos in ((4,-4,8),(-6,2,4),(0,6,6)):
    bpy.ops.object.light_add(type="AREA",location=pos)
    light=bpy.context.object;light.data.energy=1000;light.data.size=6
    light.rotation_euler=(-light.location).to_track_quat("-Z","Y").to_euler()
bpy.ops.object.camera_add()
camera=bpy.context.object;camera.data.type="ORTHO";camera.data.ortho_scale=4.4;scene.camera=camera
images={}
for kind in ("original","equipped","stripped","open-interface"):
    source_obj.hide_render=kind!="original"
    for a in data:
        objects[a["id"]].hide_render=kind=="original" or (kind in ("stripped","open-interface") and a["kind"]=="equipment") or             (kind=="open-interface" and a["id"]=="boom-positive-x")
    for view,pos in (("top",(0,0,8)),("oblique",(4,-6,6))):
        if kind=="open-interface" and view=="top":
            continue
        camera.location=Vector(pos)
        camera.rotation_euler=(0,0,pi) if view=="top" else (-camera.location).to_track_quat("-Z","Y").to_euler()
        path=output/f"dreadnought-structure-{kind}-{view}.jpg"
        scene.render.filepath=str(path);bpy.ops.render.render(write_still=True)
        images[f"{kind}-{view}"]="data:image/jpeg;base64,"+base64.b64encode(path.read_bytes()).decode()
# Validate the textured stock reconstruction against the unmodified source.
# Render noise and JPEG quantisation may differ slightly across Blender builds.
import numpy as np
comparison={}
for view in ("top","oblique"):
    a=bpy.data.images.load(str(output/f"dreadnought-structure-original-{view}.jpg"),check_existing=False)
    b=bpy.data.images.load(str(output/f"dreadnought-structure-equipped-{view}.jpg"),check_existing=False)
    da=np.empty(len(a.pixels),dtype=np.float32);db=np.empty(len(b.pixels),dtype=np.float32)
    a.pixels.foreach_get(da);b.pixels.foreach_get(db)
    diff=np.abs(da-db)
    comparison[view]={"mean_absolute_channel_error":float(diff.mean()),"fraction_above_0_08":float((diff>.08).mean())}
    bpy.data.images.remove(a);bpy.data.images.remove(b)
    if comparison[view]["mean_absolute_channel_error"]>.01 or comparison[view]["fraction_above_0_08"]>.02:
        raise RuntimeError(f"Textured reassembly differs from original: {view} {comparison[view]}")
report={"ship":"Dreadnought","source_sha256":manifest["source_sha256"],"assemblies":data,
        "contacts":[],"source_triangle_count":len(source_faces),"triangle_count":count,
        "cut_surface_fragments":sum(len(fs)-1 for fs in fragments.values()),"cap_triangles":cap_count,
        "verified_reassembly":True,"verified_export_variants":expected,"images":images,
        "cut_y":plane,"render_comparison":comparison}
(output/"dreadnought-structure-report.json").write_text(json.dumps(report,indent=2))
print(f"Verified {len(source_faces)} source triangles; {len(loops)} matching closed interfaces, {count} exported triangles ({cap_count} caps)")
