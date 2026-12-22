use serde::{Deserialize, Serialize};
use super::sim::AiArchetype;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Slot { Weapon, Defence, Sensors, Cargo, Propulsion }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum ModuleKind { ImprovedWeapon, ReinforcedArmour, AdvancedSensors, CargoExpansion, ImprovedPropulsion }

#[derive(Debug, Clone, Copy, Serialize)]
pub struct ModuleDefinition {
    pub kind: ModuleKind,
    pub slot: Slot,
    pub price: u64,
    pub fitting_cost: u32,
    pub asset_key: &'static str,
    pub damage: i32,
    pub hp: i32,
    pub scan: u32,
    pub cargo: u32,
    pub movement: u32,
}

pub const CATALOGUE: [ModuleDefinition; 5] = [
    ModuleDefinition { kind: ModuleKind::ImprovedWeapon, slot: Slot::Weapon, price: 80, fitting_cost: 2, asset_key: "weapon/improved", damage: 2, hp: 0, scan: 0, cargo: 0, movement: 0 },
    ModuleDefinition { kind: ModuleKind::ReinforcedArmour, slot: Slot::Defence, price: 60, fitting_cost: 2, asset_key: "defence/reinforced", damage: 0, hp: 8, scan: 0, cargo: 0, movement: 0 },
    ModuleDefinition { kind: ModuleKind::AdvancedSensors, slot: Slot::Sensors, price: 60, fitting_cost: 1, asset_key: "sensors/advanced", damage: 0, hp: 0, scan: 2, cargo: 0, movement: 0 },
    ModuleDefinition { kind: ModuleKind::CargoExpansion, slot: Slot::Cargo, price: 40, fitting_cost: 1, asset_key: "cargo/expanded", damage: 0, hp: 0, scan: 0, cargo: 2, movement: 0 },
    ModuleDefinition { kind: ModuleKind::ImprovedPropulsion, slot: Slot::Propulsion, price: 100, fitting_cost: 2, asset_key: "propulsion/improved", damage: 0, hp: 0, scan: 0, cargo: 0, movement: 1 },
];

impl ModuleKind {
    pub fn definition(self) -> &'static ModuleDefinition {
        CATALOGUE.iter().find(|m| m.kind == self).expect("catalogue covers every kind")
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Hardpoint { pub key: &'static str, pub slot: Slot }

const DREADNAUGHT_HARDPOINTS: [Hardpoint; 5] = [
    Hardpoint { key: "weapon_primary", slot: Slot::Weapon },
    Hardpoint { key: "defence_core", slot: Slot::Defence },
    Hardpoint { key: "sensor_mast", slot: Slot::Sensors },
    Hardpoint { key: "cargo_bay", slot: Slot::Cargo },
    Hardpoint { key: "engine_aft", slot: Slot::Propulsion },
];

// Scouts specialise in reconnaissance, mobility and recovery. Their
// integral weapon and hull remain, but lack upgrade bays for weapon/armour.
const SCOUT_HARDPOINTS: [Hardpoint; 3] = [DREADNAUGHT_HARDPOINTS[2],DREADNAUGHT_HARDPOINTS[3],DREADNAUGHT_HARDPOINTS[4]];

pub fn hardpoints(hull: AiArchetype) -> &'static [Hardpoint] {
    match hull { AiArchetype::Scout => &SCOUT_HARDPOINTS, AiArchetype::Dreadnaught | AiArchetype::Capital => &DREADNAUGHT_HARDPOINTS }
}

pub fn supports_slot(hull: AiArchetype, slot: Slot) -> bool {
    hardpoints(hull).iter().any(|point| point.slot == slot)
}

pub fn capacity(hull: AiArchetype) -> u32 {
    match hull { AiArchetype::Scout => 3, AiArchetype::Dreadnaught | AiArchetype::Capital => 5 }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OwnedModule { pub id: u32, pub kind: ModuleKind, pub integrity: u8 }

impl OwnedModule {
    // Cost to restore to full working condition; rounded up.
    pub fn repair_cost(&self) -> u64 {
        (self.kind.definition().price * u64::from(100 - self.integrity) + 199) / 200
    }
    pub fn value(&self) -> u64 { self.kind.definition().price - self.repair_cost() }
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
        OwnedModule { id: 0, kind: self.kind, integrity: self.integrity }.value()
    }
}

#[derive(Debug, Clone)]
pub(crate) struct DeploymentShip {
    pub archetype: AiArchetype,
    pub hp: i32,
    pub modules: Vec<OwnedModule>,
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Bonuses {
    pub damage: i32, pub hp: i32, pub scan: u32, pub cargo: u32, pub movement: u32,
}

pub(crate) fn bonuses<'a>(modules: impl Iterator<Item = &'a OwnedModule>) -> Bonuses {
    let mut b = Bonuses::default();
    for module in modules {
        let d = module.kind.definition();
        b.damage += d.damage; b.hp += d.hp; b.scan += d.scan;
        b.cargo += d.cargo; b.movement += d.movement;
    }
    b
}


// Physical mounts describe authored stock geometry, not upgrade bays or
// additional combat capability. Existing fitting rules remain unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct PhysicalHardpoint {
    pub key: &'static str,
    pub slot: Slot,
    pub stock_component: Option<&'static str>,
}

const SCOUT_PHYSICAL: [PhysicalHardpoint; 2] = [
    PhysicalHardpoint { key: "weapon-negative-x", slot: Slot::Weapon, stock_component: Some("equipment-negative-x") },
    PhysicalHardpoint { key: "weapon-positive-x", slot: Slot::Weapon, stock_component: Some("equipment-positive-x") },
];
const DREADNAUGHT_PHYSICAL: [PhysicalHardpoint; 6] = [
    PhysicalHardpoint { key: "engine-negative-x", slot: Slot::Propulsion, stock_component: Some("engine-negative-x") },
    PhysicalHardpoint { key: "engine-positive-x", slot: Slot::Propulsion, stock_component: Some("engine-positive-x") },
    PhysicalHardpoint { key: "dorsal-positive-x", slot: Slot::Weapon, stock_component: None },
    PhysicalHardpoint { key: "dorsal-negative-x", slot: Slot::Weapon, stock_component: None },
    PhysicalHardpoint { key: "forward-positive-x", slot: Slot::Weapon, stock_component: None },
    PhysicalHardpoint { key: "forward-negative-x", slot: Slot::Weapon, stock_component: None },
];

pub fn physical_hardpoints(hull: AiArchetype) -> &'static [PhysicalHardpoint] {
    match hull {
        AiArchetype::Scout => &SCOUT_PHYSICAL,
        AiArchetype::Dreadnaught => &DREADNAUGHT_PHYSICAL,
        AiArchetype::Capital => &[],
    }
}

#[cfg(test)]
mod physical_tests {
    use super::*;
    #[test]
    fn physical_mounts_match_authored_manifest_without_changing_upgrade_rules() {
        let manifest: serde_json::Value = serde_json::from_str(include_str!("../../www/assets/ships/mesh-components.json")).unwrap();
        for (hull, name) in [(AiArchetype::Scout,"scout"),(AiArchetype::Dreadnaught,"dreadnought"),(AiArchetype::Capital,"capital")] {
            let points = physical_hardpoints(hull);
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
        assert!(!supports_slot(AiArchetype::Scout, Slot::Weapon));
        assert_eq!(capacity(AiArchetype::Scout), 3);
        assert_eq!(capacity(AiArchetype::Dreadnaught), 5);
    }
}
