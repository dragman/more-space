"""Run with Blender 5.3.1; see www/assets/ships/README.md."""
import argparse
from math import pi
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import bpy
from io_scene_gltf2.blender.com.material_helpers import create_settings_group, get_gltf_node_name
from mathutils import Matrix, Vector

# Apply the authored object transform, then turn its nose toward Blender -Y
# (Babylon +Z after glTF export). Dimensions here are tactical model units.
HULLS = (
    ("carrier", "capital", "carrier", 0, 3.78, 1.30),
    ("bomber", "dreadnought", "bomber", pi, 3.78, 2.08),
    ("fighter", "scout", "spaceship", pi / 2, 1.48, .89),
)


def load_texture(directory, prefix, suffix, color_space):
    image = bpy.data.images.load(str(directory / f"{prefix}_{suffix}.tga"))
    image.colorspace_settings.name = color_space
    image.scale(1024, 1024)
    return image


def export_hull(directory, output, source, name, prefix, yaw, length, width):
    bpy.ops.wm.open_mainfile(filepath=str(directory / f"{source}.blend"), load_ui=False)
    hull, = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    hull.data.transform(Matrix.Rotation(yaw, 4, "Z") @ hull.matrix_world)
    hull.matrix_world = Matrix.Identity(4)
    points = [vertex.co for vertex in hull.data.vertices]
    low = Vector(min(point[i] for point in points) for i in range(3))
    high = Vector(max(point[i] for point in points) for i in range(3))
    centre = (low + high) / 2
    scale = length / (high.y - low.y)
    # Keep tactical length and keep width within the existing hull envelope.
    lateral = min(scale, width / (high.x - low.x))
    for vertex in hull.data.vertices:
        point = vertex.co - centre
        vertex.co = (point.x * lateral, point.y * scale, point.z * scale)
    hull.data.update()
    hull.name = name
    bpy.context.view_layer.objects.active = hull
    triangulate = hull.modifiers.new("glTF tangents", "TRIANGULATE")
    bpy.ops.object.modifier_apply(modifier=triangulate.name)

    def texture(suffix, color_space="Non-Color"):
        return load_texture(directory, prefix, suffix, color_space)

    material = bpy.data.materials.new("Blue")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = .5

    def image_node(suffix, color_space="Non-Color"):
        node = nodes.new("ShaderNodeTexImage")
        node.image = texture(suffix, color_space)
        return node

    albedo = image_node("Albedo_blue", "sRGB")
    links.new(albedo.outputs["Color"], shader.inputs["Base Color"])
    links.new(image_node("Metallic").outputs["Color"], shader.inputs["Metallic"])
    normal = nodes.new("ShaderNodeNormalMap")
    links.new(image_node("Normal").outputs["Color"], normal.inputs["Color"])
    links.new(normal.outputs["Normal"], shader.inputs["Normal"])
    settings = nodes.new("ShaderNodeGroup")
    group_name = get_gltf_node_name()
    settings.node_tree = bpy.data.node_groups.get(group_name) or create_settings_group(group_name)
    links.new(image_node("Occlusion").outputs["Color"], settings.inputs["Occlusion"])
    if (directory / f"{prefix}_Emission.tga").is_file():
        links.new(image_node("Emission", "sRGB").outputs["Color"], shader.inputs["Emission Color"])
        shader.inputs["Emission Strength"].default_value = 2

    red = material.copy()
    red.name = "Red"
    red.node_tree.nodes[albedo.name].image = texture("Albedo_red", "sRGB")
    hull.data.materials.clear()
    hull.data.materials.append(material)
    for face in hull.data.polygons:
        face.material_index = 0

    variants = bpy.data.scenes[0].gltf2_KHR_materials_variants_variants
    variants.clear()
    for paint in (material, red):
        index = len(variants)
        variant = variants.add()
        variant.variant_idx = index
        variant.name = paint.name
        mapping = hull.data.gltf2_variant_mesh_data.add()
        mapping.material_slot_index = 0
        mapping.material = paint
        mapping.variants.add().variant.variant_idx = index

    bpy.ops.object.select_all(action="DESELECT")
    hull.select_set(True)
    for label, y in (("NoseReference", -length / 2), ("AftReference", length / 2)):
        marker = bpy.data.objects.new(label, None)
        bpy.context.scene.collection.objects.link(marker)
        marker.parent = hull
        marker.location.y = y
        marker.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=str(output / f"{name}.glb"), export_format="GLB", use_selection=True,
        export_yup=True, export_tangents=True, export_image_format="AUTO",
    )


parser = argparse.ArgumentParser()
parser.add_argument("archives", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
output = args.output.resolve()
output.mkdir(parents=True, exist_ok=True)
bpy.context.preferences.addons["io_scene_gltf2"].preferences.KHR_materials_variants_ui = True
with TemporaryDirectory() as temp:
    for source, name, prefix, yaw, length, width in HULLS:
        with ZipFile(args.archives / f"{source}.zip") as archive:
            archive.extractall(temp)
        export_hull(Path(temp) / source, output, source, name, prefix, yaw, length, width)
