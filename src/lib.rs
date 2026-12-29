use std::cell::RefCell;
use wasm_bindgen::prelude::*;

mod game;
mod hex;
#[cfg(not(target_arch = "wasm32"))]
pub mod playtest;
use game::protocol::{CommandReply, RejectReason, RejectedReply, TeamTurnIntent};
use game::system::universe_json;
use game::Game;

thread_local! {
    static GAME: RefCell<Option<Game>> = RefCell::new(None);
    static DEATHMATCH: RefCell<Option<game::campaign::Campaign>> = RefCell::new(None);
    static CAMPAIGN: RefCell<Option<game::campaign::Campaign>> = RefCell::new(None);
}

fn with_game_mut<R>(f: impl FnOnce(&mut Game) -> R) -> Result<R, &'static str> {
    GAME.with(|cell| {
        let mut opt = cell.borrow_mut();
        match opt.as_mut() {
            Some(game) => Ok(f(game)),
            None => Err("game not initialized"),
        }
    })
}

#[wasm_bindgen]
pub fn init_game(seed: u64) {
    GAME.with(|g| {
        *g.borrow_mut() = Some(Game::new(seed));
    });
}

#[wasm_bindgen]
pub fn init_deathmatch(seed: u64) -> String {
    DEATHMATCH.with(|cell| *cell.borrow_mut() = Some(game::campaign::Campaign::deathmatch(seed)));
    campaign_snapshot()
}

#[wasm_bindgen]
pub fn end_deathmatch() {
    DEATHMATCH.with(|cell| *cell.borrow_mut() = None);
}

#[wasm_bindgen]
pub fn revision() -> u64 {
    with_game_mut(|game| game.revision()).unwrap_or_default()
}

#[wasm_bindgen]
pub fn snapshot() -> String {
    match with_game_mut(|game| serde_json::to_string(&game.snapshot())) {
        Ok(Ok(v)) => v,
        Ok(Err(_)) => "{}".to_string(),
        Err(e) => e.to_string(),
    }
}

#[wasm_bindgen]
pub fn submit_team_intent(
    command_id: u64,
    expected_revision: u64,
    team_id: u8,
    intent_json: &str,
) -> String {
    let intent: TeamTurnIntent = match serde_json::from_str(intent_json) {
        Ok(v) => v,
        Err(err) => {
            let current_revision = with_game_mut(|game| game.revision()).unwrap_or_default();
            let reply = CommandReply::Rejected(RejectedReply {
                current_revision,
                reason: RejectReason::InvalidIntent,
                detail: Some(err.to_string()),
            });
            return serde_json::to_string(&reply).unwrap_or_else(|_| "{}".to_string());
        }
    };
    match with_game_mut(|game| {
        serde_json::to_string(&game.submit_team_intent(command_id, expected_revision, team_id, intent))
    }) {
        Ok(Ok(v)) => v,
        Ok(Err(_)) => "{}".to_string(),
        Err(e) => e.to_string(),
    }
}

#[wasm_bindgen]
pub fn greeting() -> String {
    match with_game_mut(|game| game::greeting_for(game)) {
        Ok(v) => v,
        Err(e) => e.to_string(),
    }
}

#[wasm_bindgen]
pub fn generate_universe(seed: u64) -> String {
    universe_json(seed)
}

#[wasm_bindgen]
pub fn hex_grid(radius: u32) -> String {
    hex::grid_json(radius)
}

#[wasm_bindgen]
pub fn hex_window(center_q: i32, center_r: i32, radius: u32) -> String {
    hex::window_json(center_q, center_r, radius)
}

// Separate campaign API: standalone tactical mode remains unchanged.
fn campaign_json<T: serde::Serialize>(f: impl FnOnce(&mut game::campaign::Campaign) -> Result<T, &'static str>) -> String {
    let mut f = Some(f);
    let temporary = DEATHMATCH.with(|cell| {
        cell.borrow_mut().as_mut().map(|campaign| f.take().expect("single dispatch")(campaign))
    });
    let result = match temporary {
        Some(result) => result,
        None => CAMPAIGN.with(|cell| {
            cell.borrow_mut().as_mut().ok_or("campaign not initialized").and_then(f.take().expect("single dispatch"))
        }),
    };
    match result {
        Ok(value) => serde_json::json!({"ok": true, "value": value}).to_string(),
        Err(error) => serde_json::json!({"ok": false, "error": error}).to_string(),
    }
}

