use open_optcg_compact::{
    compact_decision_from_observation, dominance_predicate_from_observation,
    legal_actions_protocol, observe_protocol, privileged_features as rust_privileged_features,
    pruned_actions_from_observation, CompactAssets, CompactFeatures,
};
use open_optcg_engine::battle::battle_attack_power as rust_battle_attack_power;
use open_optcg_engine::bundle::CardDefinition;
use open_optcg_engine::canonical::hash_state as rust_hash_state;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::don::field_don_count as rust_field_don_count;
use open_optcg_engine::engine::{
    apply_action_checked, apply_action_checked_stateless, can_attack as rust_can_attack,
    can_leader_attack as rust_can_leader_attack,
    could_attack_this_turn as rust_could_attack_this_turn,
};
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::invariants::assert_game_state_invariants as rust_assert_invariants;
use open_optcg_engine::mechanic_conditions::don_power_applies as rust_don_power_applies;
use open_optcg_engine::mechanic_dsl::{Keyword, PlayerId};
use open_optcg_engine::model::{GameState, PlayersPair};
use open_optcg_engine::program_analysis::counter_event_power as rust_counter_event_power;
use open_optcg_engine::recorded_shuffle::validate_recorded_orders;
use open_optcg_engine::static_eval::{
    cost_of, current_power as rust_current_power, has_keyword as rust_has_keyword,
    has_leader_keyword, leader_effects_negated as rust_leader_effects_negated,
    play_cost_from_hand as rust_play_cost_from_hand,
};
use open_optcg_scorer::{load_compact as rust_load_compact, CompactModel};
use open_optcg_search::{search_choose_from_state, SearchConfig};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

struct EngineRuntime {
    db: CardDb,
    assets: Option<CompactAssets>,
    games: FxHashMap<String, GameState>,
    scorers: FxHashMap<u32, (CompactModel, Option<CompactAssets>)>,
    next_scorer_id: u32,
}

thread_local! {
    static RUNTIME: RefCell<Option<EngineRuntime>> = const { RefCell::new(None) };
}

fn jserr(msg: impl Into<String>) -> JsError {
    JsError::new(&msg.into())
}

fn with_runtime<R>(f: impl FnOnce(&EngineRuntime) -> Result<R, JsError>) -> Result<R, JsError> {
    RUNTIME.with(|cell| {
        let borrow = cell.borrow();
        let rt = borrow
            .as_ref()
            .ok_or_else(|| jserr("ENGINE_NOT_INITIALIZED"))?;
        f(rt)
    })
}

fn with_runtime_mut<R>(
    f: impl FnOnce(&mut EngineRuntime) -> Result<R, JsError>,
) -> Result<R, JsError> {
    RUNTIME.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let rt = borrow
            .as_mut()
            .ok_or_else(|| jserr("ENGINE_NOT_INITIALIZED"))?;
        f(rt)
    })
}

fn parse_pid(s: &str) -> PlayerId {
    if s == "p2" {
        PlayerId::P2
    } else {
        PlayerId::P1
    }
}

fn parse_keyword(s: &str) -> Option<Keyword> {
    match s {
        "Blocker" => Some(Keyword::Blocker),
        "Rush" => Some(Keyword::Rush),
        "Rush: Character" => Some(Keyword::RushCharacter),
        "Banish" => Some(Keyword::Banish),
        "Unblockable" => Some(Keyword::Unblockable),
        "Double Attack" => Some(Keyword::DoubleAttack),
        _ => None,
    }
}

