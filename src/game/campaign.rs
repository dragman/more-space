//! Persistent fleet ownership across fresh tactical encounters.
//! Economy values are deliberately provisional; only extracted cargo is banked.
use super::{Game, protocol::{CommandReply, RejectReason, RejectedReply, TeamTurnIntent, UnitIntent}, sim::{AiArchetype, SimEvent, TurnLog}};
use super::formation::{FormationBook,FormationMove};
use serde::Serialize;
use super::equipment::{self, ModuleKind, OwnedModule, Slot, ModuleCargo, DeploymentShip};
use std::collections::{BTreeMap, BTreeSet};
use super::rival_economy::{EconomyRule,reinvest_rival,fit_rival,pick_deployment};
use super::strategy::Fitting;
const LIVE_RIVAL_RULE:EconomyRule=EconomyRule::Pressure; // cash-sensitive behaviour; zero launch fees
const RIVAL_OWNERS:usize=4;


pub const MAX_FLEET: usize = 6;
pub const REPAIR_PER_HP: u64 = 2;
pub const STARTING_CREDITS: u64 = 200;

pub fn max_hp(kind: AiArchetype) -> i32 {
    match kind { AiArchetype::Scout => 24, AiArchetype::Dreadnaught | AiArchetype::Capital => 32 }
}
pub fn price(kind: AiArchetype) -> u64 {
    match kind { AiArchetype::Scout => 100, AiArchetype::Dreadnaught | AiArchetype::Capital => 160 }
}

/// Purchase price includes the stock equipment; bare hull value does not.
pub fn bare_price(kind: AiArchetype) -> u64 {
    price(kind) - equipment::hardpoints(kind).iter()
        .filter_map(|point| point.stock_kind())
        .map(|module| module.definition().price).sum::<u64>()
}

#[derive(Debug, Clone, Serialize)]
pub struct Ship {
    pub id: u32,
    pub archetype: AiArchetype,
    pub hp: i32,
    pub modules: BTreeMap<String, OwnedModule>,
}

impl Ship {
    fn with_stock(id: u32, archetype: AiArchetype, next_module_id: &mut u32) -> Result<Self, &'static str> {
        let mut modules = BTreeMap::new();
        let mut next = *next_module_id;
        for point in equipment::hardpoints(archetype) {
            if let Some(kind) = point.stock_kind() {
                let id = next;
                next = next.checked_add(1).ok_or("module ID exhausted")?;
                modules.insert(point.key.to_owned(), OwnedModule { id, kind, integrity: 100 });
            }
        }
        *next_module_id = next;
        Ok(Self { id, archetype, hp: max_hp(archetype), modules })
    }

    pub(crate) fn free_hardpoint(&self, slot: Slot) -> Option<&'static str> {
        equipment::hardpoints(self.archetype).iter()
            .find(|point| point.slot == slot && !self.modules.contains_key(point.key))
            .map(|point| point.key)
    }
    pub fn max_hp(&self) -> i32 { max_hp(self.archetype) + equipment::bonuses(self.modules.values()).hp }
    pub fn value(&self) -> u64 { bare_price(self.archetype) + self.modules.values().map(OwnedModule::value).sum::<u64>() }
}

#[derive(Debug, Clone, Serialize)]
pub struct Settlement {
    pub expedition: u32,
    pub seed: String,
    pub turns: u32,
    pub deployed: Vec<u32>,
    pub returned: Vec<Ship>,
    pub destroyed: Vec<u32>,
    pub stranded: Vec<u32>,
    pub extracted_value: u64,
    pub lost_value: u64,
    pub stranded_value: u64,
    pub equipment_lost_value: u64,
    pub recovered_modules: Vec<OwnedModule>,
    pub module_pickups: u32,
    pub module_cargo_lost: u32,
    pub module_cargo_stranded: u32,
    pub deployed_value: u64,
    pub credits_before: u64,
    pub credits_after: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CampaignView {
    pub galaxy_seed: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capital_ship_id: Option<u32>,
    pub campaign_over: bool,
    pub credits: u64,
    pub fleet: Vec<Ship>,
    pub formation_groups: BTreeMap<u32,u32>,
    pub stash: Vec<OwnedModule>,
    pub asset_value: u64,
    pub expeditions: u32,
    pub active: bool,
    pub last_settlement: Option<Settlement>,
}

struct Active {
    game: Option<Game>,
    formations: Option<FormationBook>,
    formation_replies: BTreeMap<u64,CommandReply>,
    team_id: u8,
    seed: u64,
    ships: BTreeMap<u32, Ship>,
    deployed: Vec<u32>,
    cargo: BTreeMap<u32, u64>,
    module_cargo: BTreeMap<u32, Vec<ModuleCargo>>,
    extracted_modules: Vec<ModuleCargo>,
    module_pickups: u32,
    module_cargo_lost: u32,
    returned: Vec<Ship>,
    destroyed: Vec<u32>,
    extracted_value: u64,
    lost_value: u64,
    processed_turn: u32,
    equipment_lost_value: u64,
    deployed_value: u64,
}

impl Active {
    fn record(&mut self, log: &TurnLog) {
        // Cached command replies must never settle cargo twice.
        if log.turn <= self.processed_turn { return; }
        assert_eq!(log.turn, self.processed_turn + 1);
        self.record_events(&log.events);
        // Live health is reconciled against engine state, not inferred alone.
        for unit in log.units.iter().filter(|u| u.team_id == self.team_id) {
            let ship = self.ships.get(&unit.id).expect("owned live unit");
            assert_eq!(ship.hp, unit.hp);
        }
        if let Some(book)=self.formations.as_mut(){book.retain_live(&self.ships.keys().copied().collect());}
        self.processed_turn = log.turn;
    }

    fn record_events(&mut self, events:&[SimEvent]) {
        for event in events {
            match *event {
                SimEvent::Attack { target_id, damage, .. } => {
                    if let Some(ship) = self.ships.get_mut(&target_id) {
                        ship.hp = (ship.hp - damage.max(0)).max(0);
                    }
                }
                SimEvent::LootRecovered { unit_id, value, .. } if self.ships.contains_key(&unit_id) => {
                    *self.cargo.entry(unit_id).or_default() += u64::from(value);
                }
                SimEvent::ModuleRecovered { unit_id, module, .. } if self.ships.contains_key(&unit_id) => {
                    self.module_cargo.entry(unit_id).or_default().push(module);
                    self.module_pickups += 1;
                }
                SimEvent::CargoRelocated { unit_id, destination, value, module, .. } if self.ships.contains_key(&unit_id) => {
                    if let Some(module)=module {
                        let items=self.module_cargo.entry(unit_id).or_default();
                        let index=items.iter().position(|m|*m==module).expect("carried module");
                        items.remove(index);
                        if let Some(to)=destination {self.module_cargo.entry(to).or_default().push(module);}
                        else {self.module_cargo_lost+=1;}
                    }else{
                        let cash=self.cargo.entry(unit_id).or_default();
                        *cash-=u64::from(value);
                        if let Some(to)=destination {*self.cargo.entry(to).or_default()+=u64::from(value);}
                        else {self.lost_value+=u64::from(value);}
                    }
                }
                SimEvent::UnitDestroyed { unit_id } => {
                    if let Some(ship) = self.ships.remove(&unit_id) {
                        self.destroyed.push(ship.id);
                        self.module_cargo_lost += self.module_cargo.remove(&unit_id).map_or(0, |v| v.len() as u32);
                        self.equipment_lost_value += ship.modules.values().map(OwnedModule::value).sum::<u64>();
                        self.lost_value += self.cargo.remove(&unit_id).unwrap_or_default();
                    }
                }
                SimEvent::UnitExited { unit_id, .. } => {
                    if let Some(ship) = self.ships.remove(&unit_id) {
                        self.returned.push(ship);
                        self.extracted_modules.extend(self.module_cargo.remove(&unit_id).unwrap_or_default());
                        self.extracted_value += self.cargo.remove(&unit_id).unwrap_or_default();
                    }
                }
                _ => {}
            }
        }
    }
}

pub struct Campaign {
    galaxy_seed: Option<u64>,
    capital_ship_id: Option<u32>,
    credits: u64,
    fleet: BTreeMap<u32, Ship>,
    loadout_groups: BTreeMap<u32,u32>,
    next_ship_id: u32,
    next_module_id: u32,
    module_salvage: bool,
    stash: BTreeMap<u32, OwnedModule>,
    expeditions: u32,
    active: Option<Active>,
    last_settlement: Option<Settlement>,
    // Only the player-owned campaign schedules rival ledgers. The ledgers
    // themselves have no nested rivals and use shared settlement transactions.
    rivals: Vec<Campaign>,
    active_rivals: Vec<usize>,
}

impl Default for Campaign {
    fn default() -> Self {
        Self::rival_owner(0)
    }
}

impl Campaign {
    /// Disposable tactical session using the normal expedition command path.
    pub fn deathmatch(seed: u64) -> Self {
        let mut campaign = Self::rival_owner(0);
        campaign.fleet.clear();
        campaign.module_salvage = false;
        let (game, roster) = Game::deathmatch_with_roster(seed);
        let snapshot = game.snapshot();
        let units: Vec<_> = snapshot.units.iter().filter(|u| u.team_id == 0).collect();
        assert_eq!(units.len(), roster.len());
        let ships: BTreeMap<_, _> = units.iter().zip(roster).map(|(unit, ship)| {
            assert_eq!(unit.archetype, ship.archetype);
            (unit.id, Ship { id: unit.id, archetype: ship.archetype, hp: unit.hp, modules: ship.modules })
        }).collect();
        let formations = Some(FormationBook::new(ships.keys().map(|&id| (id, id))));
        let deployed = ships.keys().copied().collect();
        let deployed_value = ships.values().map(Ship::value).sum();
        campaign.active = Some(Active { game: Some(game), formations, formation_replies: BTreeMap::new(), team_id: 0, seed, ships, deployed,
            cargo: BTreeMap::new(), module_cargo: BTreeMap::new(), extracted_modules: Vec::new(), module_pickups: 0, module_cargo_lost: 0, returned: Vec::new(), destroyed: Vec::new(),
            extracted_value: 0, lost_value: 0, processed_turn: 0, equipment_lost_value: 0, deployed_value });
        campaign
    }

