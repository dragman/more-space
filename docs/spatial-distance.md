# Spatial distance groundwork

The reference distance is the centre-to-centre spacing of the original tactical
hex grid. Movement budgets, attack ranges, sensor ranges and equipment bonuses
retain their existing numerical values and wire fields, expressed in this unit.
The current cell spacing is exactly one reference distance (60 integer ticks).

- Coordinates, grid radius, occupancy, adjacency, salvage reach and route step
  lists remain cell-topological quantities.
- A* uses integer ticks for both edge cost and heuristic. Execution converts a
  formation's minimum movement budget to whole adjacent steps, rounding down.
- Combat retains the hex travel metric; campaign sensor coverage retains the
  circular Euclidean metric. Legacy sensor fixtures retain the travel metric.
  Detection falloff continues in reference units.
- The presentation's coordinate mapping and range-to-world conversion are in
  `www/spatial.ts`, mirroring the scale in `src/hex.rs`. Babylon's original
  reference hex circumradius is unchanged (2.3 world units).

Do not change the cell spacing alone to enable subdivision. Map extents,
placement, footprint/occupancy rules, remaining topology-based AI heuristics,
salvage and extraction geometry, playback timing, and rendering need separately
reviewed migration. The protocol remains unchanged in this groundwork PR.
