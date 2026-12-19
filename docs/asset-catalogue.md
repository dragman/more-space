# Procedural asset catalogue

Status: proposal, 2026-12-19. Priorities are proposed, not new gameplay commitments.

## Audit scope and evidence

Reviewed master: [renderer](../www/experiment.ts), [ship loader](../www/ship-models.ts), [environment](../www/preview-environment.ts), [environment descriptor](../www/environment-descriptor.ts), [loot kinds](../www/bindings/LootKind.ts), [module kinds](../www/bindings/ModuleKind.ts), README and package.json. GitHub code search returned no results and local checkout was unavailable; this is a source-level audit of the known active renderer, not an exhaustive repository tree or binary mesh inspection. Verify existing generator scripts and GLB geometry before replacing anything.

The campaign and preview share the Babylon renderer. ShipModels imports scout.glb and dreadnought.glb via Vite URL imports, loads AssetContainers asynchronously, clones models under unit roots, replaces FactionAccent PBR materials with cached friendly/hostile variants, disables picking and disposes assets. Primitive fallback lengths are 1.48 and 3.78 world units; these are not measured GLB bounds. The loader currently relies on the glTF loader available through Inspector's peer dependencies; declare a matching direct dependency when extending it.

Cargo is built inline in recalc: a 1.34 x 0.68 pressure hull, three reinforcement rings, two docking collars and ports, longerons, two hatches, beacons and an open-bay detail. Open hatches rotate by +/-0.95 radians. Gold/cyan torus markers are separate presentation geometry. All four LootKind values currently collapse into the same capsule representation, grouped by visible cell with open state ORed across entries. Do not expose hidden contents or alter selection semantics when differentiating models.

Environment already has seeded thin-instanced belt rocks, procedural sky, starfield, star and planet/moon meshes. These are background, not collision geometry. Retain the existing approach. Combat effects, route lines, sensor areas, activity HUD and extraction zones are presentation primitives, not physical mesh backlog.

## Catalogue

Status: existing = renderer has dedicated representation; generic = shared or fallback representation; unverified = dedicated mesh not established by reviewed sources; future = no current gameplay requirement established. P0 improves current encounter readability; P1 exposes current fitting/combat; P2 improves presentation; P3 contingent on gameplay.

| ID | Asset | Status | Priority | Variants / acceptance |
|---|---|---|---|---|
| ship.scout | Scout | Existing GLB | P0 | Audit silhouette, heading, bounds and sockets; retain model |
| ship.dreadnaught | Dreadnaught | Existing GLB | P0 | Same; preserve canonical spelling in lookup |
| salvage.sealed | Pressure capsule | Existing procedural | P0 | Closed/open, retain hatch and beacon language |
| salvage.floating | Floating cargo | Generic | P0 | Compact crate/pallet, open/closed where applicable |
| salvage.military | Military cache | Generic | P0 | Armoured case, reinforced corners, open/closed |
| salvage.wreck.scout | Scout wreck | Generic | P0 | Derived hull fragments; use source hull only when known to player |
| salvage.wreck.dreadnaught | Dreadnaught wreck | Generic | P0 | Derived hull fragments; same visibility rule |
| salvage.wreck.generic | Unidentified wreck | Generic | P0 | Neutral debris silhouette when provenance unavailable |
| module.weapon | improved_weapon | Unverified | P1 | Recognisable weapon assembly |
| module.armour | reinforced_armour | Unverified | P1 | Segmented plates |
| module.sensor | advanced_sensors | Unverified | P1 | Antenna/radar assembly |
| module.cargo | cargo_expansion | Unverified | P1 | External cargo rack or pod |
| module.propulsion | improved_propulsion | Unverified | P1 | Engine assembly |
| weapon.pulse | Pulse laser emitter | Unverified | P1 | Muzzle socket aligned with existing combat event presentation |
| weapon.rail | Railgun | Unverified | P1 | Distinct barrel silhouette and muzzle |
| ship.engine | Main engine/nozzle | Unverified as separate mesh | P1 | Exhaust socket, emissive off/on |
| ship.thruster | Manoeuvring thruster | Unverified | P1 | Mirrored mounts; presentation only |
| ship.drive | Gravity-drive assembly | Unverified | P1 | Charge emissive state driven by observed activity |
| ship.damage | Damaged hull/module variants | Unverified | P1 | Only canonical known damage; no invented subsystem failures |
| cargo.credits | Credit cargo | Unverified | P2 | Small sealed valuables case; inventory preview optional |
| environment.rock | Background asteroid | Existing procedural | P2 | Seeded irregular silhouettes, thin instances |
| environment.debris | Non-interactive debris | Future | P2 | Reuse wreck kit; avoid confusion with salvage |
| environment.planet | Planet/moon | Existing procedural | Retain | Shader variations |
| environment.sky | Starfield/sky/star | Existing procedural | Retain | No GLB conversion |
| hangar.dock | Hangar display/docking cradle | Future | P3 | Reuse ship models; no new interaction assumed |
| station.trade | Trading station | Future | P3 | Modular docking hub |
| station.industrial | Refinery/shipyard | Future | P3 | Tanks, trusses, docks |
| ship.freighter | Industrial freighter | Future | P3 | Cargo racks and engine kit |
| ship.fighter | Fighter | Future | P3 | Distinct compact silhouette |
| ship.frigate | Frigate | Future | P3 | Distinct weapon-bearing silhouette |
| deployable.probe | Probe/satellite/beacon | Future | P3 | Shared sensor kit |
| deployable.mine | Mine | Future | P3 | Only if gameplay introduced |

