//! Hangar policy parameters and deployment selection; no tactical state access.
use super::campaign::{CampaignView, Ship};
use super::sim::AiArchetype;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Strategy { Fixed, Conservative, Expansionist, Quality, Balanced }

#[derive(Debug, Clone, Copy)]
pub(crate) struct StrategyProfile {
    pub fleet_limit: usize,
    pub deployment_limit: usize,
    pub reserve_hulls: usize,
    pub cash_reserve: u64,
    pub expansion_reserve: u64,
    pub buy_modules: bool,
}

impl Strategy {
    pub fn name(self) -> &'static str {
        match self { Self::Fixed => "fixed", Self::Conservative => "conservative", Self::Expansionist => "expansionist", Self::Quality => "quality", Self::Balanced => "balanced" }
    }
    pub(crate) fn profile(self) -> StrategyProfile {
        match self {
            Self::Fixed => StrategyProfile { fleet_limit: 2, deployment_limit: 2, reserve_hulls: 0, cash_reserve: 40, expansion_reserve: 0, buy_modules: true },
            Self::Conservative => StrategyProfile { fleet_limit: 3, deployment_limit: 2, reserve_hulls: 1, cash_reserve: 200, expansion_reserve: 300, buy_modules: false },
            Self::Expansionist => StrategyProfile { fleet_limit: 6, deployment_limit: 6, reserve_hulls: 0, cash_reserve: 40, expansion_reserve: 100, buy_modules: false },
            Self::Quality => StrategyProfile { fleet_limit: 3, deployment_limit: 2, reserve_hulls: 1, cash_reserve: 100, expansion_reserve: 250, buy_modules: true },
            Self::Balanced => StrategyProfile { fleet_limit: 6, deployment_limit: 4, reserve_hulls: 1, cash_reserve: 140, expansion_reserve: 200, buy_modules: true },
        }
    }
    pub(crate) fn next_hull(self, view: &CampaignView) -> AiArchetype {
        if self == Self::Expansionist || self == Self::Conservative ||
            !view.fleet.iter().any(|s| s.archetype == AiArchetype::Scout) {
            AiArchetype::Scout
        } else { AiArchetype::Dreadnaught }
    }
    pub(crate) fn select(self, view: &CampaignView) -> Vec<u32> {
        let profile = self.profile();
        let count = if self == Self::Fixed { view.fleet.len() } else {
            view.fleet.len().saturating_sub(profile.reserve_hulls).max(1).min(profile.deployment_limit)
        };
        let mut ships: Vec<&Ship> = view.fleet.iter().collect();
        if self != Self::Fixed && self != Self::Expansionist {
            // Prefer healthy ships; quality and balanced favour fitted ships on ties,
            // conservative keeps expensive assets in reserve on ties.
            ships.sort_by_key(|s| (std::cmp::Reverse(s.hp * 100 / s.max_hp()),
                if self == Self::Conservative { s.value() } else { u64::MAX - s.value() }, s.id));
        }
        let mut ids: Vec<_> = ships.into_iter().take(count).map(|s| s.id).collect();
        ids.sort_unstable();
        ids
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::campaign::Campaign;
    #[test]
    fn strategy_can_hold_reserves_and_expand() {
        let mut c = Campaign::default();
        c.buy(AiArchetype::Scout).unwrap();
        assert_eq!(Strategy::Conservative.select(&c.view()).len(), 2);
        assert_eq!(Strategy::Expansionist.select(&c.view()).len(), 3);
        assert_eq!(Strategy::Balanced.select(&c.view()).len(), 2);
        assert_eq!(Strategy::Fixed.select(&c.view()).len(), 3);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fitting { Budget, Combat, Salvage, Survival }

impl Fitting {
    pub fn name(self) -> &'static str {
        match self { Self::Budget => "budget", Self::Combat => "combat", Self::Salvage => "salvage", Self::Survival => "survival" }
    }
    pub(crate) fn modules(self) -> &'static [crate::game::equipment::ModuleKind] {
        use crate::game::equipment::ModuleKind::*;
        match self {
            Self::Budget => &[],
            Self::Combat => &[ImprovedWeapon, ReinforcedArmour],
            Self::Salvage => &[AdvancedSensors, CargoExpansion],
            Self::Survival => &[ImprovedPropulsion, ReinforcedArmour],
        }
    }
}
