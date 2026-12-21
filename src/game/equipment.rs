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
