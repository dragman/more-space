# Experimental structural library

This is an offline art experiment, not a runtime equipment system. Production
models stay untouched. The review workflow runs automatically only on the
`scout-hull-variants` branch and retains the existing hull and equipment checks.

The scout contributes six visually extracted structural assemblies. The
dreadnought contributes six structural assemblies plus two existing engine
pods. Its 496-triangle connected chassis is cut at canonical Blender Y=-0.55,
where the two booms have independent closed cross-sections. Each 16-edge
profile is retained on both sides and filled with a neutral cut-face material.
The boom origins are centred on their respective joints. The chassis origins
and both outward normals, up vectors and paired profiles are recorded in the
library manifest. The original slats stay with their corresponding booms.

The dreadnought extraction accounts for all 1,476 source faces, subdivides 32
crossing triangles without changing their surface coverage or UV interpolation,
and creates 64 cap triangles across four mating faces. The reassembled mesh
has 1,604 triangles. The script checks per-source triangle area, winding and
interpolated UVs; reconstructed mesh positions/UVs; reciprocal mating frames;
exported material variant bindings/counts; and the rendered original vs
reassembled visual comparison.

The resulting `structural-library` Actions artefact contains two canonical
GLBs with named mesh nodes and the machine-readable module index. The
lightweight review uses the existing hosted Pages route and provides a
source selector, exploded sections, cut-face inspection, original and
reassembled textured views, and a catalogue of all twelve structural modules.

Only the two dreadnought boom/chassis join pairs currently have validated
mating profiles. The remaining assemblies, including scout parts, are
candidates, not claimed compatible. Do not randomly fit unrelated profiles,
convert the scout integral engine into detachable equipment, or treat a whole
ship as a module. Next, author compatible shared structural interfaces or
adapters and verify one distinct connected reconstruction.