fn parse_deck(v: &Value) -> Result<ResolvedDeck, JsError> {
    let leader = v
        .get("leader")
        .and_then(Value::as_str)
        .ok_or_else(|| jserr("INVALID_DECK: missing leader"))?
        .to_string();
    let cards = v
        .get("cards")
        .and_then(Value::as_array)
        .ok_or_else(|| jserr("INVALID_DECK: missing cards"))?
        .iter()
        .map(|c| {
            c.as_str()
                .map(str::to_string)
                .ok_or_else(|| jserr("INVALID_DECK: non-string card"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let seed_key = v.get("seedKey").and_then(Value::as_str).map(str::to_string);
    Ok(ResolvedDeck {
        leader,
        cards,
        seed_key,
    })
}

fn parse_recorded_shuffles(v: Option<&Value>) -> Option<PlayersPair<Vec<Vec<String>>>> {
    let obj = v?.as_object()?;
    let parse_side = |key: &str| -> Vec<Vec<String>> {
        obj.get(key)
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .map(|row| {
                        row.as_array()
                            .map(|items| {
                                items
                                    .iter()
                                    .filter_map(|s| s.as_str().map(str::to_string))
                                    .collect()
                            })
                            .unwrap_or_default()
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    Some(PlayersPair {
        p1: parse_side("p1"),
        p2: parse_side("p2"),
    })
}

fn create_state_from_json(db: &CardDb, input_json: &str) -> Result<GameState, JsError> {
    let v: Value =
        serde_json::from_str(input_json).map_err(|e| jserr(format!("CREATE_GAME_PARSE: {e}")))?;
    let game_id = v
        .get("gameId")
        .and_then(Value::as_str)
        .ok_or_else(|| jserr("CREATE_GAME: missing gameId"))?;
    let seed = v
        .get("seed")
        .and_then(Value::as_str)
        .ok_or_else(|| jserr("CREATE_GAME: missing seed"))?;
    let p1 = parse_deck(v.get("p1").ok_or_else(|| jserr("missing p1"))?)?;
    let p2 = parse_deck(v.get("p2").ok_or_else(|| jserr("missing p2"))?)?;
    let seed_mode = match v.get("seedMode").and_then(Value::as_str) {
        Some("matchup") => SeedMode::Matchup,
        _ => SeedMode::Seat,
    };
    let starting_player = match v.get("startingPlayer").and_then(Value::as_str) {
        Some("p2") => StartingPlayer::Fixed(PlayerId::P2),
        Some("random") => StartingPlayer::Random,
        _ => StartingPlayer::Fixed(PlayerId::P1),
    };
    let time_limit = v
        .get("timeLimit")
        .and_then(|t| t.get("turns"))
        .and_then(Value::as_u64)
        .map(|t| t as u32);
    if time_limit == Some(0) {
        return Err(jserr("INVALID_TIME_LIMIT: turns must be >= 1"));
    }
    let recorded_shuffles = parse_recorded_shuffles(v.get("recordedShuffles"));
    if let Some(ref rs) = recorded_shuffles {
        validate_recorded_orders(&p1.cards, &rs.p1).map_err(jserr)?;
        validate_recorded_orders(&p2.cards, &rs.p2).map_err(jserr)?;
    }
    Ok(create_game_with_db(
        db,
        &CreateGameInput {
            game_id,
            p1: &p1,
            p2: &p2,
            seed,
            seed_mode,
            starting_player,
            time_limit,
            recorded_shuffles,
        },
    ))
}

fn parse_state(state_json: &str) -> Result<GameState, JsError> {
    serde_json::from_str(state_json).map_err(|e| jserr(format!("STATE_PARSE: {e}")))
}

fn serialize_state(state: &GameState) -> Result<String, JsError> {
    serde_json::to_string(state).map_err(|e| jserr(format!("STATE_SER: {e}")))
}

#[wasm_bindgen]
pub fn init(bundle_json: &str, compact_assets_json: Option<String>) -> Result<(), JsError> {
    let db =
        CardDb::from_bundle_json(bundle_json).map_err(|e| jserr(format!("BUNDLE_PARSE: {e}")))?;
    let assets = match compact_assets_json {
        Some(raw) => Some(
            CompactAssets::from_json_str(&raw)
                .map_err(|e| jserr(format!("COMPACT_ASSETS_PARSE: {e}")))?,
        ),
        None => None,
    };
    RUNTIME.with(|cell| {
        let mut borrow = cell.borrow_mut();
        if let Some(rt) = borrow.as_mut() {
            rt.db = db;
            rt.assets = assets;
        } else {
            *borrow = Some(EngineRuntime {
                db,
                assets,
                games: FxHashMap::default(),
                scorers: FxHashMap::default(),
                next_scorer_id: 1,
            });
        }
    });
    Ok(())
}

#[wasm_bindgen]
pub fn set_compact_assets(compact_assets_json: &str) -> Result<(), JsError> {
    let assets = CompactAssets::from_json_str(compact_assets_json)
        .map_err(|e| jserr(format!("COMPACT_ASSETS_PARSE: {e}")))?;
    with_runtime_mut(|rt| {
        for (model, bound) in rt.scorers.values_mut() {
            *bound = Some(assets.clone_with_card_rows(model.card_rows().clone()));
        }
        rt.assets = Some(assets);
        Ok(())
    })
}

#[wasm_bindgen]
pub fn register_cards(cards_json: &str) -> Result<(), JsError> {
    let cards: Vec<CardDefinition> = serde_json::from_str(cards_json)
        .map_err(|e| jserr(format!("REGISTER_CARDS_PARSE: {e}")))?;
    with_runtime_mut(|rt| rt.db.register_cards(cards).map_err(jserr))
}

#[wasm_bindgen]
pub fn set_printed_text(text_json: &str) -> Result<(), JsError> {
    let raw: BTreeMap<String, Value> =
        serde_json::from_str(text_json).map_err(|e| jserr(format!("PRINTED_TEXT_PARSE: {e}")))?;
    let mut map = BTreeMap::new();
    for (cn, entry) in raw {
        let effect = entry
            .get("effect")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let trigger = entry
            .get("trigger")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        map.insert(cn, (effect, trigger));
    }
    with_runtime_mut(|rt| {
        rt.db.set_printed_text(map);
        Ok(())
    })
}

#[wasm_bindgen]
pub fn clear_printed_text() -> Result<(), JsError> {
    with_runtime_mut(|rt| {
        rt.db.clear_printed_text();
        Ok(())
    })
}

#[wasm_bindgen]
pub fn create_game(input_json: &str) -> Result<String, JsError> {
    with_runtime(|rt| serialize_state(&create_state_from_json(&rt.db, input_json)?))
}

#[wasm_bindgen]
pub fn get_legal_actions(state_json: &str, player_id: &str) -> Result<String, JsError> {
    with_runtime(|rt| {
        let mut state = parse_state(state_json)?;
        let pid = parse_pid(player_id);
        if state.phase == open_optcg_engine::model::Phase::Finished || pid != state.active_player {
            return Ok("[]".to_string());
        }
        let actions = legal_actions_protocol(&mut state, pid, &rt.db);
        serde_json::to_string(&actions).map_err(|e| jserr(format!("LEGAL_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn observe(
    state_json: &str,
    viewer: &str,
    legal_actions_json: Option<String>,
) -> Result<String, JsError> {
    with_runtime(|rt| {
        let mut state = parse_state(state_json)?;
        let precomputed = match legal_actions_json {
            Some(raw) => Some(
                serde_json::from_str::<Vec<Value>>(&raw)
                    .map_err(|e| jserr(format!("LEGAL_PARSE: {e}")))?,
            ),
            None => None,
        };
        let obs = observe_protocol(&mut state, parse_pid(viewer), &rt.db, precomputed);
        serde_json::to_string(&obs).map_err(|e| jserr(format!("OBS_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn apply_action(
    state_json: &str,
    revision: u32,
    action_type: &str,
    action_id: &str,
) -> Result<String, JsError> {
    with_runtime(|rt| {
        let current = parse_state(state_json)?;
        let (next, events) =
            apply_action_checked_stateless(&current, revision, action_type, action_id, &rt.db)
                .map_err(jserr)?;
        let out = json!({ "state": next, "events": events });
        serde_json::to_string(&out).map_err(|e| jserr(format!("APPLY_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn assert_game_state_invariants(
    state_json: &str,
    exact_don_count: bool,
    unique_identities: bool,
) -> Result<(), JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        rust_assert_invariants(&state, exact_don_count, unique_identities, &rt.db)
            .map_err(|e| jserr(e.to_string()))
    })
}

#[wasm_bindgen]
pub fn hash_state(value_json: &str) -> Result<String, JsError> {
    let val: Value =
        serde_json::from_str(value_json).map_err(|e| jserr(format!("HASH_PARSE: {e}")))?;
    Ok(rust_hash_state(&val))
}

#[wasm_bindgen]
pub fn service_create(input_json: &str, slot_key: Option<String>) -> Result<String, JsError> {
    with_runtime_mut(|rt| {
        let mut state = create_state_from_json(&rt.db, input_json)?;
        let key = slot_key.unwrap_or_else(|| state.game_id.clone());
        let active = state.active_player;
        let obs = observe_protocol(&mut state, active, &rt.db, None);
        rt.games.insert(key, state);
        serde_json::to_string(&obs).map_err(|e| jserr(format!("OBS_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn service_observe(game_id: &str, viewer: &str) -> Result<String, JsError> {
    with_runtime_mut(|rt| {
        let EngineRuntime { db, games, .. } = rt;
        let state = games.get_mut(game_id).ok_or_else(|| {
            jserr(format!(
                "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
            ))
        })?;
        let obs = observe_protocol(state, parse_pid(viewer), db, None);
        serde_json::to_string(&obs).map_err(|e| jserr(format!("OBS_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn service_act(game_id: &str, revision: u32, action_id: &str) -> Result<String, JsError> {
    with_runtime_mut(|rt| {
        let EngineRuntime { db, games, .. } = rt;
        let current = games.get(game_id).ok_or_else(|| {
            jserr(format!(
                "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
            ))
        })?;
        let (mut next, events) =
            apply_action_checked(current, revision, "", action_id, db).map_err(jserr)?;
        let active = next.active_player;
        let obs = observe_protocol(&mut next, active, db, None);
        let out = json!({ "obs": obs, "events": events });
        games.insert(game_id.to_string(), next);
        serde_json::to_string(&out).map_err(|e| jserr(format!("ACT_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn service_simulate(game_id: &str, viewer: &str, action_id: &str) -> Result<String, JsError> {
    with_runtime(|rt| {
        let current = rt.games.get(game_id).ok_or_else(|| {
            jserr(format!(
                "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
            ))
        })?;
        let (mut next, events) =
            apply_action_checked(current, current.revision, "", action_id, &rt.db)
                .map_err(jserr)?;
        let obs = observe_protocol(&mut next, parse_pid(viewer), &rt.db, None);
        let out = json!({ "obs": obs, "events": events });
        serde_json::to_string(&out).map_err(|e| jserr(format!("SIM_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn service_save(game_id: &str) -> Result<String, JsError> {
    with_runtime(|rt| {
        let state = rt.games.get(game_id).ok_or_else(|| {
            jserr(format!(
                "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
            ))
        })?;
        serialize_state(state)
    })
}

#[wasm_bindgen]
pub fn service_restore(state_json: &str, slot_key: Option<String>) -> Result<String, JsError> {
    with_runtime_mut(|rt| {
        let mut state = parse_state(state_json)?;
        rust_assert_invariants(&state, true, true, &rt.db).map_err(|e| jserr(e.to_string()))?;
        let game_id = state.game_id.clone();
        let key = slot_key.unwrap_or_else(|| game_id.clone());
        if rt.games.contains_key(&key) {
            return Err(jserr(format!(
                "ENGINE_ERROR:ILLEGAL_ACTION:Game {game_id} is already running here."
            )));
        }
        let active = state.active_player;
        let obs = observe_protocol(&mut state, active, &rt.db, None);
        rt.games.insert(key, state);
        serde_json::to_string(&obs).map_err(|e| jserr(format!("OBS_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn service_drop(game_id: &str) -> Result<(), JsError> {
    with_runtime_mut(|rt| {
        rt.games.remove(game_id);
        Ok(())
    })
}

#[wasm_bindgen]
pub fn current_power(
    state_json: &str,
    player_id: &str,
    instance_id: &str,
    include_attached_don: bool,
) -> Result<i64, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        Ok(rust_current_power(
            &state,
            parse_pid(player_id),
            instance_id,
            include_attached_don,
            &rt.db,
        ))
    })
}

#[wasm_bindgen]
pub fn effective_cost(
    state_json: &str,
    player_id: &str,
    instance_id: &str,
) -> Result<i64, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        let pid = parse_pid(player_id);
        let p = state.players.get(pid);
        if let Some(bc) = p.board.iter().find(|c| c.instance_id == instance_id) {
            let inst = open_optcg_engine::model::CardInstance {
                instance_id: bc.instance_id.clone(),
                card_number: bc.card_number.clone(),
                face_up: bc.face_up,
            };
            return Ok(cost_of(&state, pid, &inst, Some(bc), &rt.db));
        }
        if let Some(c) = p.hand.iter().find(|c| c.instance_id == instance_id) {
            return Ok(cost_of(&state, pid, c, None, &rt.db));
        }
        if let Some(c) = p.trash.iter().find(|c| c.instance_id == instance_id) {
            return Ok(cost_of(&state, pid, c, None, &rt.db));
        }
        Err(jserr(format!("MISSING_CARD: {instance_id}")))
    })
}

#[wasm_bindgen]
pub fn has_keyword(
    state_json: &str,
    player_id: &str,
    instance_id: &str,
    keyword: &str,
) -> Result<bool, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        let pid = parse_pid(player_id);
        let Some(kw) = parse_keyword(keyword) else {
            return Ok(false);
        };
        if instance_id == format!("{}-leader", pid.as_str()) {
            return Ok(has_leader_keyword(&state, pid, kw, &rt.db));
        }
        let Some(bc) = state
            .players
            .get(pid)
            .board
            .iter()
            .find(|c| c.instance_id == instance_id)
        else {
            return Ok(false);
        };
        Ok(rust_has_keyword(&state, pid, bc, kw, &rt.db))
    })
}

#[wasm_bindgen]
pub fn can_attack(state_json: &str, player_id: &str, instance_id: &str) -> Result<bool, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        let pid = parse_pid(player_id);
        if state.phase != open_optcg_engine::model::Phase::Main || state.active_player != pid {
            return Ok(false);
        }
        if instance_id == format!("{}-leader", pid.as_str()) {
            return Ok(rust_can_leader_attack(&state, pid, &rt.db));
        }
        let Some(bc) = state
            .players
            .get(pid)
            .board
            .iter()
            .find(|c| c.instance_id == instance_id)
        else {
            return Ok(false);
        };
        Ok(rust_can_attack(&state, pid, bc, &rt.db))
    })
}

#[wasm_bindgen]
pub fn could_attack_this_turn(
    state_json: &str,
    player_id: &str,
    instance_id: &str,
) -> Result<bool, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        Ok(rust_could_attack_this_turn(
            &state,
            parse_pid(player_id),
            instance_id,
            &rt.db,
        ))
    })
}

#[wasm_bindgen]
pub fn play_cost_from_hand(
    state_json: &str,
    player_id: &str,
    card_number: &str,
    printed_cost: i64,
) -> Result<i64, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        Ok(rust_play_cost_from_hand(
            &state,
            parse_pid(player_id),
            card_number,
            printed_cost,
            &rt.db,
        ))
    })
}

#[wasm_bindgen]
pub fn battle_attack_power(state_json: &str) -> Result<i64, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        Ok(rust_battle_attack_power(&state, &rt.db))
    })
}

#[wasm_bindgen]
pub fn don_power_applies(state_json: &str, player_id: &str) -> Result<bool, JsError> {
    let state = parse_state(state_json)?;
    Ok(rust_don_power_applies(&state, parse_pid(player_id)))
}

#[wasm_bindgen]
pub fn field_don_count(state_json: &str, player_id: &str) -> Result<u32, JsError> {
    let state = parse_state(state_json)?;
    Ok(rust_field_don_count(&state, parse_pid(player_id)) as u32)
}

#[wasm_bindgen]
pub fn counter_event_power(
    state_json: &str,
    player_id: &str,
    card_number: &str,
) -> Result<Option<i64>, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        Ok(rust_counter_event_power(
            &state,
            parse_pid(player_id),
            card_number,
            &rt.db,
        ))
    })
}

#[wasm_bindgen]
pub fn leader_effects_negated(state_json: &str, player_id: &str) -> Result<bool, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        Ok(rust_leader_effects_negated(
            &state,
            parse_pid(player_id),
            &rt.db,
        ))
    })
}

#[wasm_bindgen]
pub fn pruned_actions_json(obs_json: &str) -> Result<Vec<u32>, JsError> {
    with_runtime(|rt| {
        let assets = rt
            .assets
            .as_ref()
            .ok_or_else(|| jserr("COMPACT_ASSETS_NOT_INITIALIZED"))?;
        let obs: Value =
            serde_json::from_str(obs_json).map_err(|e| jserr(format!("OBS_PARSE: {e}")))?;
        Ok(pruned_actions_from_observation(&obs, &rt.db, assets)
            .into_iter()
            .map(|i| i as u32)
            .collect())
    })
}

#[wasm_bindgen]
pub fn dominance_predicate(
    predicate: &str,
    action_json: &str,
    obs_json: &str,
) -> Result<bool, JsError> {
    with_runtime(|rt| {
        let assets = rt
            .assets
            .as_ref()
            .ok_or_else(|| jserr("COMPACT_ASSETS_NOT_INITIALIZED"))?;
        let action: Value =
            serde_json::from_str(action_json).map_err(|e| jserr(format!("ACTION_PARSE: {e}")))?;
        let obs: Value =
            serde_json::from_str(obs_json).map_err(|e| jserr(format!("OBS_PARSE: {e}")))?;
        Ok(dominance_predicate_from_observation(
            predicate, &action, &obs, &rt.db, assets,
        ))
    })
}

#[wasm_bindgen]
pub fn compact_decision_json(
    obs_json: &str,
    offered_json: &str,
    rows_json: Option<String>,
    own_deck_json: Option<String>,
    features_json: Option<String>,
) -> Result<String, JsError> {
    with_runtime(|rt| {
        let assets = rt
            .assets
            .as_ref()
            .ok_or_else(|| jserr("COMPACT_ASSETS_NOT_INITIALIZED"))?;
        let obs: Value =
            serde_json::from_str(obs_json).map_err(|e| jserr(format!("OBS_PARSE: {e}")))?;
        let offered: Vec<Value> =
            serde_json::from_str(offered_json).map_err(|e| jserr(format!("OFFERED_PARSE: {e}")))?;
        let rows: Option<FxHashMap<String, i32>> = match rows_json {
            Some(raw) => {
                Some(serde_json::from_str(&raw).map_err(|e| jserr(format!("ROWS_PARSE: {e}")))?)
            }
            None => None,
        };
        let own_deck: Option<FxHashMap<String, i32>> = match own_deck_json {
            Some(raw) => {
                Some(serde_json::from_str(&raw).map_err(|e| jserr(format!("DECK_PARSE: {e}")))?)
            }
            None => None,
        };
        let features = match features_json {
            Some(raw) => {
                let fv: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                CompactFeatures {
                    next_don: fv.get("nextDon").and_then(Value::as_bool).unwrap_or(false),
                    life_order: fv
                        .get("lifeOrder")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    replacements: fv
                        .get("replacements")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    v8_inputs: fv.get("v8Inputs").and_then(Value::as_bool).unwrap_or(false),
                }
            }
            None => CompactFeatures::default(),
        };
        let enc = compact_decision_from_observation(
            &obs,
            &offered,
            rows.as_ref(),
            own_deck.as_ref(),
            features,
            &rt.db,
            assets,
        );
        let out = json!({
            "global": enc.global,
            "cards": enc.cards,
            "options": enc.options,
            "cardWidth": enc.card_width,
            "optionWidth": enc.option_width,
        });
        serde_json::to_string(&out).map_err(|e| jserr(format!("COMPACT_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn privileged_features(state_json: &str, seat: &str) -> Result<Vec<f64>, JsError> {
    with_runtime(|rt| {
        let state = parse_state(state_json)?;
        Ok(rust_privileged_features(&state, parse_pid(seat), &rt.db)
            .into_iter()
            .map(f64::from)
            .collect())
    })
}

#[wasm_bindgen]
pub fn scorer_load(pack_json: &str, adapter_json: Option<String>) -> Result<u32, JsError> {
    let model =
        rust_load_compact(pack_json, adapter_json.as_deref()).map_err(|e| jserr(e.to_string()))?;
    with_runtime_mut(|rt| {
        let bound = rt
            .assets
            .as_ref()
            .map(|a| a.clone_with_card_rows(model.card_rows().clone()));
        let id = rt.next_scorer_id;
        rt.next_scorer_id = rt.next_scorer_id.wrapping_add(1).max(1);
        rt.scorers.insert(id, (model, bound));
        Ok(id)
    })
}

#[wasm_bindgen]
pub fn scorer_drop(handle: u32) -> Result<(), JsError> {
    with_runtime_mut(|rt| {
        rt.scorers.remove(&handle);
        Ok(())
    })
}

#[wasm_bindgen]
pub fn scorer_score_decision(handle: u32, decision_json: &str) -> Result<String, JsError> {
    with_runtime(|rt| {
        let (model, _) = rt
            .scorers
            .get(&handle)
            .ok_or_else(|| jserr(format!("SCORER_NOT_FOUND: {handle}")))?;
        let score = model
            .score_decision_json(decision_json)
            .map_err(|e| jserr(e.to_string()))?;
        serde_json::to_string(&score).map_err(|e| jserr(format!("SCORER_SER: {e}")))
    })
}

fn parse_compact_features_json(features_json: Option<String>) -> CompactFeatures {
    match features_json {
        Some(raw) => {
            let fv: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            CompactFeatures {
                next_don: fv.get("nextDon").and_then(Value::as_bool).unwrap_or(false),
                life_order: fv
                    .get("lifeOrder")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                replacements: fv
                    .get("replacements")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                v8_inputs: fv.get("v8Inputs").and_then(Value::as_bool).unwrap_or(false),
            }
        }
        None => CompactFeatures::default(),
    }
}

#[wasm_bindgen]
pub fn scorer_choose_from_obs(
    handle: u32,
    obs_json: &str,
    own_deck_json: Option<String>,
    features_json: Option<String>,
) -> Result<String, JsError> {
    with_runtime(|rt| {
        let (model, _) = rt
            .scorers
            .get(&handle)
            .ok_or_else(|| jserr(format!("SCORER_NOT_FOUND: {handle}")))?;
        let assets = rt
            .assets
            .as_ref()
            .ok_or_else(|| jserr("COMPACT_ASSETS_NOT_INITIALIZED"))?;
        let own_deck: Option<FxHashMap<String, i32>> = match own_deck_json {
            Some(raw) => {
                Some(serde_json::from_str(&raw).map_err(|e| jserr(format!("DECK_PARSE: {e}")))?)
            }
            None => None,
        };
        let features = parse_compact_features_json(features_json);
        let choice = model
            .choose_from_observation_json(obs_json, &rt.db, assets, own_deck.as_ref(), features)
            .map_err(|e| jserr(e.to_string()))?;
        serde_json::to_string(&choice).map_err(|e| jserr(format!("SCORER_SER: {e}")))
    })
}

#[wasm_bindgen]
pub fn service_scorer_choose(
    game_id: &str,
    handle: u32,
    player_id: Option<String>,
    own_deck_json: Option<String>,
    features_json: Option<String>,
    search_json: Option<String>,
) -> Result<String, JsError> {
    let own_deck: Option<FxHashMap<String, i32>> = match own_deck_json {
        Some(raw) => {
            Some(serde_json::from_str(&raw).map_err(|e| jserr(format!("DECK_PARSE: {e}")))?)
        }
        None => None,
    };
    let features = parse_compact_features_json(features_json);
    let search_cfg: Option<SearchConfig> = match search_json {
        None => None,
        Some(raw) => {
            let v: Value =
                serde_json::from_str(&raw).map_err(|e| jserr(format!("SEARCH_PARSE: {e}")))?;
            match v {
                Value::Null | Value::Bool(false) => None,
                Value::Bool(true) => Some(SearchConfig::default()),
                Value::Object(_) => Some(
                    serde_json::from_value(v).map_err(|e| jserr(format!("SEARCH_PARSE: {e}")))?,
                ),
                _ => return Err(jserr("SEARCH_PARSE: expected boolean or object")),
            }
        }
    };

    with_runtime_mut(|rt| {
        let EngineRuntime {
            db,
            assets,
            games,
            scorers,
            ..
        } = rt;
        let state = games.get_mut(game_id).ok_or_else(|| {
            jserr(format!(
                "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
            ))
        })?;
        let (model, cached_bound) = scorers
            .get_mut(&handle)
            .ok_or_else(|| jserr(format!("SCORER_NOT_FOUND: {handle}")))?;
        if cached_bound.is_none() {
            let base = assets
                .as_ref()
                .ok_or_else(|| jserr("COMPACT_ASSETS_NOT_INITIALIZED"))?;
            *cached_bound = Some(base.clone_with_card_rows(model.card_rows().clone()));
        }
        let bound = cached_bound.as_ref().unwrap();
        let seat = player_id
            .as_deref()
            .map(parse_pid)
            .unwrap_or(state.active_player);

        if let Some(cfg) = search_cfg {
            let choice = search_choose_from_state(
                state,
                seat,
                model,
                db,
                bound,
                own_deck.as_ref(),
                features,
                cfg,
            )
            .map_err(|e| jserr(e.to_string()))?;
            serde_json::to_string(&choice).map_err(|e| jserr(format!("SCORER_SER: {e}")))
        } else {
            let choice = model
                .choose_from_state(state, seat, db, bound, own_deck.as_ref(), features)
                .map_err(|e| jserr(e.to_string()))?;
            serde_json::to_string(&choice).map_err(|e| jserr(format!("SCORER_SER: {e}")))
        }
    })
}
