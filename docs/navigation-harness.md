# Native navigation harness

This is a diagnostic fixture runner, not a new pathfinder. It constructs small fixed
maps, calls the existing preview and movement resolver, and does not tick combat,
sensors, loot, extraction charging or the campaign economy. All gameplay code
outside the native-only module is unchanged.

```sh
cargo run --release --bin playtest -- navigation --scenario crossing --seed 0
cargo run --release --bin playtest -- navigation --suite --seeds 12 > traces.jsonl
```

Scenarios: open mixed hulls; mixed initial headings; narrow wall gap; crossing
formations; footprint overlap with an extraction cell; fully blocked wall; hidden
contact on a turning path. Seeds rotate the entire fixture in six directions;
higher seeds also vary the mixed-heading fixture. These are controlled variants,
not random campaign maps. The default cap is 12 turns; three consecutive idle
turns across all unfinished groups count as a deadlock and end the case.

Metrics: arrival turn, groups reaching their target, steps, longest idle run,
off-heading steps (relative to the preview's anchor travel direction), occupied-cell
collisions or out-of-bounds cells, deformation (pairwise squared world spacing),
and event replay inconsistencies. The safety checks sample initial and atomic
resolved movement poses, not continuous swept geometry. Canonical resolver
clearance remains responsible for intermediate rotations. The extraction fixture
stops on canonical group-zone eligibility, without evaluating charging.

The workflow verifies byte-for-byte deterministic traces, grades clear and
deliberately blocked cases, and publishes all results, including unresolved
narrow/crossing/mixed-heading cases as diagnostic metrics rather than hiding them.
Open scripts/navigation-replay.html locally (or the copy in the CI artifact) and
load traces.jsonl. No server or Babylon required. Inspect each resolved atomic
step, heading, occupied cells, target and preview route. Preview paths are from the
start of that turn. The harness intentionally does not claim a particular blocker
caused a rejected transition; the resolver does not expose that reason yet.

To compare a replacement navigation implementation, bring this harness onto its
branch and run the same seeds and scenario definitions with the same turn cap.
Keep the traces pinned to their commit, and compare the per-scenario summary,
not campaign economy results. PR #79 is the first baseline; PR #80 remains a
separate prototype.
