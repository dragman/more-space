# Occupancy experiment

Canonical campaign dreadnaughts occupy the anchor and its two longitudinal
neighbours, rotated into the canonical ship heading. Scouts and legacy point-map
simulations continue to use singleton footprints. The tactical model uses the
same heading and is scaled to fit its longitudinal row of cells.

Deployment reserves the union of each hull's possible turning poses against
the map and other deployed hulls, preventing fleets from starting in a
self-blocking formation. This changes the spacing of large hulls, not the
cell count or grid resolution.
Preplanned anchors which no longer fit are moved to the nearest legal anchor,
with a stable axial tie-break. Initial salvage is placed outside occupied hulls
and extraction-zone generation excludes every body cell.

The Rust occupancy module is authoritative for pathfinding, actual movement
and obstacle checks. Tactical occupancy overlays show the absolute footprint
for extended hulls, but only for friendly or identified visible contacts.
Hidden contacts do not enter route previews. Extended hull routes search
(anchor, heading) states; singleton formations retain anchor-only routing.
Each movement step first validates intermediate 60-degree pivot poses at the
source and then the translated destination. The resolver repeats these checks
against actual occupancy, including hidden contacts. A 180-degree turn has a
stable clockwise tie-break. Visual playback pivots extended hulls before
translation. No separate stationary pivot order or turning cost is introduced.

Sensor truth, weapon reach, salvage interactions and movement costs still use
anchor coordinates. Extraction eligibility now requires any occupied hull cell
to overlap a zone. The anchor's zone takes precedence, then canonical zone order.
Formation charge penalties still apply when a member has no overlap; moving
out of the chosen zone interrupts charge even if the ship returns that turn.
Zone size, mass and charging rates are unchanged. The pivot check uses discrete hex poses rather than exact continuous mesh
intersection. A finer grid and non-anchor sensor/weapon metrics remain separate
follow-ups.
