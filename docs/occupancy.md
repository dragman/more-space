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

Sensor truth, weapon reach, salvage interactions and movement costs still use
anchor coordinates. Extraction eligibility now requires any occupied hull cell
to overlap a zone. The anchor's zone takes precedence, then canonical zone order.
Formation charge penalties still apply when a member has no overlap; moving
out of the chosen zone interrupts charge even if the ship returns that turn.
Zone size, mass and charging rates are unchanged. Swept collision checks,
heading-based rotation, model scaling and a finer grid remain separate follow-ups.