#[wasm_bindgen]
pub fn init_campaign() -> String {
    end_deathmatch();
    CAMPAIGN.with(|cell| *cell.borrow_mut() = Some(game::campaign::Campaign::default()));
    campaign_state()
}

#[wasm_bindgen]
pub fn init_capital_campaign() -> String {
    end_deathmatch();
    CAMPAIGN.with(|cell| *cell.borrow_mut() = Some(game::campaign::Campaign::with_capital_ship()));
    campaign_state()
}

#[wasm_bindgen]
pub fn init_capital_campaign_fixture() -> String {
    end_deathmatch();
    CAMPAIGN.with(|cell| *cell.borrow_mut() = Some(game::campaign::Campaign::with_capital_and_escorts()));
    campaign_state()
}

#[wasm_bindgen]
pub fn campaign_deploy_capital_pose_fixture()->String {
    campaign_json(|c|c.deploy_capital_pose_fixture())
}

#[wasm_bindgen]
pub fn campaign_deploy_contact_fixture()->String {
    campaign_json(|c|c.deploy_contact_fixture())
}

#[wasm_bindgen]
pub fn campaign_deploy_extraction_fixture()->String {
    campaign_json(|c|c.deploy_extraction_fixture())
}

#[wasm_bindgen]
pub fn campaign_deploy_salvage_approach_fixture()->String {
    campaign_json(|c|c.deploy_salvage_approach_fixture())
}
#[wasm_bindgen]
pub fn campaign_deploy_credit_stacking_fixture()->String {
    campaign_json(|c|c.deploy_credit_stacking_fixture())
}

#[wasm_bindgen]
pub fn campaign_deploy_combat_fixture()->String {
    campaign_json(|c|c.deploy_combat_fixture())
}

#[wasm_bindgen]
pub fn campaign_deploy_equipment_recovery_fixture()->String {
    campaign_json(|c|c.deploy_equipment_recovery_fixture())
}

#[wasm_bindgen]
pub fn campaign_deploy_all_in(seed: u64, escorts_json: &str) -> String {
    campaign_json(|c| {
        let ids: Vec<u32> = serde_json::from_str(escorts_json).map_err(|_| "invalid ship IDs")?;
        c.deploy_all_in(seed, &ids)
    })
}

#[wasm_bindgen]
pub fn campaign_state() -> String {
    campaign_json(|c| Ok(c.view()))
}

#[wasm_bindgen]
pub fn campaign_deploy(seed: u64, ship_ids_json: &str) -> String {
    campaign_json(|c| {
        let ids: Vec<u32> = serde_json::from_str(ship_ids_json).map_err(|_| "invalid ship IDs")?;
        c.deploy(seed, &ids)
    })
}

#[wasm_bindgen]
pub fn campaign_set_loadout_group(ship_id:u32,group:u32)->String{
    campaign_json(|c|c.set_loadout_group(ship_id,group))
}

#[wasm_bindgen]
pub fn campaign_enable_god_mode()->String{
    campaign_json(|c|c.enable_god_mode())
}

#[wasm_bindgen]
pub fn campaign_deploy_without_enemies(seed:u64,ship_ids_json:&str,epic_loot:bool)->String{
    campaign_json(|c|{
        let ids:Vec<u32>=serde_json::from_str(ship_ids_json).map_err(|_|"invalid ship IDs")?;
        c.deploy_without_enemies(seed,&ids,epic_loot)
    })
}

#[wasm_bindgen]
pub fn campaign_deploy_epic_loot(seed:u64,ship_ids_json:&str)->String{
    campaign_json(|c|{
        let ids:Vec<u32>=serde_json::from_str(ship_ids_json).map_err(|_|"invalid ship IDs")?;
        c.deploy_epic_loot(seed,&ids)
    })
}

#[wasm_bindgen]
pub fn campaign_deploy_formed(seed:u64,ship_ids_json:&str)->String{
    campaign_json(|c|{
        let ids:Vec<u32>=serde_json::from_str(ship_ids_json).map_err(|_|"invalid ship IDs")?;
        c.deploy_formed(seed,&ids)
    })
}

