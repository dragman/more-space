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

## Component membership

`mesh-components.json` is the component manifest for the **unchanged** GLBs.
It gives destruction and loadout code the following data, without requiring
runtime mesh surgery or new procedural hulls:

- Stable component IDs, raw mesh-local bounds and bounding-box centre pivots.
- Zero-based `vertex_ranges` and `triangle_ranges`, each recorded as
  `[start, count]`. Vertices reference the original POSITION accessor; triangle
  ranges reference triples of the original index accessor. The complete
  geometry, including duplicated seam vertices, belongs to exactly one
  component. Copy the corresponding authored vertex attributes when extracting
  a component. Do not assume a Babylon-imported index buffer keeps this order.
- Hardpoints are independent of their occupancy: two scout weapon mounts,
  two dreadnought engine mounts, and four empty dreadnought dorsal weapon
  mounts (two per side, at the reviewed mid and forward positions).
  `stock_component` references fitted geometry or is null. Stock frames
  use provisional inboard bounding-box anchors; each empty dreadnought
  mount is raycast onto the original chassis, recording the supporting
  component, source triangle, outward normal and projected forward vector.
  Losing that supporting component would invalidate those mounts. A surface
  match is not proof of fit/clearance for every weapon. No capital sockets
  are inferred.

All coordinates are in the original right-handed GLB mesh-local space
(+Y up), before the existing per-model orientation correction, scaling or
placement in `ship-models.ts`. Scout and dreadnought visual-side labels refer
to their corrected orientation, not raw local X. Their actual forward vector
is -Z in the source mesh; capital is +Z. The manifest uses the existing
game archetype spelling `dreadnaught`.

Scout and dreadnought groupings reuse the reviewed authored islands; the
dreadnought's connected chassis is intact, including the forward booms.
The capital's twenty naturally separable islands have spatial labels, not
assigned gameplay functions. A centre pivot is useful for debris/animation
experiments, but is not a validated hinge or articulation axis.

Run `node scripts/verify-ship-models.mjs` to check the manifest against the
exact SHA-256 of each original GLB, complete non-overlapping vertex and
triangle ownership, bounds, stock occupancy, and empty hardpoint positions
and normals against their supporting source triangles, alongside
the existing material checks. If an asset is regenerated, re-review and
update its membership; do not reuse stale indices. These data do not change
runtime behaviour, damage simulation, loadout rules or the visual models.
