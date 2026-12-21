//! Shared economic policy for durable rival owners and headless policy sweeps.
use super::{campaign::{Campaign,Ship,price,MAX_FLEET,REPAIR_PER_HP},sim::AiArchetype,strategy::Fitting};
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EconomyRule {
    Baseline,
    Pressure,
    Linear,
    Progressive,
}

impl EconomyRule {
    pub(crate) fn fee(self, mass: u64) -> u64 {
        match self {
            Self::Baseline | Self::Pressure => 0,
            Self::Linear => 3 * mass,
            Self::Progressive => 3 * mass + mass.saturating_mul(mass.saturating_sub(1)) / 2,
        }
    }
    pub(crate) fn pressure(self, credits: u64) -> f64 {
        if self == Self::Baseline {
            0.0
        } else {
            (1.0 - credits as f64 / 150.0).clamp(0.0, 1.0)
        }
    }
}
pub(crate) fn mass(ship: &Ship) -> u64 {
    let hull = match ship.archetype {
        AiArchetype::Scout => 1,
        AiArchetype::Dreadnaught | AiArchetype::Capital => 2,
    };
    hull + ship.modules.len() as u64 / 2
}
pub(crate) fn launch_fee(rule: EconomyRule, ships: &[Ship]) -> u64 {
    rule.fee(ships.iter().map(mass).sum())
}
pub(crate) fn pick_deployment(c: &Campaign, rule: EconomyRule) -> Vec<u32> {
    let view = c.view();
    let mut candidates = view.fleet;
    // The same low-mass-first selection for all rules. Drop expensive hulls if
    // the owner cannot afford the operating bill; no forced capital grant.
    candidates.sort_by_key(|s| (mass(s), std::cmp::Reverse(s.hp * 100 / s.max_hp()), s.id));
    while launch_fee(rule, &candidates) > view.credits {
        candidates.pop();
    }
    let mut ids: Vec<_> = candidates.iter().map(|s| s.id).collect();
    ids.sort_unstable();
    ids
}

// Preserve enough cash for at least the cheapest launch. Emergency replacement
// buys a scout rather than manufacturing a ship when the ledger runs dry.
pub(crate) fn reinvest_rival(
    c: &mut Campaign,
    rule: EconomyRule,
    hunter: bool,
) -> Result<(u64, u64), &'static str> {
    use AiArchetype::{Dreadnaught, Scout};
    let mut repairs = 0;
    let mut purchases = 0;
    let v = c.view();
    let min_fee = v
        .fleet
        .iter()
        .map(|s| rule.fee(mass(s)))
        .min()
        .unwrap_or(rule.fee(1));
    for ship in v.fleet {
        // Repair only when there is enough left to deploy a hull.
        let cost = ((ship.max_hp() - ship.hp).max(0) as u64) * REPAIR_PER_HP;
        if c.view().credits >= cost + min_fee {
            repairs += c.repair(ship.id)?;
        }
    }
    if pick_deployment(c, rule).is_empty()
        && c.view().fleet.len() < MAX_FLEET
        && c.view().credits >= price(Scout) + rule.fee(1)
    {
        c.buy(Scout)?;
        purchases += price(Scout);
    }
    // A fleet can choose to grow, but expansion reserves the operating bill
    // for its entire projected roster plus a cash buffer.
    loop {
        let v = c.view();
        if v.fleet.len() >= MAX_FLEET {
            break;
        }
        let hull = if hunter
            && v.fleet
                .iter()
                .filter(|s| s.archetype == Dreadnaught)
                .count()
                < 2
        {
            Dreadnaught
        } else {
            Scout
        };
        let projected_mass =
            v.fleet.iter().map(mass).sum::<u64>() + if hull == Dreadnaught { 2 } else { 1 };
        if v.credits < price(hull) + rule.fee(projected_mass) + 100 {
            break;
        }
        c.buy(hull)?;
        purchases += price(hull);
    }
    Ok((repairs, purchases))
}

// Like the playable fitting system, but all optional improvements protect
// a launch reserve. A bankrupt fleet is not an artefact of spending its
// last few credits on a repair it could have deferred.
pub(crate) fn fit_rival(
    c: &mut Campaign,
    ids: &[u32],
    rule: EconomyRule,
    fitting: Fitting,
) -> Result<u64, &'static str> {
    use crate::game::equipment::{capacity, supports_slot};
    let ships: Vec<_> = c
        .view()
        .fleet
        .into_iter()
        .filter(|s| ids.contains(&s.id))
        .collect();
    let reserve = launch_fee(rule, &ships) + 100;
    let mut cost = 0;
    for ship in ships {
        let mut used: u32 = ship
            .modules
            .values()
            .map(|m| m.kind.definition().fitting_cost)
            .sum();
        for &kind in fitting.modules() {
            let def = kind.definition();
            if !supports_slot(ship.archetype, def.slot)
                || ship.modules.contains_key(&def.slot)
                || used + def.fitting_cost > capacity(ship.archetype)
            {
                continue;
            }
            let v = c.view();
            let module = if let Some(m) = v
                .stash
                .iter()
                .filter(|m| m.kind == kind)
                .max_by_key(|m| (m.integrity, std::cmp::Reverse(m.id)))
            {
                if v.credits < reserve + m.repair_cost() {
                    continue;
                }
                cost += c.repair_module(m.id)?;
                m.id
            } else {
                if v.credits < reserve + def.price {
                    continue;
                }
                cost += def.price;
                c.buy_module(kind)?
            };
            c.fit(ship.id, module)?;
            used += def.fitting_cost;
        }
        let ship = c
            .view()
            .fleet
            .into_iter()
            .find(|s| s.id == ship.id)
            .unwrap();
        let repair = (ship.max_hp() - ship.hp).max(0) as u64 * REPAIR_PER_HP;
        if c.view().credits >= repair + reserve {
            cost += c.repair(ship.id)?;
        }
    }
    Ok(cost)
}
