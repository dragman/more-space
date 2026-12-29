//! Canonical deployment geography. Location identity is independent of encounter
//! generation; the latter controls tactical geometry and loot.
use super::sim::CellRef;
use super::system::{OrbitalKind, UniverseGenerator};
use crate::hex::CubeCoord;
use rand::{seq::SliceRandom, SeedableRng};
use rand_chacha::ChaCha8Rng;
use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum EnvironmentKind {
    Deep,
    Orbit,
    Belt,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct DeploymentEnvironment {
    pub location_id: String,
    pub galaxy_seed: String,
    pub system_id: u32,
    pub body_id: Option<u32>,
    pub kind: EnvironmentKind,
    pub location: String,
    pub star_name: String,
    pub planet_name: Option<String>,
    pub moon_name: Option<String>,
}

impl DeploymentEnvironment {
    pub fn for_encounter(galaxy_seed: u64, encounter_seed: u64) -> Self {
        let universe = UniverseGenerator::new(galaxy_seed).generate();
        let system = &universe.systems[(encounter_seed % universe.systems.len() as u64) as usize];
        let planet = system.orbitals.iter().find(|b| matches!(b.kind, OrbitalKind::Planetoid));
        let belt = system.orbitals.iter().find(|b| matches!(b.kind, OrbitalKind::AsteroidBelt));
        let mut locations = vec![(EnvironmentKind::Deep, None)];
        if let Some(body) = planet { locations.push((EnvironmentKind::Orbit, Some(body))); }
        if let Some(body) = belt { locations.push((EnvironmentKind::Belt, Some(body))); }
        let (kind, body) = locations[(encounter_seed % locations.len() as u64) as usize];
        let body_id = body.map(|b| b.id);
        let location_id = format!("v1:{}:{}:{}", galaxy_seed, system.id,
            body_id.map_or_else(|| "deep".to_string(), |id| id.to_string()));
        Self {
            location_id, galaxy_seed: galaxy_seed.to_string(), system_id: system.id, body_id, kind,
            location: body.map_or_else(|| "Outer system".to_string(), |b| b.name.clone()),
            star_name: system.stars[0].name.clone(),
            planet_name: planet.map(|b| b.name.clone()),
            moon_name: planet.and_then(|b| b.moons.first()).map(|m| m.name.clone()),
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ExtractionZone {
    pub id: u32,
    pub cells: Vec<CellRef>,
}

fn distance(a: CubeCoord, b: CubeCoord) -> u32 {
    CubeCoord::new(a.x-b.x, a.y-b.y, a.z-b.z).distance_from_origin()
}

fn eligible(kind: EnvironmentKind, radius: u32, cell: CubeCoord) -> bool {
    match kind {
        // The orbit presentation places the primary body towards negative q/r.
        // Reserve the far-facing perimeter; this is a directional proxy, not
        // a gravitational field calculation.
        EnvironmentKind::Orbit => cell.distance_from_origin() == radius
            && cell.x + cell.z >= radius as i32 / 3,
        _ => true,
    }
}

/// Grow compact disjoint zones from shuffled candidates, independently of the
/// combat RNG. Deep space includes a nearby escape opportunity at an existing
/// perimeter candidate, followed by scattered interior clusters.
pub(crate) fn generate_zones(
    kind: EnvironmentKind, seed: u64, radius: u32, desired: usize,
    cells: &[CubeCoord], blocked: &[CubeCoord], preferred: Option<CubeCoord>,
) -> Vec<Vec<CubeCoord>> {
    if desired == 0 { return Vec::new(); }
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xE5CA_9E01_31ED_0001);
    let mut candidates: Vec<_> = cells.iter().copied()
        .filter(|&c| eligible(kind, radius, c) && !blocked.contains(&c)).collect();
    candidates.shuffle(&mut rng);
    let mut anchors = candidates.clone();
    if kind != EnvironmentKind::Orbit {
        // Leave room for genuinely interior sites rather than edge-only pockets.
        anchors.retain(|c| c.distance_from_origin() <= radius.saturating_sub(2));
        candidates.sort_by_key(|c| c.distance_from_origin() > radius.saturating_sub(1));
        if let Some(c) = preferred.filter(|c| candidates.contains(c)) {
            anchors.insert(0, c);
        }
    }
    let mut zones: Vec<Vec<CubeCoord>> = Vec::new();
    for anchor in anchors {
        if zones.len() >= desired { break; }
        let separated = |c: CubeCoord| zones.iter().flatten().all(|&p| distance(c,p) > 1);
        if !separated(anchor) { continue; }
        let mut zone = vec![anchor];
        // Only grow through adjacent eligible cells, with a bounded footprint.
        let target_size = if Some(anchor)==preferred {4} else {
            match kind { EnvironmentKind::Orbit => 3 + (seed.wrapping_add(zones.len() as u64)%3) as usize,
                _ => 4 + (seed.wrapping_add(zones.len() as u64)%4) as usize }
        };
        while zone.len() < target_size {
            let next = candidates.iter().copied().filter(|&c| {
                !zone.contains(&c) && separated(c)
                    && (kind == EnvironmentKind::Orbit || Some(anchor)==preferred || c.distance_from_origin()<radius)
                    && distance(c,anchor) <= 2
                    && zone.iter().any(|&p| distance(c,p) == 1)
            }).min_by_key(|&c| distance(c,anchor));
            match next { Some(c) => zone.push(c), None => break }
        }
        if zone.len() >= 3 { zones.push(zone); }
    }
    zones
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::HexGrid;

    #[test]
    fn zero_requested_zones_produces_no_extraction() {
        let radius = 14;
        let cells: Vec<_> = HexGrid::new(radius).cell_positions().into_iter().map(|p| p.coord).collect();
        for seed in 0..12 {
            let environment = DeploymentEnvironment::for_encounter(42, seed);
            assert!(generate_zones(environment.kind, seed, radius, 0, &cells, &[], None).is_empty());
        }
    }

    #[test]
    fn geography_is_repeatable_connected_and_disjoint() {
        for seed in 0..64 {
            let environment = DeploymentEnvironment::for_encounter(42, seed);
            let repeated = DeploymentEnvironment::for_encounter(42, seed+12);
            assert_eq!(environment, repeated);
            let radius = 14 + (seed % 7) as u32;
            let cells: Vec<_> = HexGrid::new(radius).cell_positions().into_iter().map(|p| p.coord).collect();
            let blocked = vec![CubeCoord::new(0,0,0), CubeCoord::new(1,-1,0)];
            let zones = generate_zones(environment.kind, seed, radius, 4, &cells, &blocked, None);
            assert_eq!(zones, generate_zones(environment.kind, seed, radius, 4, &cells, &blocked, None));
            assert!(zones.len() >= 3);
            for (index, zone) in zones.iter().enumerate() {
                assert!((3..=7).contains(&zone.len()));
                for (i,&cell) in zone.iter().enumerate() {
                    assert!(eligible(environment.kind,radius,cell));
                    assert!(!blocked.contains(&cell));
                    assert!(!zone[..i].contains(&cell));
                    if i > 0 { assert!(zone[..i].iter().any(|&p| distance(p,cell)==1)); }
                    assert!(zones[..index].iter().flatten().all(|&p| distance(p,cell)>1));
                }
            }
            if environment.kind != EnvironmentKind::Orbit {
                assert!(zones.iter().flatten().all(|c| c.distance_from_origin() < radius));
            }
        }
    }
}
