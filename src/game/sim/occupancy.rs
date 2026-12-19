//! Physical occupancy is independent of anchor-based range and order semantics.
//! Footprints are fixed in grid orientation for now.
use super::{AiArchetype, CubeCoord, Grid, SimState, TeamId, Unit};
use std::collections::HashSet;

fn offset(p: CubeCoord, origin: CubeCoord) -> CubeCoord {
    CubeCoord::new(p.x - origin.x, p.y - origin.y, p.z - origin.z)
}

fn add(p: CubeCoord, delta: CubeCoord) -> CubeCoord {
    CubeCoord::new(p.x + delta.x, p.y + delta.y, p.z + delta.z)
}

#[derive(Debug, Clone)]
pub(super) struct Footprint {
    offsets: Vec<CubeCoord>,
}

impl Default for Footprint {
    fn default() -> Self {
        Self { offsets: vec![CubeCoord::new(0, 0, 0)] }
    }
}

impl Footprint {
    // Require the anchor and prohibit duplicate cells in fixed hull geometry.
    pub(super) fn from_offsets(offsets: Vec<CubeCoord>) -> Option<Self> {
        let origin = CubeCoord::new(0, 0, 0);
        if !offsets.contains(&origin) ||
            offsets.iter().copied().collect::<HashSet<_>>().len() != offsets.len() {
            return None;
        }
        Some(Self { offsets })
    }

    /// Experimental campaign hull: three cells along a fixed grid axis.
    /// Heading still describes movement; it does not rotate this footprint.
    pub(super) fn for_campaign_hull(archetype: AiArchetype) -> Self {
        match archetype {
            AiArchetype::Scout => Self::default(),
            AiArchetype::Dreadnaught => Self::from_offsets(vec![
                CubeCoord::new(0, 0, 0),
                CubeCoord::new(-1, 1, 0),
                CubeCoord::new(1, -1, 0),
            ]).expect("valid fixed dreadnaught footprint"),
        }
    }

    pub(super) fn fits(&self, grid: &Grid, anchor: CubeCoord, blocked: &HashSet<CubeCoord>) -> bool {
        cells_fit(grid, self.cells_at(anchor), blocked)
    }

    pub(super) fn is_extended(&self) -> bool {
        self.offsets.len() > 1
    }

    pub(super) fn cells_at(&self, anchor: CubeCoord) -> impl Iterator<Item = CubeCoord> + '_ {
        self.offsets.iter().map(move |&delta| add(anchor, delta))
    }
}

impl Unit {
    pub(super) fn occupied_cells(&self) -> impl Iterator<Item = CubeCoord> + '_ {
        self.footprint.cells_at(self.pos)
    }

    pub(super) fn occupies(&self, cell: CubeCoord) -> bool {
        self.occupied_cells().any(|p| p == cell)
    }
}

/// Collect a rigid formation's occupied cells relative to its anchor. Translation
/// preserves their relative geometry; an overlapping footprint is invalid.
pub(super) struct FormationFootprint {
    offsets: Vec<CubeCoord>,
    disjoint: bool,
}

impl FormationFootprint {
    pub(super) fn new<'a>(origin: CubeCoord, members: impl IntoIterator<Item = &'a Unit>) -> Self {
        let offsets: Vec<_> = members.into_iter()
            .flat_map(Unit::occupied_cells)
            .map(|p| offset(p, origin))
            .collect();
        let disjoint = offsets.iter().copied().collect::<HashSet<_>>().len() == offsets.len();
        Self { offsets, disjoint }
    }

    pub(super) fn cells_at(&self, anchor: CubeCoord) -> impl Iterator<Item = CubeCoord> + '_ {
        self.offsets.iter().map(move |&delta| add(anchor, delta))
    }

    pub(super) fn fits(&self, grid: &Grid, anchor: CubeCoord, blocked: &HashSet<CubeCoord>) -> bool {
        self.disjoint && cells_fit(grid, self.cells_at(anchor), blocked)
    }
}

fn cells_fit(grid: &Grid, mut cells: impl Iterator<Item = CubeCoord>, blocked: &HashSet<CubeCoord>) -> bool {
    cells.all(|cell| grid.in_bounds(&cell) && !blocked.contains(&cell))
}

/// Obstacle knowledge differs deliberately between execution, route preview,
/// and legacy rival policy. Visible contacts reveal their known fixed footprint.
#[derive(Clone, Copy)]
pub(super) enum BlockerKnowledge {
    Actual,
    Preview(TeamId),
    FleetAi(TeamId),
}

impl SimState {
    pub(super) fn movement_blockers(&self, excluded: &[u32], knowledge: BlockerKnowledge) -> HashSet<CubeCoord> {
        let visible = |team, pos| self.is_directly_visible(team, pos);
        let mut blocked: HashSet<_> = self.units.iter()
            .filter(|u| u.hp > 0 && !excluded.contains(&u.id))
            .filter(|u| match knowledge {
                BlockerKnowledge::Actual => true,
                BlockerKnowledge::Preview(team) => u.team_id == team || visible(team, u.pos),
                BlockerKnowledge::FleetAi(team) => u.team_id != team && visible(team, u.pos),
            })
            .flat_map(Unit::occupied_cells)
            .collect();

        // Campaign salvage physically blocks movement. Preserve the legacy
        // rival policy's avoidance of visible loot even in point-map fixtures.
        if self.environment.is_some() || matches!(knowledge, BlockerKnowledge::FleetAi(_)) {
            blocked.extend(self.loot.iter().filter(|l| !l.claimed).filter(|l| match knowledge {
                BlockerKnowledge::Actual => true,
                BlockerKnowledge::Preview(team) | BlockerKnowledge::FleetAi(team) => visible(team, l.pos),
            }).map(|l| l.pos));
        }
        blocked
    }
}
