# Scout structural research (experimental)

The previous twin/staggered/triple probes duplicated whole ships, so they were
removed. The proportion-only generator remains as historical research but is
not run by the experimental review workflow.

The new manifest maps all 62 source islands to eight assemblies by triangle
count and canonical world-space bounds. IDs are semantic keys: Blender importer
vertex order is not stable between releases. The exact source asset hash and
complete, unambiguous matching prevent silently applying the manifest to an
edited source.

| Assembly | Islands | Triangles |
| --- | ---: | ---: |
| Central fuselage | 8 | 282 |
| Negative-X forward boom | 4 | 334 |
| Positive-X forward boom | 4 | 334 |
| Negative-X support arm | 3 | 66 |
| Positive-X support arm | 3 | 66 |
| Aft engine section | 12 | 296 |
| Negative-X equipment | 14 | 732 |
| Positive-X equipment | 14 | 732 |

These are visual/structural groupings, **not** gameplay equipment slots. The aft
engine section is integral. The booms and support arms are mirrored source
geometry, not new assets. The original core overlaps all five other structural
assemblies; existing surface BVH overlaps and sampled distances are recorded
in the report as evidence of candidate joining regions. Overlap alone does not
establish mechanical compatibility, mounting orientation or acceptable clipping.

Run:

```sh
blender -b --factory-startup --python-exit-code 1 --python art/review-scout-structure.py -- hull-experiment
```

Outputs: canonical `scout-structure.glb` with named assembly nodes, a detailed
`scout-structure-report.json`, reference renders, and self-contained
`scout-review.html` with selectable islands, orbit, isolation and exploded view.
The script checks source triangle coverage, reassembly corner positions,
winding, UVs, material assignments, exported triangle count and both faction
variant bindings. The Pages deploy continues using the lightweight review
artifact. No runtime assets or master build are changed.

Before generating a genuinely different architecture, choose a structural
assembly's interface and establish a connection region, then check coverage,
contact, clipping and visual silhouette. Do not use a complete hull as a
component. Do not convert the integral engine into detachable equipment.
