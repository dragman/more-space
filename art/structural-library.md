# Experimental structural library

This is an offline art experiment, not a runtime equipment system. Production
models stay untouched. The review workflow runs automatically only on the
`scout-hull-variants` branch and retains existing hull and equipment checks.

The scout contributes six visually extracted structural assemblies. The
dreadnought contributes six structural assemblies plus two existing engine
pods. Its 496-triangle connected chassis is cut at canonical Blender Y=-0.8,
forward of the central spine, where the two booms have independent closed
cross-sections. Each 16-edge profile is retained on both sides and filled
with a neutral cut-face material. Boom origins are centred on their joints.
The original slats stay with their corresponding booms. Stock reassembly
checks surface coverage, interpolated UVs, winding, reciprocal port frames
and exported faction material mappings.

## Cross-hull assembly

The hybrid retains the dreadnought chassis, wings, spine and optional engine
pods. The scout forward spars are cut at Y=-0.045, preserving the original
textured surfaces at native scale. Their closed sections and the larger
dreadnought sections reduce to eight corners without changing the profiles.
New rigid tapered adapters have integral end collars, span 0.4 canonical
model units forward and shift the spar centres 0.13 units outboard. The
new shape is created by exchanging actual structural geometry, not scaling
a whole hull. Both family sizes and sides are represented in the port
identifiers; arbitrary interchange between sides or sizes is not assumed.

Validation checks source surface coverage, UVs, actual mesh profiles,
manifold adapter topology, mating frames, exported material variants and
triangle counts. A BVH surface-intersection audit checks new-part pairs
against each other and remaining source assemblies, excluding intended
mating pairs and unchanged dreadnought-to-dreadnought intersections.
This does not certify arbitrary assemblies or analyse structural strength.

The `structural-library` Actions artefact contains three canonical GLBs
with named mesh nodes, plus the machine-readable module index. The hosted
review offers source and hybrid selectors, exploded views, cut-face
inspection and original versus hybrid textured comparisons. Its index
contains sixteen structural modules (including two derived scout spars
and two generated adapters), four equipment assemblies and six validated
links: two stock dreadnought cuts and four cross-hull adapter joins.
Reused dreadnought modules are indexed once, not duplicated.

Other assemblies remain candidates without validated mating profiles.
The scout integral engine remains structural rather than detachable equipment.
