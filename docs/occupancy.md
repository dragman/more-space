# Occupancy experiment

Canonical campaign dreadnaughts now occupy three cells along a fixed grid axis:
the anchor and its two axial neighbours (q−1 and q+1, with r unchanged).
Scouts and legacy point-map simulations continue to use singleton footprints.
The ship model and movement heading have not changed: the footprint does not
rotate with the visual heading in this experiment.

Deployment validates every occupied cell against the map and existing hulls.
Preplanned anchors which no longer fit are moved to the nearest legal anchor,
with a stable axial tie-break. Initial salvage is placed outside occupied hulls
and extraction-zone generation excludes every body cell.

The Rust occupancy module is authoritative for pathfinding, actual movement
and obstacle checks. Tactical occupancy overlays show the absolute footprint
for extended hulls, but only for friendly or identified visible contacts.
Hidden contacts do not enter route previews.

Sensor truth, weapon reach, salvage interactions, evacuation eligibility and
movement costs still use anchor coordinates. In particular, charging does not
require the entire hull to be in the extraction zone. This is intentional:
full-body contact and extraction rules, swept collision checks, heading-based
rotation, model scaling and a finer grid are separate follow-ups.