#[wasm_bindgen]
pub fn campaign_submit_formed(command_id:u64,expected_revision:u64,orders_json:&str)->String{
    campaign_json(|c|{
        // Accept the original movement-only array for native callers.
        if let Ok(orders)=serde_json::from_str::<Vec<game::formation::FormationMove>>(orders_json) {
            c.submit_formed(command_id,expected_revision,orders)
        } else {
            let turn=serde_json::from_str::<game::formation::FormationTurn>(orders_json).map_err(|_|"invalid formation orders")?;
            c.submit_formation_turn(command_id,expected_revision,turn)
        }
    })
}

#[wasm_bindgen]
pub fn campaign_set_preferred_target(expected_revision:u64,unit_ids_json:&str,target:Option<u32>)->String{
    campaign_json(|c|{
        let ids=serde_json::from_str::<Vec<u32>>(unit_ids_json).map_err(|_|"invalid targeting ships")?;
        c.set_preferred_target(expected_revision,&ids,target)
    })
}

#[wasm_bindgen]
pub fn campaign_cargo_action(expected_revision:u64,action_json:&str)->String{
    campaign_json(|c|{
        let action=serde_json::from_str::<game::formation::CargoAction>(action_json).map_err(|_|"invalid cargo action")?;
        c.cargo_action(expected_revision,action)
    })
}

#[wasm_bindgen]
pub fn campaign_preview_reachability(request_json:&str)->String{
    campaign_json(|c|{
        let request=serde_json::from_str::<game::sim::ReachabilityRequest>(request_json).map_err(|_|"invalid reachability request")?;
        c.preview_reachability(&request)
    })
}

#[wasm_bindgen]
pub fn campaign_preview_route(request_json:&str)->String{
    campaign_json(|c|{
        let request=serde_json::from_str::<game::sim::RouteRequest>(request_json).map_err(|_|"invalid route request")?;
        c.preview_route(&request)
    })
}

#[wasm_bindgen]
pub fn campaign_preview_salvage_approach(request_json:&str)->String{
    campaign_json(|c|{
        let request=serde_json::from_str::<game::sim::SalvageApproachRequest>(request_json).map_err(|_|"invalid salvage approach request")?;
        c.preview_salvage_approach(&request)
    })
}

#[wasm_bindgen]
pub fn campaign_snapshot() -> String {
    campaign_json(|c| c.snapshot().ok_or("no active expedition"))
}

#[wasm_bindgen]
pub fn campaign_submit(command_id: u64, expected_revision: u64, intent_json: &str) -> String {
    campaign_json(|c| {
        let intent: TeamTurnIntent = serde_json::from_str(intent_json).map_err(|_| "invalid intent JSON")?;
        c.submit(command_id, expected_revision, intent)
    })
}

#[wasm_bindgen]
pub fn campaign_settle(abandon: bool) -> String {
    campaign_json(|c| c.settle(abandon))
}

#[wasm_bindgen]
pub fn campaign_repair(ship_id: u32) -> String {
    campaign_json(|c| c.repair(ship_id))
}

#[wasm_bindgen]
pub fn campaign_buy(archetype: &str) -> String {
    campaign_json(|c| {
        let kind = match archetype {
            "scout" => game::sim::AiArchetype::Scout,
            "dreadnaught" => game::sim::AiArchetype::Dreadnaught,
            _ => return Err("unknown archetype"),
        };
        c.buy(kind)
    })
}

#[wasm_bindgen]
pub fn equipment_catalogue() -> String {
    use game::{equipment,sim::AiArchetype};
    serde_json::json!({
        "modules": equipment::CATALOGUE,
        "hardpoints": {
            "scout": equipment::hardpoints(AiArchetype::Scout),
            "dreadnaught": equipment::hardpoints(AiArchetype::Dreadnaught),
            "capital": equipment::hardpoints(AiArchetype::Capital)
        }
    }).to_string()
}

#[wasm_bindgen]
pub fn campaign_buy_module(kind: &str) -> String {
    campaign_json(|c| {
        let kind = serde_json::from_value(serde_json::Value::String(kind.to_owned())).map_err(|_| "unknown module")?;
        c.buy_module(kind)
    })
}

#[wasm_bindgen]
pub fn campaign_fit(ship_id: u32, module_id: u32, hardpoint: &str) -> String {
    campaign_json(|c| c.fit(ship_id, module_id, hardpoint))
}

