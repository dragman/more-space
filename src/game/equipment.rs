use serde::{Deserialize, Serialize};
use super::sim::AiArchetype;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Slot { Weapon, Defence, Sensors, Cargo, Propulsion }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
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

pub const HARDPOINTS: [Hardpoint; 5] = [
    Hardpoint { key: "weapon_primary", slot: Slot::Weapon },
    Hardpoint { key: "defence_core", slot: Slot::Defence },
    Hardpoint { key: "sensor_mast", slot: Slot::Sensors },
    Hardpoint { key: "cargo_bay", slot: Slot::Cargo },
    Hardpoint { key: "engine_aft", slot: Slot::Propulsion },
];

pub fn capacity(hull: AiArchetype) -> u32 {
    match hull { AiArchetype::Scout => 3, AiArchetype::Dreadnaught => 5 }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OwnedModule { pub id: u32, pub kind: ModuleKind }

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
