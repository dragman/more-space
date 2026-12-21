# Niko 3D Models spaceship hulls

Artwork and textures by **niko-3d-models**, from the
[free sci-fi spaceships pack on itch.io](https://niko-3d-models.itch.io/free-sc-fi-spaceships-pack).
The creator states in the pack's comments that the assets are free to use for
any purpose and that attribution is appreciated but optional.

| Source archive | Game hull | GLB |
| --- | --- | --- |
| carrier.zip | Capital ship | capital.glb |
| bomber.zip | Dreadnaught | dreadnought.glb |
| fighter.zip | Scout | scout.glb |

Regenerate from the supplied, unmodified ZIPs with Blender 5.3.1:

```sh
blender --background --factory-startup --python-exit-code 1 \
  --python art/export-niko-ships.py -- "$HOME/Downloads" www/assets/ships
```

The script uses the authored Blender meshes and UVs, and embeds 1024² albedo,
metallic/roughness, normal and occlusion textures. Carrier and fighter also
use their supplied emissive maps. The pack has no roughness map, so it retains
the authored constant roughness; glTF does not use the separate height maps.
Blue (default/friendly) and red (hostile) paint share geometry and all
non-albedo maps via `KHR_materials_variants`.

Meshes are centred, Y-up and +Z-forward in Babylon. Tactical meshes retain
the old scout and dreadnaught lengths; the capital uses dreadnaught length
in battle and is scaled to four times that length only in inspection.
No hull stats or tactical footprints are derived from these files.
