use super::super::protocol::TeamId;
use crate::hex::{pack_id, CubeCoord};
use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum ScanMode {
    Visual,
    Passive,
    Active,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum DecisionIntent {
    Advance,
    Retreat,
    SeekLoot,
    Wander,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct SimConfig {
    pub grid_radius: u32,
    pub visible_radius: u32,
    pub passive_decay: f64,
    pub passive_strength: f64,
    pub active_strength: f64,
    pub active_cooldown: u32,
    pub belief_decay_rate: f64,
    pub team_count: usize,
    pub min_units_per_team: usize,
    pub max_units_per_team: usize,
    pub exit_points_count: usize,
    pub max_loot: usize,
}

impl Default for SimConfig {
    fn default() -> Self {
        Self {
            grid_radius: 16,
            visible_radius: 4,
            passive_decay: 6.0,
            passive_strength: 0.7,
            active_strength: 0.9,
            active_cooldown: 4,
            belief_decay_rate: 0.05,
            team_count: 3,
            min_units_per_team: 2,
            max_units_per_team: 5,
            exit_points_count: 4,
            max_loot: 10,
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct TeamColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct TeamView {
    pub id: TeamId,
    pub name: String,
    pub color: TeamColor,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum AiArchetype {
    Scout,
    Dreadnaught,
    Capital,
}

/// Physical hull envelope in fixed world units, independent of cell size.
/// One world unit is the original hex circumradius (not a travel step).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct HullDimensions {
    pub length: u32,
    pub width: u32,
}

impl HullDimensions {
    // Axis-reference navigation anchor; independent of grid resolution.
    pub(super) fn centre_offset_ticks(self) -> i64 {
        i64::from(self.length.saturating_sub(1)) * crate::hex::TICKS_PER_REFERENCE as i64 / 2
    }
}

impl AiArchetype {
    pub fn hull_dimensions(self) -> HullDimensions {
        match self {
            Self::Scout => HullDimensions { length: 1, width: 1 },
            Self::Dreadnaught => HullDimensions { length: 2, width: 1 },
            Self::Capital => HullDimensions { length: 4, width: 3 },
        }
    }
}

// Clockwise six-direction facing on the pointy-top axial grid. North is
// positive r's Z projection; East is positive q's X projection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, serde::Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum HexHeading {
    NorthEast,
    East,
    SouthEast,
    SouthWest,
    West,
    NorthWest,
}

impl HexHeading {
    pub const ALL: [Self; 6] = [
        Self::NorthEast, Self::East, Self::SouthEast,
        Self::SouthWest, Self::West, Self::NorthWest,
    ];

    pub fn from_step(from: &CubeCoord, to: &CubeCoord) -> Option<Self> {
        let (q0, r0) = from.axial();
        let (q1, r1) = to.axial();
        match (q1 - q0, r1 - r0) {
            (0, 1) => Some(Self::NorthEast),
            (1, 0) => Some(Self::East),
            (1, -1) => Some(Self::SouthEast),
            (0, -1) => Some(Self::SouthWest),
            (-1, 0) => Some(Self::West),
            (-1, 1) => Some(Self::NorthWest),
            _ => None,
        }
    }

    // Spawn cells already depend on the seeded RNG. Hash them with the unit ID
    // to vary facing without drawing from (and perturbing) that RNG stream.
    pub(crate) fn at_spawn(id: u32, pos: &CubeCoord) -> Self {
        let (q, r) = pos.axial();
        let packed = pack_id(q, r);
        let mut h = id.wrapping_mul(0x9e3779b1) ^ packed as u32 ^ (packed >> 32) as u32;
        h = (h ^ (h >> 16)).wrapping_mul(0x21f0aaad);
        h = (h ^ (h >> 15)).wrapping_mul(0x735a2d97);
        h ^= h >> 15;
        Self::ALL[(h % 6) as usize]
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct UnitView {
    pub id: u32,
    pub team_id: TeamId,
    pub archetype: AiArchetype,
    pub hull_dimensions: HullDimensions,
    pub hp: i32,
    pub hp_max: i32,
    pub pos: CellRef,
    /// Absolute occupied cells for extended hulls; omitted for legacy single cells.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub occupied_cells: Option<Vec<CellRef>>,
    pub heading: HexHeading,
    pub attack_range: u32,
    pub attack_damage: i32,
    pub loadout: std::collections::BTreeMap<String, super::super::equipment::ModuleKind>,
    pub movement_range: u32,
    pub inventory_slots: u32,
    pub inventory_used: u32,
    pub cargo:Vec<CargoItem>,
    pub visible_radius: u32,
    pub has_active_scan: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub preferred_target: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum WeaponType {
    PulseLaser,
    Railgun,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct LootView {
    pub kind:LootKind,
    pub id:u32,
    pub container_id:u32,
    pub progress:u32,
    pub required:u32,
    pub size:u32,
    pub module:Option<super::super::equipment::ModuleCargo>,
    pub pos: CellRef,
    pub value: u32,
    pub claimed: bool,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct CellRef {
    pub id: String,
    pub q: i32,
    pub r: i32,
}

impl CellRef {
    pub(crate) fn from_coord(coord: &CubeCoord) -> Self {
        let (q, r) = coord.axial();
        Self {
            id: pack_id(q, r).to_string(),
            q,
            r,
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct BeliefUpdate {
    pub cell_id: String,
    pub enemy: f64,
    pub loot: f64,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct TeamBeliefCell {
    pub cell_id: String,
    pub enemy: f64,
    pub loot: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mass: Option<MassBeliefView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub energy: Option<EnergyBeliefView>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct MassBeliefView {
    pub magnitude: f64,
    pub confidence: f64,
    pub observed_turn: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct EnergyBeliefView {
    pub intensity: f64,
    pub retention: f64,
    pub confidence: f64,
    pub observed_turn: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct TeamBeliefView {
    pub team_id: TeamId,
    pub cells: Vec<TeamBeliefCell>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct ExitPointView {
    pub id: u32,
    pub pos: CellRef,
}

// Render-only description of the already resolved formation step.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct FormationMotion {
    pub pivot_from: CellRef,
    pub pivot_to: CellRef,
    pub aligned_heading: HexHeading,
    pub assemble: bool,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export, export_to = "../www/bindings/")]
pub enum SimEvent {
    TurnStart {
        turn: u32,
    },
    ScanResult {
        team_id: TeamId,
        mode: ScanMode,
        updates: Vec<BeliefUpdate>,
    },
    UnitDecision {
        unit_id: u32,
        intent: DecisionIntent,
        reason: String,
        target: Option<CellRef>,
    },
    UnitMoved {
        unit_id: u32,
        from: CellRef,
        to: CellRef,
        from_heading: HexHeading,
        to_heading: HexHeading,
        movement_range: u32,
        // Present on all members of a formation executing a shared pivot phase.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        formation_motion: Option<FormationMotion>,
    },
    Attack {
        attacker_id: u32,
        target_id: u32,
        attacker_pos: CellRef,
        attacker_heading: HexHeading,
        target_pos: CellRef,
        weapon_type: WeaponType,
        #[serde(default)]
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        firing_hardpoint: Option<String>,
        weapon_range: u32,
        base_damage: i32,
        hit: bool,
        damage: i32,
    },
    UnitDestroyed {
        unit_id: u32,
    },
    CargoRelocated { unit_id:u32, destination:Option<u32>, loot_id:u32, value:u32, module:Option<super::super::equipment::ModuleCargo> },
    LootProgress { unit_id:u32, loot_id:u32, progress:u32, required:u32 },
    LootRecovered {
        unit_id: u32,
        loot_id: u32,
        value: u32,
    },
    LootDropped {
        unit_id: u32,
        loot_id: u32,
        value: u32,
        pos: CellRef,
    },
    ModuleRecovered {
        unit_id: u32,
        loot_id: u32,
        module: super::super::equipment::ModuleCargo,
    },
    ExtractionSignature { team_id: TeamId, zone_id: u32 },
    UnitExited {
        unit_id: u32,
        exit_id: u32,
    },
    ActiveScanPing {
        unit_id: u32,
        center: CellRef,
    },
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct LastContact {
    pub unit_id: u32,
    pub team_id: TeamId,
    pub pos: CellRef,
    pub heading: HexHeading,
    pub seen_turn: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct TurnLog {
    pub last_contacts: Vec<LastContact>,
    pub environment: Option<crate::game::environment::DeploymentEnvironment>,
    pub extraction_zones: Vec<crate::game::environment::ExtractionZone>,
    pub extraction_status: Vec<super::ExtractionStatus>,
    pub turn: u32,
    pub events: Vec<SimEvent>,
    pub units: Vec<UnitView>,
    pub loot: Vec<LootView>,
    pub beliefs: Vec<TeamBeliefView>,
    pub teams: Vec<TeamView>,
    pub exits: Vec<ExitPointView>,
    pub grid_radius: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub manoeuvre_radius: Option<u32>,
}

impl UnitView {
    pub fn cargo_fits(&self, cell:u32, size:u32)->bool {
        cargo_fits(self.inventory_slots,&self.cargo,cell,size)
    }
}

// Two columns; items cannot wrap around the end of a row.
pub(crate) fn cargo_fits(capacity:u32, cargo:&[CargoItem], cell:u32, size:u32)->bool {
    size>0 && size<=2 && cell<capacity && cell%2+size<=2 &&
        size<=capacity-cell && cargo.iter().all(|item|cell+size<=item.cell || item.cell+item.size<=cell)
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../www/bindings/")]
pub struct CargoItem {
    pub loot_id:u32,
    pub cell:u32,
    pub size:u32,
    pub value:u32,
    pub module:Option<super::super::equipment::ModuleCargo>,
}

/// Validate a placement, returning the destination stack ID if credits merge.
/// The moving item's old cells are ignored for rearrangement within its hold.
pub(crate) fn cargo_destination(capacity:u32,cargo:&[CargoItem],item:&CargoItem,cell:u32)->Result<Option<u32>,&'static str> {
    if item.size==0 || item.size>2 || cell>=capacity || cell%2+item.size>2 || item.size>capacity-cell {
        return Err("cargo does not fit");
    }
    if let Some(target)=cargo.iter().find(|i|i.loot_id!=item.loot_id&&cell+item.size>i.cell&&i.cell+i.size>cell) {
        if item.module.is_none()&&target.module.is_none()&&item.size==1&&target.size==1&&cell==target.cell {
            target.value.checked_add(item.value).ok_or("credit stack overflow")?;
            return Ok(Some(target.loot_id));
        }
        return Err("cargo does not fit");
    }
    Ok(None)
}

#[derive(Debug, Clone, Copy, Serialize, TS)]
#[serde(rename_all="snake_case")]
#[ts(export, export_to="../www/bindings/")]
pub enum LootKind { FloatingCargo, SealedContainer, MilitaryCache, Wreck }

impl LootKind {
    pub(crate) fn required(self)->u32 {
        match self { Self::FloatingCargo=>1,Self::SealedContainer=>2,Self::MilitaryCache|Self::Wreck=>3 }
    }
}
