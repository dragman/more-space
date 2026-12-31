use serde::{Deserialize, Serialize};
use super::sim::AiArchetype;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Slot { Weapon, Defence, Sensors, Cargo, Propulsion }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum ModuleKind { ImprovedWeapon, ReinforcedArmour, AdvancedSensors, CargoExpansion, ImprovedPropulsion, StockWeapon, StockEngine }

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct WeaponStatistics {
    pub shots_per_turn: u32,
    pub optimal_accuracy: f64,
    pub optimal_range: f64,
    pub maximum_range: f64,
}

impl WeaponStatistics {
    pub fn accuracy_at(self, distance: f64) -> f64 {
        if distance > self.maximum_range { return 0.0; }
        if distance <= self.optimal_range { return self.optimal_accuracy; }
        self.optimal_accuracy * (self.maximum_range - distance)
            / (self.maximum_range - self.optimal_range)
    }
}

const STOCK_WEAPON_STATS: WeaponStatistics = WeaponStatistics {
    shots_per_turn: 4, optimal_accuracy: 0.80, optimal_range: 4.0, maximum_range: 7.0,
};
const IMPROVED_WEAPON_STATS: WeaponStatistics = WeaponStatistics {
    shots_per_turn: 1, optimal_accuracy: 0.70, optimal_range: 7.0, maximum_range: 12.0,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Rarity { Common, Epic }

#[derive(Debug, Clone, Copy, Serialize)]
pub struct ModuleDefinition {
    pub kind: ModuleKind,
    pub rarity: Rarity,
    pub slot: Slot,
    pub price: u64,
    pub asset_key: &'static str,
    pub damage: i32,
    pub hp: i32,
    pub scan: u32,
    pub cargo: u32,
    pub mass: u32,
    pub thrust: u32,
    pub firing_arc_degrees: Option<u16>,
    pub weapon_statistics: Option<WeaponStatistics>,
}

pub const CATALOGUE: [ModuleDefinition; 7] = [
    ModuleDefinition { kind: ModuleKind::StockWeapon, rarity: Rarity::Common, slot: Slot::Weapon, price: 20, asset_key: "weapon/improved", damage: 1, hp: 0, scan: 0, cargo: 0, mass: 1, thrust: 0, firing_arc_degrees: Some(120), weapon_statistics: Some(STOCK_WEAPON_STATS) },
    ModuleDefinition { kind: ModuleKind::StockEngine, rarity: Rarity::Common, slot: Slot::Propulsion, price: 20, asset_key: "propulsion/improved", damage: 0, hp: 0, scan: 0, cargo: 0, mass: 1, thrust: 50, firing_arc_degrees: None, weapon_statistics: None },
    ModuleDefinition { kind: ModuleKind::ImprovedWeapon, rarity: Rarity::Epic, slot: Slot::Weapon, price: 80, asset_key: "weapon/improved", damage: 6, hp: 0, scan: 0, cargo: 0, mass: 1, thrust: 0, firing_arc_degrees: Some(60), weapon_statistics: Some(IMPROVED_WEAPON_STATS) },
    ModuleDefinition { kind: ModuleKind::ReinforcedArmour, rarity: Rarity::Common, slot: Slot::Defence, price: 60, asset_key: "defence/reinforced", damage: 0, hp: 8, scan: 0, cargo: 0, mass: 1, thrust: 0, firing_arc_degrees: None, weapon_statistics: None },
    ModuleDefinition { kind: ModuleKind::AdvancedSensors, rarity: Rarity::Common, slot: Slot::Sensors, price: 60, asset_key: "sensors/advanced", damage: 0, hp: 0, scan: 2, cargo: 0, mass: 1, thrust: 0, firing_arc_degrees: None, weapon_statistics: None },
    ModuleDefinition { kind: ModuleKind::CargoExpansion, rarity: Rarity::Common, slot: Slot::Cargo, price: 40, asset_key: "cargo/expanded", damage: 0, hp: 0, scan: 0, cargo: 2, mass: 1, thrust: 0, firing_arc_degrees: None, weapon_statistics: None },
    ModuleDefinition { kind: ModuleKind::ImprovedPropulsion, rarity: Rarity::Epic, slot: Slot::Propulsion, price: 100, asset_key: "propulsion/improved", damage: 0, hp: 0, scan: 0, cargo: 0, mass: 1, thrust: 100, firing_arc_degrees: None, weapon_statistics: None },
];

impl Hardpoint {
    pub fn stock_kind(&self) -> Option<ModuleKind> {
        self.stock_component.and_then(|_| match self.slot {
            Slot::Weapon => Some(ModuleKind::StockWeapon),
            Slot::Propulsion => Some(ModuleKind::StockEngine),
            _ => None,
        })
    }
}

impl ModuleKind {
    pub fn is_stock(self) -> bool {
        matches!(self, Self::StockWeapon | Self::StockEngine)
    }

    pub fn definition(self) -> &'static ModuleDefinition {
        CATALOGUE.iter().find(|m| m.kind == self).expect("catalogue covers every kind")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OwnedModule { pub id: u32, pub kind: ModuleKind, pub integrity: u8 }

impl OwnedModule {
    pub fn value(&self) -> u64 { self.kind.definition().price }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ModuleCargo {
    pub kind: ModuleKind,
    pub integrity: u8,
    // Existing player-owned module, if salvaged from a player wreck.
    pub owned_id: Option<u32>,
}

impl ModuleCargo {
    pub fn value(self) -> u64 {
        self.kind.definition().price
    }
}

#[derive(Debug, Clone)]
pub(crate) struct DeploymentShip {
    pub archetype: AiArchetype,
    pub hp: i32,
    pub modules: std::collections::BTreeMap<String, OwnedModule>,
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Bonuses {
    pub damage: i32, pub hp: i32, pub scan: u32, pub cargo: u32,
}

pub(crate) fn bonuses<'a>(modules: impl Iterator<Item = &'a OwnedModule>) -> Bonuses {
    let mut b = Bonuses::default();
    for module in modules {
        let d = module.kind.definition();
        b.damage += d.damage; b.hp += d.hp; b.scan += d.scan;
        b.cargo += d.cargo;
    }
    b
}


pub(crate) fn hull_mass(hull: AiArchetype) -> u32 {
    match hull {
        AiArchetype::Scout => 18,
        AiArchetype::Dreadnaught => 98,
        AiArchetype::Capital => 300,
    }
}

/// Normalised mass and thrust; integral propulsion belongs to the bare hull.
pub(crate) fn movement_range(hull: AiArchetype, modules: impl Iterator<Item = ModuleKind>) -> u32 {
    let mut mass = hull_mass(hull);
    let mut thrust = match hull {
        AiArchetype::Scout => 40,
        AiArchetype::Dreadnaught => 0,
        AiArchetype::Capital => 300,
    };
    for kind in modules {
        let d = kind.definition();
        mass += d.mass;
        thrust += d.thrust;
    }
    // Scale before rounding so partially powered hulls retain usable mobility.
    (3 * thrust) / mass
}

// Named mounts are the sole fitting topology. Stock component metadata
// identifies authored geometry; occupancy is owned by the campaign.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Hardpoint {
    pub key: &'static str,
    pub slot: Slot,
    pub stock_component: Option<&'static str>,
    // Hull-local yaw: zero forwards, positive towards local positive X.
    pub firing_yaw_degrees: Option<i16>,
}

const DEFENCE: Hardpoint = Hardpoint { key: "defence_core", slot: Slot::Defence, stock_component: None, firing_yaw_degrees: None };
const SENSORS: Hardpoint = Hardpoint { key: "sensor_mast", slot: Slot::Sensors, stock_component: None, firing_yaw_degrees: None };
const CARGO: Hardpoint = Hardpoint { key: "cargo_bay", slot: Slot::Cargo, stock_component: None, firing_yaw_degrees: None };
const CAPITAL_HARDPOINTS: [Hardpoint; 3] = [DEFENCE, SENSORS, CARGO];

const SCOUT_HARDPOINTS: [Hardpoint; 5] = [
    Hardpoint { key: "weapon-negative-x", slot: Slot::Weapon, stock_component: Some("equipment-negative-x"), firing_yaw_degrees: Some(0) },
    Hardpoint { key: "weapon-positive-x", slot: Slot::Weapon, stock_component: Some("equipment-positive-x"), firing_yaw_degrees: Some(0) },
    DEFENCE, SENSORS, CARGO,
];
const DREADNAUGHT_HARDPOINTS: [Hardpoint; 9] = [
    Hardpoint { key: "engine-negative-x", slot: Slot::Propulsion, stock_component: Some("engine-negative-x"), firing_yaw_degrees: None },
    Hardpoint { key: "engine-positive-x", slot: Slot::Propulsion, stock_component: Some("engine-positive-x"), firing_yaw_degrees: None },
    Hardpoint { key: "dorsal-positive-x", slot: Slot::Weapon, stock_component: None, firing_yaw_degrees: Some(-90) },
    Hardpoint { key: "dorsal-negative-x", slot: Slot::Weapon, stock_component: None, firing_yaw_degrees: Some(90) },
    Hardpoint { key: "forward-positive-x", slot: Slot::Weapon, stock_component: None, firing_yaw_degrees: Some(-90) },
    Hardpoint { key: "forward-negative-x", slot: Slot::Weapon, stock_component: None, firing_yaw_degrees: Some(90) },
    DEFENCE, SENSORS, CARGO,
];

pub fn hardpoints(hull: AiArchetype) -> &'static [Hardpoint] {
    match hull {
        AiArchetype::Scout => &SCOUT_HARDPOINTS,
        AiArchetype::Dreadnaught => &DREADNAUGHT_HARDPOINTS,
        AiArchetype::Capital => &CAPITAL_HARDPOINTS,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct FittedWeapon {
    pub kind: ModuleKind,
    pub socket: &'static str,
    pub yaw_degrees: i16,
    pub arc_degrees: u16,
    pub damage: i32,
    pub statistics: WeaponStatistics,
}

impl FittedWeapon {
    fn damage_at_accuracy(self, accuracy: f64) -> f64 {
        accuracy * f64::from(self.damage) * f64::from(self.statistics.shots_per_turn)
    }

    pub(crate) fn radial_damage_profile(self) -> [(f64, f64); 3] {
        [0.0, self.statistics.optimal_range, self.statistics.maximum_range]
            .map(|range| (range, self.damage_at_accuracy(self.statistics.accuracy_at(range))))
    }

    /// Hit probability at a target cell, using the existing weapon travel metric.
    /// The firing origin is the ship anchor until socket offsets are modelled.
    pub(crate) fn target_accuracy(
        self, origin: &crate::hex::CubeCoord, heading: super::sim::HexHeading,
        target: &crate::hex::CubeCoord,
    ) -> f64 {
        let distance = crate::hex::travel_distance(origin, target);
        let accuracy = self.statistics.accuracy_at(distance);
        if accuracy <= 0.0 || self.damage <= 0 || self.statistics.shots_per_turn == 0 {
            return 0.0;
        }
        let (q0, r0) = origin.axial();
        let (q1, r1) = target.axial();
        let q = f64::from(q1) - f64::from(q0);
        let r = f64::from(r1) - f64::from(r0);
        if q == 0.0 && r == 0.0 { return accuracy; }
        // Pointy-top world bearing, clockwise from +Z, matching ship-heading.ts.
        let bearing = hex_bearing(q, r);
        let index = super::sim::HexHeading::ALL.iter().position(|&h| h == heading).unwrap();
        let yaw = 30.0 + index as f64 * 60.0 + f64::from(self.yaw_degrees);
        let delta = (bearing - yaw + 180.0).rem_euclid(360.0) - 180.0;
        if delta.abs() <= f64::from(self.arc_degrees) * 0.5 + 1e-9 {
            accuracy
        } else { 0.0 }
    }

    pub(crate) fn expected_damage(
        self, origin: &crate::hex::CubeCoord, heading: super::sim::HexHeading,
        target: &crate::hex::CubeCoord,
    ) -> f64 {
        self.damage_at_accuracy(self.target_accuracy(origin, heading, target))
    }
}

// Cache the canonical bearing for offsets within current weapon reach.
const BEARING_RADIUS: i32 = 12;
const BEARING_SIDE: usize = (2 * BEARING_RADIUS + 1) as usize;

fn calculate_bearing(q: f64, r: f64) -> f64 {
    (q + r * 0.5).atan2(r * 3.0_f64.sqrt() * 0.5).to_degrees()
}

fn hex_bearing(q: f64, r: f64) -> f64 {
    static BEARINGS: std::sync::OnceLock<[[f64; BEARING_SIDE]; BEARING_SIDE]> = std::sync::OnceLock::new();
    let radius = f64::from(BEARING_RADIUS);
    if q.abs() > radius || r.abs() > radius {
        return calculate_bearing(q, r);
    }
    let table = BEARINGS.get_or_init(|| {
        std::array::from_fn(|i| std::array::from_fn(|j| {
            calculate_bearing((i as i32 - BEARING_RADIUS) as f64, (j as i32 - BEARING_RADIUS) as f64)
        }))
    });
    table[(q as i32 + BEARING_RADIUS) as usize][(r as i32 + BEARING_RADIUS) as usize]
}

pub(crate) fn fitted_weapons<'a>(
    hull: AiArchetype,
    modules: impl Iterator<Item = (&'a str, ModuleKind)> + 'a,
) -> impl Iterator<Item = FittedWeapon> + 'a {
    modules.filter_map(move |(key, kind)| {
        let point = hardpoints(hull).iter().find(|p| p.key == key && p.slot == Slot::Weapon)?;
        let definition = kind.definition();
        if definition.slot != Slot::Weapon { return None; }
        Some(FittedWeapon {
            kind,
            socket: point.key,
            yaw_degrees: point.firing_yaw_degrees?,
            arc_degrees: definition.firing_arc_degrees?,
            damage: definition.damage,
            statistics: definition.weapon_statistics?,
        })
    })
}

pub fn supports_slot(hull: AiArchetype, slot: Slot) -> bool {
    hardpoints(hull).iter().any(|point| point.slot == slot)
}

#[cfg(test)]
mod physical_tests {
    use super::*;
    #[test]
    fn cached_bearings_match_canonical_formula() {
        for q in -15..=15 {
            for r in -15..=15 {
                let (q,r) = (f64::from(q), f64::from(r));
                assert_eq!(hex_bearing(q,r).to_bits(), calculate_bearing(q,r).to_bits());
            }
        }
    }
    #[test]
    fn weapon_effectiveness_rotates_and_respects_broadsides() {
        use crate::hex::CubeCoord;
        use super::super::sim::HexHeading;
        let origin = CubeCoord::new(0,0,0);
        let directions = [(0,1),(1,0),(1,-1),(0,-1),(-1,0),(-1,1)];
        let scout = fitted_weapons(AiArchetype::Scout,
            [("weapon-positive-x", ModuleKind::StockWeapon)].into_iter()).next().unwrap();
        for (i, heading) in HexHeading::ALL.into_iter().enumerate() {
            for (j, (q,r)) in directions.into_iter().enumerate() {
                let target = CubeCoord::new(q,-q-r,r);
                let expected = if matches!((j+6-i)%6, 0|1|5) { 0.8 } else { 0.0 };
                assert_eq!(scout.target_accuracy(&origin,heading,&target), expected);
            }
        }
        let broadside = fitted_weapons(AiArchetype::Dreadnaught,
            [("dorsal-negative-x", ModuleKind::StockWeapon)].into_iter()).next().unwrap();
        assert_eq!(broadside.target_accuracy(&origin,HexHeading::East,&CubeCoord::new(0,1,-1)), 0.8);
        assert_eq!(broadside.target_accuracy(&origin,HexHeading::East,&CubeCoord::new(0,-1,1)), 0.0);
        assert_eq!(scout.expected_damage(&origin,HexHeading::East,&CubeCoord::new(2,-2,0)), 3.2);
        assert_eq!(scout.expected_damage(&origin,HexHeading::East,&CubeCoord::new(7,-7,0)), 0.0);
    }

    #[test]
    fn radial_profile_matches_canonical_damage() {
        use crate::hex::CubeCoord;
        use super::super::sim::HexHeading;
        let origin = CubeCoord::new(0,0,0);
        for kind in [ModuleKind::StockWeapon, ModuleKind::ImprovedWeapon] {
            let weapon = fitted_weapons(AiArchetype::Scout,
                [("weapon-positive-x", kind)].into_iter()).next().unwrap();
            for (range, damage) in weapon.radial_damage_profile() {
                let q = range as i32;
                assert_eq!(damage, weapon.expected_damage(&origin, HexHeading::East, &CubeCoord::new(q,-q,0)));
            }
        }
    }

    #[test]
    fn weapon_accuracy_falls_off_with_distance() {
        let profile = STOCK_WEAPON_STATS;
        for (distance, expected) in [(0.0, 0.8), (4.0, 0.8), (5.5, 0.4), (7.0, 0.0), (8.0, 0.0)] {
            assert!((profile.accuracy_at(distance) - expected).abs() < 1e-12);
        }
        let flat = WeaponStatistics { maximum_range: 4.0, ..profile };
        assert_eq!(flat.accuracy_at(4.0), 0.8);
        assert_eq!(flat.accuracy_at(4.1), 0.0);
        for module in CATALOGUE {
            assert_eq!(module.weapon_statistics.is_some(), module.slot == Slot::Weapon);
        }
    }

    #[test]
    fn fitted_weapons_respect_occupied_weapon_sockets() {
        let modules = [
            ("dorsal-positive-x", ModuleKind::StockWeapon),
            ("forward-negative-x", ModuleKind::ImprovedWeapon),
            ("engine-positive-x", ModuleKind::StockEngine),
            ("missing", ModuleKind::StockWeapon),
        ];
        let weapons: Vec<_> = fitted_weapons(AiArchetype::Dreadnaught, modules.into_iter()).collect();
        assert_eq!(weapons.len(), 2);
        assert_eq!(weapons[0].yaw_degrees, -90);
        assert_eq!(weapons[1].yaw_degrees, 90);
        assert_eq!((weapons[0].arc_degrees,weapons[0].damage),(120,1));
        assert_eq!((weapons[1].arc_degrees,weapons[1].damage),(60,6));
        assert_eq!(fitted_weapons(AiArchetype::Scout, std::iter::empty()).count(), 0);
    }

    #[test]
    fn weapon_geometry_is_defined_for_weapon_slots_only() {
        for hull in [AiArchetype::Scout, AiArchetype::Dreadnaught, AiArchetype::Capital] {
            for point in hardpoints(hull) {
                assert_eq!(point.firing_yaw_degrees.is_some(), point.slot == Slot::Weapon);
            }
        }
        for module in CATALOGUE {
            assert_eq!(module.firing_arc_degrees.is_some(), module.slot == Slot::Weapon);
        }
        assert_eq!(ModuleKind::StockWeapon.definition().firing_arc_degrees, Some(120));
        assert!(SCOUT_HARDPOINTS.iter().filter(|p| p.slot == Slot::Weapon)
            .all(|p| p.firing_yaw_degrees == Some(0)));
        for yaw in [-90, 90] {
            assert_eq!(DREADNAUGHT_HARDPOINTS.iter().filter(|p| p.firing_yaw_degrees == Some(yaw)).count(), 2);
        }
    }

    #[test]
    fn physical_mounts_match_authored_manifest() {
        let manifest: serde_json::Value = serde_json::from_str(include_str!("../../www/assets/ships/mesh-components.json")).unwrap();
        for (hull, name) in [(AiArchetype::Scout,"scout"),(AiArchetype::Dreadnaught,"dreadnought"),(AiArchetype::Capital,"capital")] {
            let points: Vec<_> = hardpoints(hull).iter().filter(|p| matches!(p.slot, Slot::Weapon | Slot::Propulsion)).collect();
            let authored = manifest["ships"][name]["hardpoints"].as_array().unwrap();
            assert_eq!(points.len(), authored.len());
            let mut ids = std::collections::BTreeSet::new();
            for point in points {
                assert!(ids.insert(point.key));
                let source = authored.iter().find(|p| p["id"].as_str() == Some(point.key)).unwrap();
                assert_eq!(source["slot"].as_str(), Some(match point.slot {
                    Slot::Weapon => "weapon", Slot::Propulsion => "engine", _ => panic!("unexpected physical slot"),
                }));
                assert_eq!(source["stock_component"].as_str(), point.stock_component);
            }
        }
        assert!(supports_slot(AiArchetype::Scout, Slot::Weapon));
        assert!(!supports_slot(AiArchetype::Scout, Slot::Propulsion));
        for hull in [AiArchetype::Scout, AiArchetype::Dreadnaught, AiArchetype::Capital] {
            let ids: std::collections::BTreeSet<_> = hardpoints(hull).iter().map(|p| p.key).collect();
            assert_eq!(ids.len(), hardpoints(hull).len());
        }
    }
}