    /// The playable mobile-base campaign. The capital ship has its own
    /// mount topology; independent fleet and economy fixtures are unchanged.
    pub fn with_capital_ship() -> Self {
        let mut campaign = Self::with_capital_and_escorts();
        campaign.fleet.retain(|id, _| Some(*id) == campaign.capital_ship_id);
        campaign.next_module_id = 1;
        campaign
    }

    /// Explicit legacy fleet fixture for integration tests.
    pub fn with_capital_and_escorts() -> Self {
        let mut campaign = Self::default();
        let id = campaign.next_ship_id;
        campaign.next_ship_id += 1;
        let archetype = AiArchetype::Capital;
        campaign.fleet.insert(id, Ship::with_stock(id, archetype, &mut campaign.next_module_id).expect("capital stock IDs"));
        campaign.capital_ship_id = Some(id);
        campaign
    }

    fn capital_lost(&self) -> bool {
        self.capital_ship_id.is_some_and(|id| {
            if let Some(active) = &self.active {
                active.destroyed.contains(&id)
            } else {
                !self.fleet.contains_key(&id)
            }
        })
    }

    pub(crate) fn rival_owner(owner: u8) -> Self {
        // Globally distinct allocation ranges; recovered modules keep their IDs across owners.
        let mut next_module_id = (u32::from(owner) << 24) + 1;
        let fleet = [(1, AiArchetype::Scout), (2, AiArchetype::Dreadnaught)]
            .into_iter().map(|(id, archetype)| (id, Ship::with_stock(id, archetype, &mut next_module_id).expect("starting stock IDs"))).collect();
        Self { galaxy_seed: None, capital_ship_id: None, credits: STARTING_CREDITS, fleet, loadout_groups:BTreeMap::new(), next_ship_id: 3, next_module_id, module_salvage: true, stash: BTreeMap::new(), expeditions: 0, active: None, last_settlement: None, rivals:Vec::new(), active_rivals:Vec::new() }
    }
    // Headless experiment only: grants an exact asymmetric starting portfolio.
    // Normal campaigns still use the unchanged default starting fleet/cash.
    #[cfg(not(target_arch="wasm32"))]
    pub(crate) fn owner_with_portfolio(owner:u8, credits:u64, hulls:&[AiArchetype], fitted:bool) -> Self {
        let mut c=Self::rival_owner(owner);
        c.fleet.clear();
        c.next_ship_id=1;
        c.credits=100_000;
        for &hull in hulls {
            let id=c.buy(hull).expect("valid starting hull");
            if fitted && hull==AiArchetype::Dreadnaught {
                for kind in [ModuleKind::ImprovedWeapon,ModuleKind::ReinforcedArmour,ModuleKind::AdvancedSensors] {
                    let module=c.buy_module(kind).expect("starting fitting grant");
                    let point = c.fleet[&id].free_hardpoint(kind.definition().slot).expect("valid experimental mount");
                    c.fit(id,module,point).expect("valid experimental fitting");
                }
                c.repair(id).expect("restore granted hull");
            }
        }
        c.credits=credits;
        c
    }
    #[cfg(not(target_arch="wasm32"))]
    pub(crate) fn charge_launch(&mut self,cost:u64)->Result<(),&'static str>{
        self.require_hangar()?;
        self.credits=self.credits.checked_sub(cost).ok_or("insufficient launch credits")?;
        Ok(())
    }
    pub(crate) fn cash_only() -> Self { Self { module_salvage: false, ..Self::default() } }
    pub fn revision(&self) -> Result<u64, &'static str> {
        self.active.as_ref().and_then(|a| a.game.as_ref()).map(Game::revision).ok_or("no active expedition")
    }
    pub fn deployment_status(&self) -> Result<serde_json::Value, &'static str> {
        let a = self.active.as_ref().ok_or("no active expedition")?;
        let formations=a.formations.as_ref().and_then(|book|a.game.as_ref().map(|game|book.views(&game.snapshot().units,|ids|game.formation_origin(ids)))).unwrap_or_default();
        Ok(serde_json::json!({
            "formations":formations,
            "ships": a.ships.iter().map(|(unit_id, ship)| serde_json::json!({
                "unit_id": unit_id, "ship_id": ship.id, "max_hp": ship.max_hp(),
                "cash_cargo": a.cargo.get(unit_id).copied().unwrap_or_default(),
                "modules": a.module_cargo.get(unit_id).cloned().unwrap_or_default()
            })).collect::<Vec<_>>(),
            "secured_cash": a.extracted_value,
            "secured_modules": a.extracted_modules.len(),
            "returned": a.returned.iter().map(|s| s.id).collect::<Vec<_>>(),
            "destroyed": a.destroyed,
            "ready": self.ready_to_settle(),
            "capital_ship_id": self.capital_ship_id,
            "capital_at_risk": self.capital_ship_id.is_some_and(|id| a.ships.values().any(|ship| ship.id == id)),
            "campaign_over": self.capital_lost()
        }))
    }
    pub fn carried_modules(&self) -> BTreeMap<u32, Vec<ModuleCargo>> {
        self.active.as_ref().map(|a| a.module_cargo.clone()).unwrap_or_default()
    }
    pub fn view(&self) -> CampaignView {
        CampaignView { capital_ship_id: self.capital_ship_id, campaign_over: self.capital_lost(), galaxy_seed: self.galaxy_seed.map(|seed| seed.to_string()), credits: self.credits, fleet: self.fleet.values().cloned().collect(),
            formation_groups:self.fleet.keys().map(|&id|(id,self.loadout_groups.get(&id).copied().unwrap_or(1))).collect(),
            stash: self.stash.values().cloned().collect(),
            asset_value: self.credits + self.fleet.values().map(Ship::value).sum::<u64>() + self.stash.values().map(OwnedModule::value).sum::<u64>() + self.active.as_ref().map_or(0, |a| a.ships.values().chain(a.returned.iter()).map(Ship::value).sum::<u64>() + a.extracted_value + a.extracted_modules.iter().map(|m| m.value()).sum::<u64>()),
            expeditions: self.expeditions, active: self.active.is_some(), last_settlement: self.last_settlement.clone() }
    }
    fn require_hangar(&self) -> Result<(), &'static str> {
        if self.capital_lost() { Err("capital ship lost; campaign over") } else if self.active.is_some() { Err("expedition active") } else { Ok(()) }
    }
    pub fn set_loadout_group(&mut self,ship_id:u32,group:u32)->Result<(), &'static str> {
        self.require_hangar()?;
        if !self.fleet.contains_key(&ship_id) || !(1..=MAX_FLEET as u32).contains(&group){return Err("invalid loadout group");}
        self.loadout_groups.insert(ship_id,group);Ok(())
    }
    pub fn buy(&mut self, archetype: AiArchetype) -> Result<u32, &'static str> {
        self.require_hangar()?;
        if archetype == AiArchetype::Capital { return Err("capital hull cannot be purchased"); }
        if self.fleet.len() >= MAX_FLEET { return Err("fleet full"); }
        let cost = price(archetype);
        if self.credits < cost { return Err("insufficient credits"); }
        let id = self.next_ship_id;
        let next_ship_id = id.checked_add(1).ok_or("ship ID exhausted")?;
        let ship = Ship::with_stock(id, archetype, &mut self.next_module_id)?;
        self.next_ship_id = next_ship_id;
        self.credits -= cost;
        self.fleet.insert(id, ship);
        Ok(id)
    }
    pub fn buy_module(&mut self, kind: ModuleKind) -> Result<u32, &'static str> {
        self.require_hangar()?;
        let cost = kind.definition().price;
        if self.credits < cost { return Err("insufficient credits"); }
        let id = self.next_module_id;
        self.next_module_id = id.checked_add(1).ok_or("module ID exhausted")?;
        self.credits -= cost;
        self.stash.insert(id, OwnedModule { id, kind, integrity: 100 });
        Ok(id)
    }
    pub fn fit(&mut self, ship_id: u32, module_id: u32, hardpoint: &str) -> Result<(), &'static str> {
        self.require_hangar()?;
        let module = self.stash.get(&module_id).ok_or("unknown stashed module")?;
        let def = module.kind.definition();
        let ship = self.fleet.get_mut(&ship_id).ok_or("unknown ship")?;
        let point = equipment::hardpoints(ship.archetype).iter().find(|p| p.key == hardpoint).ok_or("unknown hardpoint")?;
        if point.slot != def.slot { return Err("incompatible module"); }
        if ship.modules.contains_key(hardpoint) { return Err("hardpoint occupied"); }
        // Additional armour raises capacity, not current HP: fitting cannot heal.
        ship.modules.insert(hardpoint.to_owned(), self.stash.remove(&module_id).expect("validated module"));
        Ok(())
    }
    pub fn unfit(&mut self, ship_id: u32, hardpoint: &str) -> Result<(), &'static str> {
        self.require_hangar()?;
        let ship = self.fleet.get_mut(&ship_id).ok_or("unknown ship")?;
        let module = ship.modules.remove(hardpoint).ok_or("hardpoint empty")?;
        ship.hp = ship.hp.min(ship.max_hp());
        self.stash.insert(module.id, module);
        Ok(())
    }
    pub fn repair(&mut self, id: u32) -> Result<u64, &'static str> {
        self.require_hangar()?;
        let ship = self.fleet.get_mut(&id).ok_or("unknown ship")?;
        let cost = (ship.max_hp() - ship.hp) as u64 * REPAIR_PER_HP;
        if self.credits < cost { return Err("insufficient credits"); }
        self.credits -= cost;
        ship.hp = ship.max_hp();
        Ok(cost)
    }
    pub fn deploy(&mut self, seed: u64, ids: &[u32]) -> Result<TurnLog, &'static str> {
        self.deploy_formed(seed,ids)
    }
    pub fn deploy_formed(&mut self,seed:u64,ids:&[u32])->Result<TurnLog,&'static str>{
        if self.capital_ship_id.is_some_and(|id| ids.contains(&id)) {
            return Err("capital ship requires all-in deployment");
        }
        self.deploy_roster(seed, ids, None)
    }
    pub fn deploy_all_in(&mut self, seed:u64, escorts:&[u32])->Result<TurnLog,&'static str> {
        self.require_hangar()?;
        let capital = self.capital_ship_id.ok_or("no capital ship")?;
        if escorts.contains(&capital) { return Err("capital ship is already included"); }
        let mut ids = escorts.to_vec();
        ids.push(capital);
        self.deploy_roster(seed, &ids, None)
    }
    pub fn deploy_equipment_recovery_fixture(&mut self)->Result<TurnLog,&'static str>{
        self.deploy_roster(597,&[1],Some("equipment"))
    }
    pub fn deploy_capital_pose_fixture(&mut self)->Result<TurnLog,&'static str>{
        let capital=self.capital_ship_id.ok_or("no capital ship")?;
        self.deploy_roster(42,&[capital],Some("capital_pose"))
    }
    pub fn deploy_contact_fixture(&mut self)->Result<TurnLog,&'static str>{
        self.deploy_roster(42,&[1],Some("contact"))
    }
    pub fn deploy_extraction_fixture(&mut self)->Result<TurnLog,&'static str>{
        self.deploy_roster(42,&[1],Some("extraction"))
    }
    pub fn deploy_salvage_approach_fixture(&mut self)->Result<TurnLog,&'static str>{
        self.deploy_roster(42,&[1,2],Some("salvage_approach"))
    }
    pub fn deploy_credit_stacking_fixture(&mut self)->Result<TurnLog,&'static str>{
        self.deploy_roster(42,&[1,2],Some("credit_stacking"))
    }
    pub fn deploy_combat_fixture(&mut self)->Result<TurnLog,&'static str>{
        self.deploy_roster(42,&[1,2],Some("combat"))
    }
    pub fn deploy_epic_loot(&mut self,seed:u64,ids:&[u32])->Result<TurnLog,&'static str>{
        self.deploy_roster(seed,ids,Some("epic_loot"))
    }
    pub fn deploy_without_enemies(&mut self,seed:u64,ids:&[u32],epic_loot:bool)->Result<TurnLog,&'static str>{
        self.deploy_roster(seed,ids,Some(if epic_loot {"epic_loot_peaceful"}else{"peaceful"}))
    }
    fn deploy_roster(&mut self,seed:u64,ids:&[u32],fixture:Option<&str>)->Result<TurnLog,&'static str>{
        self.require_hangar()?;
        if ids.is_empty() || ids.len() > MAX_FLEET { return Err("invalid deployment size"); }
        let unique: BTreeSet<_> = ids.iter().copied().collect();
        if unique.len() != ids.len() { return Err("duplicate ship"); }
        let mut ordered=ids.to_vec();
        ordered.sort_by_key(|id|self.loadout_groups.get(id).copied().unwrap_or(1));
        let ids=ordered.as_slice();
        let ships: Vec<Ship> = ids.iter().map(|id| self.fleet.get(id).cloned().ok_or("unknown ship"))
            .collect::<Result<_, _>>()?;
        let deployed_value = ships.iter().map(Ship::value).sum();
        let roster: Vec<_> = ships.iter().map(|s| DeploymentShip { archetype: s.archetype, hp: s.hp, modules: s.modules.clone() }).collect();
        let groups:Vec<_>=if matches!(fixture,Some("credit_stacking"|"salvage_approach")){vec![1,2]}else{ids.iter().map(|id|self.loadout_groups.get(id).copied().unwrap_or(1)).collect()};
        let galaxy_seed = self.galaxy_seed.unwrap_or(seed);
        // Durable rivals rotate through available encounter slots. Dormant and
        // insolvent owners do not receive free hulls or disposable substitutes.
        if self.rivals.is_empty() {
            self.rivals=(1..=RIVAL_OWNERS).map(|id|Self::rival_owner(id as u8)).collect();
        }
        let max_rivals=if matches!(fixture,Some("equipment"|"capital_pose"|"peaceful"|"epic_loot_peaceful")) {0} else {Game::encounter_team_count(seed).saturating_sub(1)};
        let mut rosters=BTreeMap::from([(0,roster)]);
        let mut doctrines=BTreeMap::new();
        let mut participants=Vec::new();
        for offset in 0..self.rivals.len() {
            if participants.len()>=max_rivals { break; }
            let owner=(self.expeditions as usize+offset)%self.rivals.len();
            let hunter=owner%2==0;
            let rival=&mut self.rivals[owner];
            reinvest_rival(rival,LIVE_RIVAL_RULE,hunter)?;
            let ids=pick_deployment(rival,LIVE_RIVAL_RULE);
            if ids.is_empty(){continue;}
            fit_rival(rival,&ids,LIVE_RIVAL_RULE,if hunter{Fitting::Combat}else{Fitting::Salvage})?;
            let ids=pick_deployment(rival,LIVE_RIVAL_RULE);
            if ids.is_empty(){continue;}
            let team=rosters.len() as u8;
            rosters.insert(team,rival.shared_roster(&ids)?);
            doctrines.insert(team,(hunter,LIVE_RIVAL_RULE.pressure(rival.credits)));
            participants.push((owner,team,ids));
        }
        let mut game=Game::new_formed_with_radius(seed,galaxy_seed,&rosters,Some(&groups),self.module_salvage,&doctrines,Some(rosters.len()),if fixture.is_none()||matches!(fixture,Some("epic_loot"|"peaceful"|"epic_loot_peaceful")){Some(48)}else{None});
        if matches!(fixture,Some("epic_loot"|"epic_loot_peaceful")) {game.epic_loot_override();}
        if fixture==Some("equipment") {game.equipment_recovery_fixture();}
        if fixture==Some("contact") {game.contact_fixture();}
        if fixture==Some("extraction") {game.extraction_fixture();}
        if fixture==Some("credit_stacking") {game.credit_stacking_fixture();}
        if fixture==Some("salvage_approach") {game.salvage_approach_fixture();}
        if fixture==Some("combat") {game.combat_fixture();}
        if fixture==Some("capital_pose") {game.capital_pose_fixture();}
        game.identify_faction(0,0);
        for (owner,team,_) in &participants {game.identify_faction(*team,*owner+1);}
        let snapshot = game.snapshot();
        for (owner,team,ids) in &participants {
            self.rivals[*owner].begin_shared(seed,*team,ids,&snapshot)?;
        }
        self.active_rivals=participants.into_iter().map(|(owner,_,_)|owner).collect();
        let units: Vec<_> = snapshot.units.iter().filter(|u| u.team_id == 0).collect();
        assert_eq!(units.len(), ships.len());
        let formations=Some(FormationBook::new(units.iter().zip(&groups).map(|(u,&g)|(u.id,g))));
        let mapped = units.into_iter().zip(ships).map(|(u, ship)| {
            assert_eq!(u.archetype, ship.archetype);
            assert_eq!(u.hp, ship.hp);
            (u.id, ship)
        }).collect();
        for id in ids { self.fleet.remove(id); }
        self.active = Some(Active { game: Some(game), formations, formation_replies:BTreeMap::new(), team_id: 0, seed, ships: mapped, deployed: ids.to_vec(),
            cargo: BTreeMap::new(), module_cargo: BTreeMap::new(), extracted_modules: Vec::new(), module_pickups: 0, module_cargo_lost: 0, returned: Vec::new(), destroyed: Vec::new(),
            extracted_value: 0, lost_value: 0, processed_turn: 0, equipment_lost_value: 0, deployed_value });
        self.galaxy_seed = Some(galaxy_seed);
        Ok(snapshot)
    }
    pub(crate) fn shared_roster(&self, ids: &[u32]) -> Result<Vec<DeploymentShip>, &'static str> {
        self.require_hangar()?;
        if ids.is_empty() || ids.len() > MAX_FLEET || ids.iter().collect::<BTreeSet<_>>().len() != ids.len() { return Err("invalid shared roster"); }
        ids.iter().map(|id| {
            let s = self.fleet.get(id).ok_or("unknown ship")?;
            Ok(DeploymentShip { archetype: s.archetype, hp: s.hp, modules: s.modules.clone() })
        }).collect()
    }
    pub(crate) fn begin_shared(&mut self, seed: u64, team_id: u8, ids: &[u32], snapshot: &TurnLog) -> Result<(), &'static str> {
        self.shared_roster(ids)?;
        let ships: Vec<_> = ids.iter().map(|id| self.fleet[id].clone()).collect();
        let units: Vec<_> = snapshot.units.iter().filter(|u| u.team_id == team_id).collect();
        if units.len() != ships.len() || units.iter().zip(&ships).any(|(u,s)| u.archetype != s.archetype || u.hp != s.hp) { return Err("shared roster mismatch"); }
        let deployed_value = ships.iter().map(Ship::value).sum();
        let mapped = units.into_iter().zip(ships).map(|(u,s)| (u.id,s)).collect();
        for id in ids { self.fleet.remove(id); }
        self.active = Some(Active { game: None, formations:None, formation_replies:BTreeMap::new(), team_id, seed, ships: mapped, deployed: ids.to_vec(),
            cargo: BTreeMap::new(), module_cargo: BTreeMap::new(), extracted_modules: Vec::new(), module_pickups: 0, module_cargo_lost: 0, returned: Vec::new(), destroyed: Vec::new(),
            extracted_value: 0, lost_value: 0, processed_turn: 0, equipment_lost_value: 0, deployed_value });
        Ok(())
    }
    pub(crate) fn record_shared(&mut self, log: &TurnLog) {
        self.active.as_mut().expect("shared expedition active").record(log);
    }
    pub fn preview_reachability(&self, request:&super::sim::ReachabilityRequest)->Result<super::sim::ReachabilityPreview,&'static str>{
        let active=self.active.as_ref().ok_or("no active expedition")?;
        if active.formations.is_none(){return Err("no formations in this expedition");}
        active.game.as_ref().ok_or("shared expedition")?.preview_reachability(request)
    }
    pub fn preview_route(&self, request:&super::sim::RouteRequest)->Result<super::sim::RoutePreview, &'static str>{
        let active=self.active.as_ref().ok_or("no active expedition")?;
        if active.formations.is_none(){return Err("no formations in this expedition");}
        active.game.as_ref().ok_or("shared expedition")?.preview_route(request)
    }
    pub fn preview_salvage_approach(&self,request:&super::sim::SalvageApproachRequest)->Result<Option<super::sim::SalvageApproach>,&'static str>{
        let active=self.active.as_ref().ok_or("no active expedition")?;
        if active.formations.is_none(){return Err("no formations in this expedition");}
        active.game.as_ref().ok_or("shared expedition")?.preview_salvage_approach(request)
    }
    pub fn enable_god_mode(&mut self) -> Result<TurnLog, &'static str> {
        let game = self.active.as_mut().and_then(|a| a.game.as_mut()).ok_or("no active expedition")?;
        game.enable_god_mode();
        Ok(game.snapshot())
    }
    pub fn snapshot(&self) -> Option<TurnLog> {
        self.active.as_ref()?.game.as_ref().map(Game::snapshot)
    }
    pub fn submit(&mut self, command_id: u64, expected_revision: u64, intent: TeamTurnIntent) -> Result<CommandReply, &'static str> {
        self.submit_unit_orders(command_id,expected_revision,intent)
    }
    /// An order targets exactly the chosen unit IDs. Moving a subset splits it
    /// from its previous formation, and moving multiple selected ships groups
    /// them. The proposed partition commits only with an accepted turn.
    pub fn submit_formed(&mut self,command_id:u64,expected_revision:u64,orders:Vec<FormationMove>)->Result<CommandReply,&'static str>{
        self.submit_formation_turn(command_id,expected_revision,super::formation::FormationTurn{moves:orders,extraction:Vec::new(),loot:Vec::new(),cargo_moves:Vec::new(),cargo_transfers:Vec::new()})
    }
    pub fn submit_formation_turn(&mut self,command_id:u64,expected_revision:u64,turn:super::formation::FormationTurn)->Result<CommandReply,&'static str>{
        self.resolve_formation_turn(command_id,expected_revision,turn)
    }

    fn resolve_formation_turn(&mut self,command_id:u64,expected_revision:u64,turn:super::formation::FormationTurn)->Result<CommandReply,&'static str>{
        if self.capital_lost() { return Err("capital ship lost; campaign over"); }
        let orders=turn.moves;
        let active=self.active.as_mut().ok_or("no active expedition")?;
        if let Some(reply)=active.formation_replies.get(&command_id){return Ok(reply.clone());}
        if active.ships.is_empty(){return Err("expedition resolved; settle first");}
        let mut proposed=active.formations.clone().ok_or("no formations in this expedition")?;
        let mut targets=BTreeMap::new();
        // Reject overlapping orders before mutating the sim or membership.
        for order in &orders{
            proposed.regroup(&order.unit_ids)?;
            for &id in &order.unit_ids{
                if !active.ships.contains_key(&id)||targets.insert(id,order.to_cell_id).is_some(){return Err("overlapping formation orders");}
            }
        }
        // Validate against the same player-visible occupancy as route preview.
        // Hidden contacts may still interrupt execution; never consult actual
        // hidden occupancy here or reject a legitimate uncertain route.
        let game=active.game.as_ref().ok_or("shared expedition")?;
        let revision=game.revision();
        let rejection=if expected_revision!=revision {
            Some((RejectReason::RevisionMismatch,None))
        } else {
            orders.iter().find_map(|order|{
                let request=super::sim::RouteRequest{arrival_heading:order.arrival_heading,unit_ids:order.unit_ids.clone(),targets:vec![order.to_cell_id]};
                match game.preview_route(&request) {
                    Ok(route) if route.legs.first().is_some_and(|leg|leg.steps.is_some())=>None,
                    Ok(route) if route.movement_range==0=>Some((RejectReason::InvalidIntent,Some("formation has no movement capacity".to_string()))),
                    Ok(_)=>Some((RejectReason::InvalidIntent,Some("destination unreachable with known occupancy".to_string()))),
                    Err(reason)=>Some((RejectReason::InvalidIntent,Some(reason.to_string()))),
                }
            })
        };
        if let Some((reason,detail))=rejection {
            let reply=CommandReply::Rejected(RejectedReply{current_revision:revision,reason,detail});
            active.formation_replies.insert(command_id,reply.clone());
            return Ok(reply);
        }
        let snapshot=game.snapshot();
        let mut extraction_ids=BTreeSet::new();
        for order in &turn.extraction {
            if order.unit_ids.is_empty() || order.unit_ids.iter().any(|id|!active.ships.contains_key(id)||!extraction_ids.insert(*id)) {
                return Err("invalid extraction membership");
            }
            if order.start {
                if active.game.as_ref().ok_or("shared expedition")?.extraction_zone(&order.unit_ids).is_none() {
                    return Err("formation must overlap exactly one extraction zone");
                }
                let selected:BTreeSet<_>=order.unit_ids.iter().copied().collect();
                if orders.iter().any(|m|m.unit_ids.iter().any(|id|selected.contains(id))
                    &&m.unit_ids.iter().copied().collect::<BTreeSet<_>>()!=selected) {
                    return Err("movement and extraction must use the same members");
                }
                proposed.regroup(&order.unit_ids)?;
            }
        }
        if !turn.cargo_moves.is_empty() || !turn.cargo_transfers.is_empty() {
            return Err("use immediate cargo actions");
        }
        let mut looters=BTreeSet::new();
        let mut containers=BTreeSet::new();
        for order in &turn.loot {
            let unit=snapshot.units.iter().find(|u|u.id==order.unit_id&&active.ships.contains_key(&u.id)).ok_or("invalid looting ship")?;
            let node=snapshot.loot.iter().find(|l|l.id==order.loot_id&&!l.claimed).ok_or("salvage unavailable")?;
            let group=proposed.partitions().into_iter().find(|g|g.contains(&unit.id)).ok_or("invalid loot formation")?;
            if group.iter().any(|id|!looters.insert(*id))||!containers.insert(node.container_id)||group.iter().any(|id|targets.contains_key(id))||
                turn.extraction.iter().any(|e|e.start&&e.unit_ids.iter().any(|id|group.contains(id)))||
                snapshot.extraction_status.iter().any(|e|group.contains(&e.unit_id)&&e.zone_id.is_some()&&!turn.extraction.iter().any(|o|!o.start&&o.unit_ids.contains(&e.unit_id))) {
                return Err("looting conflicts with another order");
            }
            if !snapshot.units.iter().any(|u|group.contains(&u.id)&&u.hp>0&&
                (u.pos.q-node.pos.q).abs().max((u.pos.r-node.pos.r).abs()).max((u.pos.q+u.pos.r-node.pos.q-node.pos.r).abs())<=1) {return Err("salvage out of reach");}
            match order.cargo_cell {
                Some(_) => return Err("use immediate cargo actions"),
                None if node.progress<node.required => {},
                _ => return Err("invalid loot action or cargo placement"),
            }
        }
        let intent=TeamTurnIntent{unit_intents:active.ships.keys().map(|&id|match targets.get(&id){
            Some(&to_cell_id)=>UnitIntent::Move{unit_id:id,to_cell_id},
            None=>UnitIntent::Hold{unit_id:id},
        }).collect()};
        let reply=active.game.as_mut().ok_or("shared expedition")?.submit_formed(command_id,expected_revision,intent,orders,proposed.partitions(),turn.extraction,turn.loot);
        if let CommandReply::Accepted(ref accepted)=reply{
            active.formations=Some(proposed);
            if let Some(ref log)=accepted.resolved_turn{active.record(log);}
        }
        active.formation_replies.insert(command_id,reply.clone());
        if let CommandReply::Accepted(ref accepted)=reply {
            if let Some(ref log)=accepted.resolved_turn{
                for &owner in &self.active_rivals {self.rivals[owner].record_shared(log);}
            }
        }
        Ok(reply)
    }

    pub fn set_preferred_target(&mut self, revision:u64, ids:&[u32], target:Option<u32>)->Result<TurnLog,&'static str>{
        if self.capital_lost(){return Err("capital ship lost; campaign over");}
        let active=self.active.as_mut().ok_or("no active expedition")?;
        if active.formations.is_none(){return Err("no formed expedition");}
        active.game.as_mut().ok_or("shared expedition")?.set_preferred_target(revision,ids,target)
    }

    pub fn cargo_action(&mut self, expected_revision:u64, action:super::formation::CargoAction)->Result<TurnLog,&'static str> {
        if self.capital_lost() { return Err("capital ship lost; campaign over"); }
        let active=self.active.as_mut().ok_or("no active expedition")?;
        if active.formations.is_none(){return Err("no formed expedition");}
        let log=active.game.as_mut().ok_or("shared expedition")?.cargo_action(expected_revision,action)?;
        // No turn elapsed. Record the action's events once, separate from the
        // turn replay guard; the revision prevents stale/repeated mutations.
        active.record_events(&log.events);
        Ok(log)
    }

    // Native automation uses the same formed controller as live rivals.
    pub(crate) fn set_fleet_profile(&mut self, profile: super::sim::FleetProfile) -> Result<(), &'static str> {
        self.active.as_mut().and_then(|a| a.game.as_mut()).ok_or("no active expedition")?
            .set_fleet_profile(0, profile);
        Ok(())
    }

    pub(crate) fn step_fleet_ai(&mut self) -> Result<TurnLog, &'static str> {
        if self.capital_lost() { return Err("capital ship lost; campaign over"); }
        let active = self.active.as_mut().ok_or("no active expedition")?;
        let log = active.game.as_mut().ok_or("shared expedition")?.step_fleet_ai();
        active.record(&log);
        for &owner in &self.active_rivals {
            self.rivals[owner].record_shared(&log);
        }
        Ok(log)
    }

    fn submit_unit_orders(&mut self,command_id:u64,revision:u64,intent:TeamTurnIntent)->Result<CommandReply,&'static str>{
        if let Some(reply)=self.active.as_ref().and_then(|a|a.formation_replies.get(&command_id)){return Ok(reply.clone());}
        let snapshot=self.snapshot().ok_or("no active expedition")?;
        let mut orders=super::formation::FormationTurn{moves:Vec::new(),extraction:Vec::new(),loot:Vec::new(),cargo_moves:Vec::new(),cargo_transfers:Vec::new()};
        let mut seen=BTreeSet::new();
        for action in intent.unit_intents {
            let (id,target)=match action {
                UnitIntent::Hold{unit_id}=>(unit_id,None),
                UnitIntent::Move{unit_id,to_cell_id}=>(unit_id,Some(to_cell_id)),
            };
            if !seen.insert(id){return Err("duplicate unit order");}
            let unit=snapshot.units.iter().find(|u|u.id==id&&u.team_id==0).ok_or("unknown agent unit")?;
            if target.is_some_and(|cell|cell.to_string()!=unit.pos.id) {
                orders.moves.push(FormationMove{arrival_heading:None,unit_ids:vec![id],to_cell_id:target.unwrap()});
            } else if self.active.as_ref().and_then(|a|a.game.as_ref()).and_then(|g|g.extraction_zone(&[id])).is_some() {
                orders.extraction.push(super::formation::ExtractionOrder{unit_ids:vec![id],start:true});
            }
        }
        self.resolve_formation_turn(command_id,revision,orders)
    }
    pub fn ready_to_settle(&self) -> bool {
        self.active.as_ref().is_some_and(|a| a.ships.is_empty() || self.capital_lost())
    }
    /// Voluntary abandonment (or harness timeout) forfeits every unextracted ship
    /// and its cargo. No free recall or resurrection.
    pub fn settle(&mut self, abandon: bool) -> Result<Settlement, &'static str> {
        let active = self.active.as_ref().ok_or("no active expedition")?;
        if !active.ships.is_empty() && !abandon && !self.capital_lost() { return Err("ships still deployed"); }
        let credits_after = self.credits.checked_add(active.extracted_value).ok_or("credit overflow")?;
        let expedition = self.expeditions.checked_add(1).ok_or("expedition count overflow")?;
        // Allocate fresh IDs only for newly discovered items; reclaimed own
        // modules keep their previous IDs. Validate before changing campaign.
        let mut next_id = self.next_module_id;
        let mut recovered_modules = Vec::new();
        for module in &active.extracted_modules {
            let id = match module.owned_id {
                Some(id) => id,
                None => { let id = next_id; next_id = next_id.checked_add(1).ok_or("module ID exhausted")?; id }
            };
            recovered_modules.push(OwnedModule { id, kind: module.kind, integrity: module.integrity });
        }
        let mut active = self.active.take().expect("checked active");
        if !self.active_rivals.is_empty() {
            let game=active.game.as_mut().expect("player expedition");
            game.abandon_team(active.team_id);
            // The player leaving does not freeze rivals or forfeit their ships.
            // Give remaining factions the same 90-turn extraction budget after
            // departure; their final settlement still forfeits any timed-out hulls.
            for _ in 0..90 {
                if self.active_rivals.iter().all(|&owner|self.rivals[owner].ready_to_settle()){break;}
                let log=game.step_fleet_ai();
                for &owner in &self.active_rivals {self.rivals[owner].record_shared(&log);}
            }
            for owner in std::mem::take(&mut self.active_rivals) {self.rivals[owner].settle(true)?;}
        }
        self.next_module_id = next_id;
        for module in &recovered_modules {
            assert!(self.stash.insert(module.id, module.clone()).is_none());
        }
        let stranded = active.ships.values().map(|s| s.id).collect();
        let settlement = Settlement { expedition, seed: active.seed.to_string(), turns: active.processed_turn,
            deployed: active.deployed, returned: active.returned, destroyed: active.destroyed, stranded,
            extracted_value: active.extracted_value, lost_value: active.lost_value,
            stranded_value: active.cargo.values().sum(), equipment_lost_value: active.equipment_lost_value + active.ships.values().flat_map(|s| s.modules.values()).map(OwnedModule::value).sum::<u64>(), deployed_value: active.deployed_value, recovered_modules, module_pickups: active.module_pickups, module_cargo_lost: active.module_cargo_lost, module_cargo_stranded: active.module_cargo.values().map(|v| v.len() as u32).sum(), credits_before: self.credits, credits_after };
        for ship in &settlement.returned { self.fleet.insert(ship.id, ship.clone()); }
        self.loadout_groups.retain(|id,_|self.fleet.contains_key(id));
        self.credits = credits_after;
        self.expeditions = expedition;
        self.last_settlement = Some(settlement.clone());
        Ok(settlement)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playable_campaign_starts_with_capital_only() {
        let mut c = Campaign::with_capital_ship();
        let state = c.view();
        assert_eq!(state.fleet.len(), 1);
        assert_eq!(Some(state.fleet[0].id), state.capital_ship_id);
        assert_eq!(state.credits, STARTING_CREDITS);
        assert!(state.stash.is_empty());
        assert!(c.deploy_formed(42, &[]).is_err());
        assert!(c.deploy_all_in(42, &[]).is_ok());
    }

    #[test]
    fn normal_sortie_keeps_capital_safe_and_all_in_is_explicit() {
        let mut c = Campaign::with_capital_and_escorts();
        let capital = c.view().capital_ship_id.unwrap();
        assert!(c.deploy_formed(42, &[1, capital]).is_err());
        assert!(c.deploy_all_in(42, &[capital]).is_err());
        assert!(!c.view().active);
        c.deploy_formed(42, &[1]).unwrap();
        assert!(c.view().fleet.iter().any(|s| s.id == capital));
        c.settle(true).unwrap();
        assert!(!c.view().campaign_over);
        c.deploy_all_in(43, &[]).unwrap();
        assert_eq!(c.active.as_ref().unwrap().deployed, vec![capital]);
        c.settle(true).unwrap();
        assert!(c.view().campaign_over);
        assert!(c.buy(AiArchetype::Scout).is_err());
        assert!(c.deploy_formed(44, &[2]).is_err());
    }

    #[test]
    fn losing_capital_ends_expedition_even_with_surviving_escorts() {
        let mut c = Campaign::with_capital_and_escorts();
        let capital = c.view().capital_ship_id.unwrap();
        c.deploy_all_in(42, &[1]).unwrap();
        let active = c.active.as_mut().unwrap();
        let id = *active.ships.iter().find(|(_, s)| s.id == capital).unwrap().0;
        active.record_events(&[SimEvent::UnitDestroyed { unit_id: id }]);
        assert!(c.ready_to_settle());
        assert!(c.view().campaign_over);
        assert!(c.step_fleet_ai().is_err());
        assert_eq!(c.settle(false).unwrap().stranded, vec![1]);
        assert!(c.view().campaign_over);
    }

    #[test]
    fn extracted_capital_returns_to_home_and_preserves_campaign() {
        let mut c = Campaign::with_capital_and_escorts();
        let capital = c.view().capital_ship_id.unwrap();
        c.deploy_all_in(42, &[]).unwrap();
        let active = c.active.as_mut().unwrap();
        let id = *active.ships.keys().next().unwrap();
        active.record_events(&[SimEvent::UnitExited { unit_id: id, exit_id: 0 }]);
        c.settle(false).unwrap();
        assert!(!c.view().campaign_over);
        assert!(c.view().fleet.iter().any(|s| s.id == capital));
    }

    #[test]
    fn persistent_rivals_settle_and_redeploy_without_fees_or_free_replacements() {
        let mut c=Campaign::default();
        let log=c.deploy_formed(42,&[1]).unwrap();
        let invited=c.active_rivals.clone();
        assert!(!invited.is_empty());
        for &owner in &invited {
            let ledger=&c.rivals[owner];
            assert!(ledger.active.is_some());
            let team=ledger.active.as_ref().unwrap().team_id;
            assert_eq!(log.units.iter().filter(|u|u.team_id==team).count(),ledger.active.as_ref().unwrap().deployed.len());
        }
        c.settle(true).unwrap();
        for &owner in &invited{
            let ledger=&c.rivals[owner];
            let settlement=ledger.last_settlement.as_ref().unwrap();
            assert_eq!(ledger.expeditions,1);
            assert_eq!(settlement.credits_after,settlement.credits_before+settlement.extracted_value);
            assert_eq!(settlement.deployed.len(),settlement.returned.len()+settlement.destroyed.len()+settlement.stranded.len());
            for returned in &settlement.returned {assert_eq!(ledger.fleet[&returned.id].hp,returned.hp);}
        }
        // An insolvent faction must stay dormant, even if every rival is gone.
        for ledger in &mut c.rivals {ledger.fleet.clear();ledger.credits=0;}
        let next=c.deploy_formed(43,&[2]).unwrap();
        assert_eq!(next.teams.len(),1);
        assert!(next.units.iter().all(|u|u.team_id==0));
        assert!(c.active_rivals.is_empty());
    }

    #[test]
    fn formed_deployment_keeps_galaxy_and_authoritative_zone_cells() {
        use super::super::environment::EnvironmentKind;
        let mut campaign = Campaign::default();
        assert!(campaign.deploy_formed(99,&[999]).is_err());
        assert_eq!(campaign.view().galaxy_seed,None);
        let first = campaign.deploy_formed(42,&[1]).unwrap();
        let env = first.environment.as_ref().unwrap();
        assert_eq!(env.galaxy_seed,"42");
        assert_eq!(env.kind,EnvironmentKind::Deep);
        let zone_ids: BTreeSet<_> = first.extraction_zones.iter().flat_map(|z|
            z.cells.iter().map(|c|c.id.as_str())).collect();
        assert!(!zone_ids.is_empty());
        assert_eq!(zone_ids,first.exits.iter().map(|x|x.pos.id.as_str()).collect());
        assert!(first.units.iter().all(|u|!zone_ids.contains(u.pos.id.as_str())));
        assert!(first.loot.iter().all(|l|!zone_ids.contains(l.pos.id.as_str())));
        let snapshot = campaign.snapshot().unwrap();
        assert_eq!(serde_json::to_value(&first.extraction_zones).unwrap(),
            serde_json::to_value(&snapshot.extraction_zones).unwrap());
        campaign.settle(true).unwrap();
        let second = campaign.deploy_formed(43,&[2]).unwrap();
        let other = second.environment.as_ref().unwrap();
        assert_eq!(other.galaxy_seed,env.galaxy_seed);
        assert_ne!(other.location_id,env.location_id);
        assert_eq!(other.kind,EnvironmentKind::Orbit);
        assert!(second.extraction_zones.iter().flat_map(|z|&z.cells).all(|c|
            c.q.abs().max(c.r.abs()).max((c.q+c.r).abs()) == second.grid_radius as i32
            && c.q+c.r >= second.grid_radius as i32 / 3));
    }

    #[test]
    fn player_rejects_blocked_destination_without_advancing() {
        let mut c=Campaign::default();
        let snapshot=c.deploy_formed(42,&[1,2]).unwrap();
        let own:Vec<_>=snapshot.units.iter().filter(|u|u.team_id==0).collect();
        let scout=own[0].id;
        let nose=own[1].occupied_cells.as_ref().unwrap().iter().find(|p|p.id!=own[1].pos.id).unwrap();
        let target=nose.id.parse().unwrap();
        let command=TeamTurnIntent{unit_intents:vec![UnitIntent::Move{unit_id:scout,to_cell_id:target},UnitIntent::Hold{unit_id:own[1].id}]};
        assert!(matches!(c.submit_unit_orders(99,0,command).unwrap(),CommandReply::Rejected(_)));
        assert_eq!(c.revision().unwrap(),0);
        assert_eq!(c.snapshot().unwrap().units.iter().find(|u|u.id==scout).unwrap().pos.id,own[0].pos.id);
    }

    #[test]
    fn compact_default_and_formation_turns_are_transactional() {
        let mut c=Campaign::default();
        assert_eq!(c.view().formation_groups,BTreeMap::from([(1,1),(2,1)]));
        let snapshot=c.deploy_formed(42,&[1,2]).unwrap();
        let own:Vec<_>=snapshot.units.iter().filter(|u|u.team_id==0).collect();
        // Actual occupied cells should be adjacent and disjoint, not
        // separated by an artificial two-anchor turning-clearance gap.
        let a=own[0].occupied_cells.clone().unwrap_or_else(||vec![own[0].pos.clone()]);
        let b=own[1].occupied_cells.clone().unwrap_or_else(||vec![own[1].pos.clone()]);
        assert!(a.iter().all(|p|b.iter().all(|q|p.id!=q.id)));
        assert!(a.iter().any(|p|b.iter().any(|q|{
            let dq=p.q-q.q;let dr=p.r-q.r;
            dq.abs().max(dr.abs()).max((dq+dr).abs())==1
        })));
        let status=c.deployment_status().unwrap();
        assert_eq!(status["formations"].as_array().unwrap().len(),1);
        assert_eq!(status["formations"][0]["movement_range"],3);
        assert!(c.set_loadout_group(1,2).is_err());
        let unit=own[0].id;
        let rev=c.revision().unwrap();
        let order=FormationMove{arrival_heading:None,unit_ids:vec![unit],to_cell_id:own[0].pos.id.parse().unwrap()};
        assert!(c.submit_formed(1,rev,vec![order.clone(),order.clone()]).is_err());
        assert_eq!(c.revision().unwrap(),rev);
        assert!(matches!(c.submit_formed(2,rev,vec![FormationMove{arrival_heading:None,unit_ids:vec![unit],to_cell_id:u64::MAX}]).unwrap(),CommandReply::Rejected(_)));
        assert_eq!(c.deployment_status().unwrap()["formations"],status["formations"]);
        // A non-reference cell occupied by another friendly hull is a known
        // blocker. Reject atomically, including membership, revision and turn.
        let nose=b.iter().find(|p|p.id!=own[1].pos.id).unwrap();
        let blocked=FormationMove{arrival_heading:None,unit_ids:vec![unit],to_cell_id:nose.id.parse().unwrap()};
        let reply=c.submit_formed(4,rev,vec![blocked.clone()]).unwrap();
        assert!(matches!(reply,CommandReply::Rejected(RejectedReply{reason:RejectReason::InvalidIntent,..})));
        assert_eq!(c.revision().unwrap(),rev);
        assert_eq!(c.snapshot().unwrap().turn,snapshot.turn);
        assert_eq!(c.deployment_status().unwrap(),status);
        assert!(matches!(c.submit_formed(4,rev,vec![blocked]).unwrap(),CommandReply::Rejected(_)));
        assert!(matches!(c.submit_formed(3,rev,vec![order.clone()]).unwrap(),CommandReply::Accepted(_)));
        let after=c.deployment_status().unwrap();
        assert_eq!(after["formations"].as_array().unwrap().len(),2);
        assert!(matches!(c.submit_formed(3,rev,vec![order]).unwrap(),CommandReply::Accepted(_)));
        assert_eq!(c.deployment_status().unwrap(),after);
    }

    #[test]
    fn loadout_groups_instantiate_separately_without_rewriting_owned_configuration() {
        let mut c=Campaign::default();
        assert!(c.set_loadout_group(999,1).is_err());
        assert!(c.set_loadout_group(1,0).is_err());
        c.set_loadout_group(2,2).unwrap();
        c.deploy_formed(42,&[1,2]).unwrap();
        assert_eq!(c.deployment_status().unwrap()["formations"].as_array().unwrap().len(),2);
        assert_eq!(c.loadout_groups[&2],2);
        // Simulate successful extraction for both; the loadout survives.
        let a=c.active.as_mut().unwrap();
        let mut log=a.game.as_ref().unwrap().snapshot();
        log.turn=1;log.units.retain(|u|u.team_id!=0);
        log.events=a.ships.keys().map(|&unit_id|SimEvent::UnitExited{unit_id,exit_id:1}).collect();
        a.record(&log);
        assert!(c.deployment_status().unwrap()["formations"].as_array().unwrap().is_empty());
        c.settle(false).unwrap();
        assert_eq!(c.view().formation_groups,BTreeMap::from([(1,1),(2,2)]));
    }

    #[test]
    fn deployment_validation_and_abandonment_are_transactional() {
        let mut c = Campaign::default();
        assert!(c.deploy(42, &[1, 1]).is_err());
        assert!(c.deploy(42, &[1, 999]).is_err());
        assert_eq!(c.view().fleet.len(), 2);
        let s = c.deploy(42, &[1]).unwrap();
        assert_eq!(s.units.iter().filter(|u| u.team_id == 0).count(), 1);
        assert!(c.buy(AiArchetype::Scout).is_err());
        assert!(c.repair(2).is_err());
        assert!(c.settle(false).is_err());
        let result = c.settle(true).unwrap();
        assert_eq!(result.stranded, vec![1]);
        assert_eq!(c.view().fleet[0].id, 2);
        assert!(c.settle(true).is_err());
        assert_eq!(c.buy(AiArchetype::Scout).unwrap(), 3);
    }

    #[test]
    fn stock_loadouts_are_owned_once_and_included_in_purchase_price() {
        let mut c = Campaign::with_capital_and_escorts();
        let rival = Campaign::rival_owner(1);
        let initial_value = c.view().asset_value;
        let mut ids = BTreeSet::new();
        for owner in [&c, &rival] {
            for ship in owner.fleet.values() {
                assert_eq!(ship.value(), price(ship.archetype));
                for point in equipment::hardpoints(ship.archetype) {
                    assert_eq!(ship.modules.get(point.key).map(|m| m.kind), point.stock_kind());
                }
                for module in ship.modules.values() {
                    assert!(ids.insert(module.id));
                    assert_eq!(module.integrity, 100);
                }
            }
        }
        let bought = c.buy(AiArchetype::Dreadnaught).unwrap();
        assert_eq!(c.view().asset_value, initial_value);
        for module in c.fleet[&bought].modules.values() {
            assert!(ids.insert(module.id));
        }
        let engine = c.fleet[&bought].modules["engine-negative-x"].clone();
        c.unfit(bought, "engine-negative-x").unwrap();
        assert_eq!(c.stash[&engine.id], engine);
        assert_eq!(c.view().asset_value, initial_value);
        c.fit(bought, engine.id, "engine-negative-x").unwrap();
        assert_eq!(c.fleet[&bought].modules["engine-negative-x"], engine);
        assert_eq!(c.view().asset_value, initial_value);
        assert!(!c.stash.contains_key(&engine.id));
        // ID exhaustion cannot debit cash, consume a ship ID or install partial stock.
        c.credits = 1000;
        c.next_module_id = u32::MAX - 1;
        let before = serde_json::to_value(c.view()).unwrap();
        let next_ship = c.next_ship_id;
        assert!(c.buy(AiArchetype::Scout).is_err());
        assert_eq!(serde_json::to_value(c.view()).unwrap(), before);
        assert_eq!(c.next_ship_id, next_ship);
        assert_eq!(c.next_module_id, u32::MAX - 1);
    }

    #[test]
    fn upgraded_engines_change_actual_deployed_movement() {
        for (upgrades, expected) in [(1, 4), (2, 6)] {
            let mut c = Campaign::default();
            for point in ["engine-negative-x", "engine-positive-x"].iter().take(upgrades) {
                c.unfit(2, point).unwrap();
                let engine = c.buy_module(ModuleKind::ImprovedPropulsion).unwrap();
                c.fit(2, engine, point).unwrap();
            }
            let snap = c.deploy(42, &[2]).unwrap();
            assert_eq!(
                snap.units.iter().find(|u| u.team_id == 0).unwrap().movement_range,
                expected
            );
        }
    }

    #[test]
    fn deployed_movement_follows_mass_and_thrust() {
        for (removed, expected) in [(0, 3), (1, 1), (2, 0)] {
            let mut c = Campaign::default();
            for point in ["engine-negative-x", "engine-positive-x"].iter().take(removed) {
                c.unfit(2, point).unwrap();
            }
            let snap = c.deploy(42, &[2]).unwrap();
            assert_eq!(snap.units.iter().find(|u| u.team_id == 0).unwrap().movement_range, expected);
        }
        for (kinds, expected) in [
            (vec![ModuleKind::ImprovedPropulsion], 3),
            (vec![ModuleKind::StockEngine, ModuleKind::ImprovedPropulsion], 4),
            (vec![ModuleKind::ImprovedPropulsion, ModuleKind::ImprovedPropulsion], 6),
            (vec![ModuleKind::StockEngine, ModuleKind::StockEngine, ModuleKind::ReinforcedArmour], 2),
        ] {
            assert_eq!(equipment::movement_range(AiArchetype::Dreadnaught, kinds.into_iter()), expected);
        }
    }

    #[test]
    fn engineless_dread_pins_formation_until_detached() {
        let mut c=Campaign::default();
        c.unfit(2,"engine-negative-x").unwrap();
        c.unfit(2,"engine-positive-x").unwrap();
        let snap=c.deploy_formed(42,&[1,2]).unwrap();
        let ids:Vec<_>=snap.units.iter().filter(|u|u.team_id==0).map(|u|u.id).collect();
        let scout=snap.units.iter().find(|u|u.team_id==0&&u.movement_range>0).unwrap();
        let target=snap.extraction_zones[0].cells[0].id.parse().unwrap();
        let status=c.deployment_status().unwrap();
        assert_eq!(status["formations"][0]["movement_range"],0);
        let reply=c.submit_formed(1,0,vec![FormationMove{arrival_heading:None,unit_ids:ids,to_cell_id:target}]).unwrap();
        assert!(matches!(reply,CommandReply::Rejected(RejectedReply{reason:RejectReason::InvalidIntent,..})));
        assert_eq!(c.revision().unwrap(),0);
        assert_eq!(c.deployment_status().unwrap(),status);
        let reply=c.submit_formed(2,0,vec![FormationMove{arrival_heading:None,unit_ids:vec![scout.id],to_cell_id:scout.pos.id.parse().unwrap()}]).unwrap();
        assert!(matches!(reply,CommandReply::Accepted(_)));
        assert_eq!(c.deployment_status().unwrap()["formations"].as_array().unwrap().len(),2);
    }

    #[test]
    fn deployed_weapon_damage_follows_loadout() {
        for removed in 0..=2 {
            let mut c = Campaign::default();
            for point in ["weapon-negative-x", "weapon-positive-x"].iter().take(removed) {
                c.unfit(1, point).unwrap();
            }
            let snap = c.deploy(42, &[1]).unwrap();
            let u = snap.units.iter().find(|u| u.team_id == 0).unwrap();
            assert_eq!(u.attack_damage, 2 - removed as i32);
            assert_eq!(u.loadout.len(), 2 - removed);
            assert_eq!(u.loadout.contains_key("weapon-negative-x"), removed == 0);
            assert_eq!(u.loadout.contains_key("weapon-positive-x"), removed < 2);
            assert_eq!(u.attack_range, if removed == 2 { 0 } else { 7 });
        }
        let mut c = Campaign::default();
        let snap = c.deploy(42, &[2]).unwrap();
        let u = snap.units.iter().find(|u| u.team_id == 0).unwrap();
        assert_eq!((u.attack_damage, u.attack_range), (0, 0));
    }

    #[test]
    fn equipment_ownership_compatibility_and_loss() {
        let mut c = Campaign::default();
        let gun = c.buy_module(ModuleKind::ImprovedWeapon).unwrap();
        let armour = c.buy_module(ModuleKind::ReinforcedArmour).unwrap();
        assert!(c.fit(1, gun, "sensor_mast").is_err());
        assert!(c.fit(1, armour, "weapon-positive-x").is_err());
        assert_eq!(c.view().stash.len(),2);
        c.fit(2, armour, "defence_core").unwrap();
        c.fit(2, gun, "dorsal-positive-x").unwrap();
        assert_eq!(c.repair(2).unwrap(), 16);
        let snap = c.deploy(42, &[2]).unwrap();
        let u = snap.units.iter().find(|u| u.team_id == 0).unwrap();
        assert_eq!(u.hp, 40);
        assert_eq!(u.attack_damage, 6);
        assert!(c.unfit(2, "dorsal-positive-x").is_err());
        let settlement = c.settle(true).unwrap();
        assert_eq!(settlement.equipment_lost_value, 180);
        assert_eq!(settlement.deployed_value, 300);
        assert!(c.view().stash.is_empty());
        assert_eq!(c.view().fleet.len(), 1);
    }

    #[test]
    fn named_mounts_allow_multiple_weapons_and_no_budget() {
        let mut c=Campaign::default();
        let first=c.buy_module(ModuleKind::ImprovedWeapon).unwrap();
        let second=c.buy_module(ModuleKind::ImprovedWeapon).unwrap();
        let cargo=c.buy_module(ModuleKind::CargoExpansion).unwrap();
        c.unfit(1,"weapon-negative-x").unwrap();
        c.unfit(1,"weapon-positive-x").unwrap();
        c.fit(1,first,"weapon-negative-x").unwrap();
        assert!(c.fit(1,second,"weapon-negative-x").is_err());
        assert!(c.fit(1,second,"unknown").is_err());
        c.fit(1,second,"weapon-positive-x").unwrap();
        c.fit(1,cargo,"cargo_bay").unwrap();
        assert_eq!(c.view().fleet[0].modules.len(),3);
        c.unfit(1,"weapon-negative-x").unwrap();
        c.unfit(1,"weapon-positive-x").unwrap();
        assert_eq!(c.view().stash.len(),4);
        assert!(c.stash.contains_key(&first));
        assert!(c.stash.contains_key(&second));
        assert_eq!(c.view().fleet[0].modules.len(),1);
        assert!(c.deploy_formed(42,&[1]).is_ok());
    }

    #[test]
    fn dreadnaught_mounts_can_all_be_occupied_and_emptied() {
        let mut c=Campaign::default();
        c.credits=1000;
        for point in equipment::hardpoints(AiArchetype::Dreadnaught) {
            if c.fleet[&2].modules.contains_key(point.key) { continue; }
            let kind=equipment::CATALOGUE.iter().find(|m| m.slot==point.slot).unwrap().kind;
            let id=c.buy_module(kind).unwrap();
            c.fit(2,id,point.key).unwrap();
        }
        assert_eq!(c.view().fleet[1].modules.len(),9);
        for point in equipment::hardpoints(AiArchetype::Dreadnaught) {
            c.unfit(2,point.key).unwrap();
        }
        assert_eq!(c.view().stash.len(),9);
        assert!(c.view().fleet[1].modules.is_empty());
        assert!(c.deploy_formed(42,&[2]).is_ok());
    }

    #[test]
    fn reclaimed_module_retains_identity_after_wreck() {
        let mut c = Campaign::cash_only();
        let id = c.buy_module(ModuleKind::ImprovedWeapon).unwrap();
        c.fit(2, id, "dorsal-positive-x").unwrap();
        c.deploy(42, &[1, 2]).unwrap();
        let a = c.active.as_mut().unwrap();
        let lost = *a.ships.iter().find(|(_,s)| s.id == 2).unwrap().0;
        let survivor = *a.ships.iter().find(|(_,s)| s.id == 1).unwrap().0;
        let mut log = a.game.as_ref().unwrap().snapshot();
        log.turn = 1;
        log.units.retain(|u| u.team_id != 0);
        log.events = vec![
            SimEvent::UnitDestroyed { unit_id: lost },
            SimEvent::ModuleRecovered { unit_id: survivor, loot_id: 999, module: ModuleCargo { kind: ModuleKind::ImprovedWeapon, integrity: 100, owned_id: Some(id) } },
            SimEvent::UnitExited { unit_id: survivor, exit_id: 1 },
        ];
        a.record(&log);
        a.record(&log); // duplicate reply
        let result = c.settle(false).unwrap();
        assert_eq!(result.module_pickups, 1);
        assert_eq!(result.recovered_modules[0].id, id);
        assert_eq!(result.recovered_modules[0].integrity, 100);
        assert_eq!(c.view().stash.len(), 1);
        assert_eq!(result.equipment_lost_value, 120);
    }

    #[test]
    fn recovered_salvage_can_be_fitted_without_repair() {
        let mut c = Campaign::default();
        c.deploy(42, &[1]).unwrap();
        let a = c.active.as_mut().unwrap();
        // Isolate settlement from tactical movement; real pickup/drop tested in sim.
        a.extracted_modules.push(ModuleCargo { kind: ModuleKind::ImprovedWeapon, integrity: 100, owned_id: None });
        a.module_pickups = 1;
        let s = c.settle(true).unwrap();
        assert_eq!(s.recovered_modules.len(), 1);
        let id = s.recovered_modules[0].id;
        assert_eq!(c.view().credits, STARTING_CREDITS);

        c.fit(2, id, "dorsal-positive-x").unwrap();
        assert!(c.view().stash.is_empty());
        assert_eq!(c.view().fleet[0].modules["dorsal-positive-x"].integrity, 100);
        assert!(c.settle(true).is_err());
    }

    #[test]
    fn formed_campaign_starts_charge_at_body_only_overlap() {
        let mut c=Campaign::default();
        c.deploy_formed(0,&[1,2]).unwrap();
        let game=c.active.as_mut().unwrap().game.as_mut().unwrap();
        let id=game.sim.test_body_only_extraction_zone();
        let snapshot=c.snapshot().unwrap();
        let unit=snapshot.units.iter().find(|u|u.id==id).unwrap();
        assert!(!snapshot.extraction_zones.iter().any(|z|z.cells.iter().any(|p|p.id==unit.pos.id)));
        let reply=c.submit_formation_turn(1,0,super::super::formation::FormationTurn{moves:Vec::new(),extraction:vec![super::super::formation::ExtractionOrder{unit_ids:vec![id],start:true}],loot:Vec::new(),cargo_moves:Vec::new(),cargo_transfers:Vec::new()}).unwrap();
        let CommandReply::Accepted(r)=reply else {panic!("body overlap charge rejected")};
        let log=r.resolved_turn.unwrap();
        assert!(log.extraction_status.iter().any(|s|s.unit_id==id&&s.zone_id.is_some()&&s.progress>0)
            ||log.events.iter().any(|e|matches!(e,SimEvent::UnitExited{unit_id,..} if *unit_id==id)));
    }

    #[test]
    fn deterministic_extraction_preserves_damage_and_repair() {
        let mut c = Campaign::default();
        let max_hp = c.fleet[&1].max_hp();
        let damaged = max_hp - 2;
        c.fleet.get_mut(&1).unwrap().hp = damaged;
        let initial = c.deploy_extraction_fixture().unwrap();
        let scout = initial.units.iter().find(|u| u.team_id == 0).unwrap();
        assert_eq!(scout.hp, damaged);
        let id = scout.id;
        let target = initial.exits[0].pos.id.parse().unwrap();
        let moved = c.submit_formed(1, 0, vec![FormationMove {
            unit_ids: vec![id], to_cell_id: target, arrival_heading: None,
        }]).unwrap();
        assert!(matches!(moved, CommandReply::Accepted(_)));
        let extracted = c.submit_formation_turn(2, 1, super::super::formation::FormationTurn {
            moves: Vec::new(),
            extraction: vec![super::super::formation::ExtractionOrder { unit_ids: vec![id], start: true }],
            loot: Vec::new(), cargo_moves: Vec::new(), cargo_transfers: Vec::new(),
        }).unwrap();
        assert!(matches!(extracted, CommandReply::Accepted(_)));
        let settlement = c.settle(false).unwrap();
        assert_eq!(settlement.returned.len(), 1);
        assert_eq!(settlement.returned[0].id, 1);
        assert_eq!(settlement.returned[0].hp, damaged);
        assert_eq!(c.fleet[&1].hp, damaged);
        let credits = c.credits;
        assert_eq!(c.repair(1).unwrap(), 2 * REPAIR_PER_HP);
        assert_eq!(c.credits, credits - 2 * REPAIR_PER_HP);
        assert_eq!(c.fleet[&1].hp, max_hp);
        let next = c.deploy_formed(43, &[1]).unwrap();
        assert_eq!(next.units.iter().find(|u| u.team_id == 0).unwrap().hp, max_hp);
    }

    #[test]
    fn real_expedition_redeploys_returned_ships_with_damage() {
        let mut c = Campaign::cash_only();
        c.deploy(42, &[1, 2]).unwrap();
        c.set_fleet_profile(crate::game::sim::FleetProfile::ExtractionFirst).unwrap();
        for _ in 0..60 {
            if c.ready_to_settle() { break; }
            c.step_fleet_ai().unwrap();
        }
        let result = c.settle(true).unwrap();
        assert_eq!(result.deployed.len(), result.returned.len() + result.destroyed.len() + result.stranded.len());
        assert_eq!(result.credits_after, STARTING_CREDITS + result.extracted_value);
        assert!(!result.returned.is_empty());
        let ids: Vec<_> = result.returned.iter().map(|s| s.id).collect();
        let next = c.deploy(43, &ids).unwrap();
        for (u, ship) in next.units.iter().filter(|u| u.team_id == 0).zip(&result.returned) {
            assert_eq!(u.hp, ship.hp);
            assert_eq!(u.archetype, ship.archetype);
        }
    }
    #[test]
    fn shared_wreck_transfers_module_between_owners() {
        let mut a = Campaign::rival_owner(0);
        let mut b = Campaign::rival_owner(1);
        let id = a.buy_module(ModuleKind::ImprovedWeapon).unwrap();
        a.fit(2,id,"dorsal-positive-x").unwrap();
        assert_ne!(id,b.buy_module(ModuleKind::ImprovedWeapon).unwrap());
        let rosters = BTreeMap::from([(0,a.shared_roster(&[2]).unwrap()),(1,b.shared_roster(&[1]).unwrap())]);
        let game = Game::new_formed(42,42,&rosters,None,true,&BTreeMap::new(),Some(2));
        let mut log = game.snapshot();
        a.begin_shared(42,0,&[2],&log).unwrap();
        b.begin_shared(42,1,&[1],&log).unwrap();
        let lost = log.units.iter().find(|u| u.team_id==0).unwrap().id;
        let survivor = log.units.iter().find(|u| u.team_id==1).unwrap().id;
        log.turn = 1;
        log.units.clear();
        log.events = vec![
            SimEvent::UnitDestroyed { unit_id:lost },
            SimEvent::ModuleRecovered { unit_id:survivor, loot_id:999, module:ModuleCargo { kind:ModuleKind::ImprovedWeapon, integrity:100, owned_id:Some(id) } },
            SimEvent::UnitExited { unit_id:survivor, exit_id:1 },
        ];
        a.record_shared(&log);
        b.record_shared(&log);
        b.record_shared(&log);
        assert_eq!(a.settle(false).unwrap().equipment_lost_value,120);
        assert_eq!(b.settle(false).unwrap().recovered_modules[0].id,id);
        assert!(a.view().stash.is_empty());
        assert_eq!(a.view().fleet.len(),1);
        assert_eq!(b.view().fleet.len(),2);
        assert_eq!(b.view().stash.len(),2);
    }

}
