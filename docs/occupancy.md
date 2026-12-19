# Occupancy groundwork

A unit has an anchor coordinate and a fixed set of relative occupied cells.
Production hulls still use one occupied cell; multi-cell fixtures exercise the
same movement code without changing live deployment balance.

The common Rust occupancy module provides physical cells, rigid formation
translation, bounds and obstacle checks. Route previews receive only known
obstacles, rival AI retains its knowledge-limited policy, and execution checks
actual obstacles before atomically committing a formation step. A visible
contact's known fixed footprint is treated as one identified hull. Hidden
contacts remain excluded from previews. Existing salvage obstacles remain
single cells.

Anchor-based sensor truth, weapon reach, salvage interactions, evacuation
semantics, movement events and the public wire format are unchanged. This is
not yet a multi-cell game mode: production footprints, deployment placement of
larger hulls, visibility of partial hulls, rendering/debug overlays, contact
geometry, rotation and swept collision rules need further work. The transition
to a finer grid remains independent.