#[wasm_bindgen]
pub fn campaign_unfit(ship_id: u32, hardpoint: &str) -> String {
    campaign_json(|c| c.unfit(ship_id, hardpoint))
}

#[wasm_bindgen]
pub fn campaign_carried_modules() -> String {
    campaign_json(|c| Ok(c.carried_modules()))
}

#[wasm_bindgen]
pub fn campaign_revision() -> String {
    campaign_json(|c| c.revision().map(|r| r.to_string()))
}
#[wasm_bindgen]
pub fn campaign_deployment_status() -> String {
    campaign_json(|c| c.deployment_status())
}
#[wasm_bindgen]
pub fn campaign_hull_catalogue() -> String {
    use game::campaign::{price,bare_price,max_hp,MAX_FLEET,REPAIR_PER_HP};
    use game::sim::AiArchetype::*;
    serde_json::json!({
        "hulls": [
            {"archetype":Scout,"price":price(Scout),"bare_price":bare_price(Scout),"max_hp":max_hp(Scout),"purchasable":true},
            {"archetype":Dreadnaught,"price":price(Dreadnaught),"bare_price":bare_price(Dreadnaught),"max_hp":max_hp(Dreadnaught),"purchasable":true},
            {"archetype":Capital,"price":price(Capital),"bare_price":bare_price(Capital),"max_hp":max_hp(Capital),"purchasable":false}
        ],
        "max_fleet":MAX_FLEET,"repair_per_hp":REPAIR_PER_HP
    }).to_string()
}

#[wasm_bindgen]
pub fn weapon_envelope(request_json: &str) -> String {
    match game::sim::weapon_envelope_json(request_json) {
        Ok(value) => serde_json::json!({"ok":true,"value":value}).to_string(),
        Err(error) => serde_json::json!({"ok":false,"error":error}).to_string(),
    }
}

#[wasm_bindgen]
pub fn fitted_weapon_sectors(request_json: &str) -> String {
    use game::{equipment, sim::AiArchetype};
    #[derive(serde::Deserialize)]
    struct Request {
        archetype: String,
        modules: Vec<(String, equipment::ModuleKind)>,
    }
    let Ok(request) = serde_json::from_str::<Request>(request_json) else {
        return serde_json::json!({"ok":false,"error":"invalid fitted weapon request"}).to_string();
    };
    let mut sockets = std::collections::HashSet::new();
    if request.modules.iter().any(|(key,_)| !sockets.insert(key)) {
        return serde_json::json!({"ok":false,"error":"duplicate socket"}).to_string();
    }
    let hull = match request.archetype.as_str() {
        "scout" => AiArchetype::Scout,
        "dreadnaught" => AiArchetype::Dreadnaught,
        "capital" => AiArchetype::Capital,
        _ => return serde_json::json!({"ok":false,"error":"unknown archetype"}).to_string(),
    };
    let sectors: Vec<_> = equipment::fitted_weapons(hull,
        request.modules.iter().map(|(key,kind)| (key.as_str(), *kind)))
        .map(|weapon| serde_json::json!({
            "socket": weapon.socket,
            "yaw_degrees": weapon.yaw_degrees,
            "arc_degrees": weapon.arc_degrees,
            "damage_profile": weapon.radial_damage_profile()
        })).collect();
    serde_json::json!({"ok":true,"value":sectors}).to_string()
}


#[cfg(test)]
mod deathmatch_api_tests {
    use super::*;

    #[test]
    fn deathmatch_initialisation_preserves_campaign() {
        init_campaign();
        let before = campaign_state();
        let reply: serde_json::Value = serde_json::from_str(&init_deathmatch(42)).unwrap();
        assert_eq!(reply["ok"], true);
        let arena = reply["value"].clone();
        assert_eq!(arena["grid_radius"].as_u64(), Some(8));
        assert_eq!(arena["teams"].as_array().unwrap().len(), 2);
        assert!(arena["extraction_zones"].as_array().unwrap().is_empty());
        assert_eq!(serde_json::from_str::<serde_json::Value>(&campaign_snapshot()).unwrap()["value"], arena);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&init_deathmatch(42)).unwrap()["value"], arena);
        end_deathmatch();
        assert_eq!(campaign_state(), before);
    }
}
