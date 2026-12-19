# Occupancy experiment

Canonical physical envelopes are scout 1 × 1 and dreadnaught 2 × 1 world units
(length × width), centred on the anchor. One world unit is the original hex
circumradius (2.3 renderer scene units), independent of grid resolution.
Campaign occupancy is rasterised by positive-area overlap with hex cells using
exact integer separating-axis comparisons, then rotated into the canonical
heading. At the reference grid size, the scout still occupies one cell and the
dreadnaught still occupies the anchor and two longitudinal neighbours; touching
a cell edge alone does not occupy it. Legacy point-map simulations retain their
singleton footprints. The tactical model uses the same heading and physical
dimensions exposed by Rust, not the number of occupied cells.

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