## Proposed production pipeline

Use deterministic offline hard-surface generators, preferably extending any existing ship generator once located. For new complex meshes, evaluate pinned Blender headless Python against a lightweight direct GLB generator; select after a cargo pilot, not before. Keep simple dynamic geometry and celestial shaders in Babylon. No image-to-3D dependency.

Proposed layout: tools/assets/ for generator source, shared geometry/material helpers and pinned toolchain; www/assets/ for shipped GLBs (retain current ship paths); a versioned manifest for stable IDs, generator entry point, seed, parameters, output, dimensions, orientation, sockets, materials, variants, triangle/primitive counts and review status. Keep generated contact sheets as CI artifacts rather than shipping them. Record source/licence for any external inputs; default to original procedural geometry.

Shared kit: bevelled boxes, tapered hull sections, cylinders, collars, ribs, recessed panels, vents, pipes, trusses, hatches, nozzle bells, antennae and armour plates. Build functional silhouettes before surface detail. Use restrained industrial palette (light hull, dark structural frame, limited faction accent and emissive status); retain existing faction and salvage colours. Do not bake ownership or gameplay state into textures.

Contract: local origin at gameplay root; verify +Z forward and Y-up against ship-heading and imported GLB transforms before freezing convention. Preserve current world-space footprint and root heights (.35 ships, .78 cargo) unless explicitly reviewed. Named sockets for muzzle, exhaust, module mounts and docking; sockets must not affect simulation. Shared PBR materials, non-pickable visual children, no physics colliders unless gameplay later requires them. Rust remains authoritative for position, heading, fitting, damage, visibility and combat. Unknown contacts never instantiate identifiable models. Keep cell picking and overlays independent.

Provisional pilot budgets (not measured performance limits): cargo <= 2,000 triangles and 4 primitives; scout <= 5,000 and 6; dreadnaught <= 12,000 and 8; module <= 1,500 and 3. Count exported primitives, not just authoring objects. Measure draw calls, load time, memory and frame time on desktop and lite/mobile before adopting budgets; add LOD only if profiling warrants it. Share materials and geometry where possible; do not assume cloned meshes are hardware instances.

Proposed commands (not implemented): npm run assets:generate -- <id>; npm run assets:validate; npm run assets:preview. Pin generator/exporter versions and random seeds, use stable ordering and no timestamps; compare canonical geometry/material/transform hashes on regeneration, and byte hashes where exporter permits. Commit source, manifest and shipped outputs together. Validate GLB structure, finite coordinates/normals, indices, bounds, material names, socket transforms, budgets, missing outputs and stale generation. Render fixed top, three-quarter and side views at tactical scale, plus friendly/hostile and open/closed variants. Human review checks silhouette, clipping, colour readability and functional detail.

## Integration sequence

1. Inventory existing generator sources and measure current GLBs. Establish manifest and validation; preserve existing assets and fallback.
2. Extract capsule generator from experiment.ts, preserving its current dimensions, hatch states and colours. Produce sealed/open variants and preview sheet; compare against current game. Choose offline GLB or cached Babylon template based on pilot. Avoid rebuilding all geometry every recalc.
3. Add floating cargo, military cache and generic wreck. Use only observed LootView fields; retain cell grouping and deterministic representation for mixed loot. Test hidden/claimed loot, opening, pickup, jettison, wreck creation and multiple entries per cell.
4. Generalise ShipModels into scene-scoped asset cache only as needed; preserve asynchronous fallback, disposal and faction material behaviour. Test failed loads and scene teardown during loading. Add hull-derived wrecks only when provenance is available without leaking hidden state.
5. Generate module kit and sockets. Inspect campaign fitting data and observed enemy information before connecting visuals; do not infer fitted equipment from archetype. Keep combat events canonical and do not change weapon mechanics. Add damage variants only for states actually exposed.
6. Improve environmental variety after profiling. Defer stations, new hull roles and deployables until gameplay requires them.

Each batch should be a small PR with generator source, manifest changes, generated meshes, preview sheet and integration tests. Run existing Rust/typecheck/build and desktop/mobile campaign smoke checks for integration PRs, plus deterministic asset validation. Test tactical camera distances, reduced motion, lite mode, selection, visibility and playback. Keep control-scheme smoke tests independent of visual asset checks.

## Open decisions

Exact visual style, scale/socket conventions, generator backend, budgets and future asset families require review. No meshes or runtime changes are made by this documentation proposal. Existing GLB internals, generator locations, complete repository inventory and actual render performance remain unverified.
