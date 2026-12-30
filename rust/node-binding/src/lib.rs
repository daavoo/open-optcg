use napi::bindgen_prelude::*;
use napi_derive::napi;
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
use std::collections::BTreeMap;
use std::sync::{OnceLock, RwLock};

struct EngineRuntime {
    db: CardDb,
    assets: Option<CompactAssets>,
    games: FxHashMap<String, GameState>,
    scorers: FxHashMap<u32, (CompactModel, Option<CompactAssets>)>,
    next_scorer_id: u32,
}

static RUNTIME: OnceLock<RwLock<EngineRuntime>> = OnceLock::new();

fn runtime_lock() -> Result<&'static RwLock<EngineRuntime>> {
    RUNTIME
        .get()
        .ok_or_else(|| Error::from_reason("ENGINE_NOT_INITIALIZED"))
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

fn parse_deck(v: &Value) -> Result<ResolvedDeck> {
    let leader = v
        .get("leader")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::from_reason("INVALID_DECK: missing leader"))?
        .to_string();
    let cards = v
        .get("cards")
        .and_then(Value::as_array)
        .ok_or_else(|| Error::from_reason("INVALID_DECK: missing cards"))?
        .iter()
        .map(|c| {
            c.as_str()
                .map(str::to_string)
                .ok_or_else(|| Error::from_reason("INVALID_DECK: non-string card"))
        })
        .collect::<Result<Vec<_>>>()?;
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

fn create_state_from_json(db: &CardDb, input_json: &str) -> Result<GameState> {
    let v: Value = serde_json::from_str(input_json)
        .map_err(|e| Error::from_reason(format!("CREATE_GAME_PARSE: {e}")))?;
    let game_id = v
        .get("gameId")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::from_reason("CREATE_GAME: missing gameId"))?;
    let seed = v
        .get("seed")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::from_reason("CREATE_GAME: missing seed"))?;
    let p1 = parse_deck(
        v.get("p1")
            .ok_or_else(|| Error::from_reason("missing p1"))?,
    )?;
    let p2 = parse_deck(
        v.get("p2")
            .ok_or_else(|| Error::from_reason("missing p2"))?,
    )?;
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
        return Err(Error::from_reason("INVALID_TIME_LIMIT: turns must be >= 1"));
    }
    let recorded_shuffles = parse_recorded_shuffles(v.get("recordedShuffles"));
    if let Some(ref rs) = recorded_shuffles {
        validate_recorded_orders(&p1.cards, &rs.p1).map_err(Error::from_reason)?;
        validate_recorded_orders(&p2.cards, &rs.p2).map_err(Error::from_reason)?;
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

fn parse_state(state_json: &str) -> Result<GameState> {
    serde_json::from_str(state_json).map_err(|e| Error::from_reason(format!("STATE_PARSE: {e}")))
}

fn serialize_state(state: &GameState) -> Result<String> {
    serde_json::to_string(state).map_err(|e| Error::from_reason(format!("STATE_SER: {e}")))
}

#[napi]
pub fn init(bundle_json: String, compact_assets_json: Option<String>) -> Result<()> {
    let db = CardDb::from_bundle_json(&bundle_json)
        .map_err(|e| Error::from_reason(format!("BUNDLE_PARSE: {e}")))?;
    let assets = match compact_assets_json {
        Some(raw) => Some(
            CompactAssets::from_json_str(&raw)
                .map_err(|e| Error::from_reason(format!("COMPACT_ASSETS_PARSE: {e}")))?,
        ),
        None => None,
    };
    if let Some(lock) = RUNTIME.get() {
        let mut rt = lock.write().unwrap();
        rt.db = db;
        rt.assets = assets;
    } else {
        let _ = RUNTIME.set(RwLock::new(EngineRuntime {
            db,
            assets,
            games: FxHashMap::default(),
            scorers: FxHashMap::default(),
            next_scorer_id: 1,
        }));
    }
    Ok(())
}

#[napi]
pub fn set_compact_assets(compact_assets_json: String) -> Result<()> {
    let assets = CompactAssets::from_json_str(&compact_assets_json)
        .map_err(|e| Error::from_reason(format!("COMPACT_ASSETS_PARSE: {e}")))?;
    let mut rt = runtime_lock()?.write().unwrap();
    for (model, bound) in rt.scorers.values_mut() {
        *bound = Some(assets.clone_with_card_rows(model.card_rows().clone()));
    }
    rt.assets = Some(assets);
    Ok(())
}

#[napi]
pub fn register_cards(cards_json: String) -> Result<()> {
    let cards: Vec<CardDefinition> = serde_json::from_str(&cards_json)
        .map_err(|e| Error::from_reason(format!("REGISTER_CARDS_PARSE: {e}")))?;
    let mut rt = runtime_lock()?.write().unwrap();
    rt.db.register_cards(cards).map_err(Error::from_reason)
}

#[napi]
pub fn set_printed_text(text_json: String) -> Result<()> {
    let raw: BTreeMap<String, Value> = serde_json::from_str(&text_json)
        .map_err(|e| Error::from_reason(format!("PRINTED_TEXT_PARSE: {e}")))?;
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
    let mut rt = runtime_lock()?.write().unwrap();
    rt.db.set_printed_text(map);
    Ok(())
}

#[napi]
pub fn clear_printed_text() -> Result<()> {
    let mut rt = runtime_lock()?.write().unwrap();
    rt.db.clear_printed_text();
    Ok(())
}

#[napi]
pub fn create_game(input_json: String) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let state = create_state_from_json(&rt.db, &input_json)?;
    serialize_state(&state)
}

#[napi]
pub fn get_legal_actions(state_json: String, player_id: String) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let mut state = parse_state(&state_json)?;
    let pid = parse_pid(&player_id);
    if state.phase == open_optcg_engine::model::Phase::Finished || pid != state.active_player {
        return Ok("[]".to_string());
    }
    let actions = legal_actions_protocol(&mut state, pid, &rt.db);
    serde_json::to_string(&actions).map_err(|e| Error::from_reason(format!("LEGAL_SER: {e}")))
}

#[napi]
pub fn observe(
    state_json: String,
    viewer: String,
    legal_actions_json: Option<String>,
) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let mut state = parse_state(&state_json)?;
    let precomputed = match legal_actions_json {
        Some(raw) => Some(
            serde_json::from_str::<Vec<Value>>(&raw)
                .map_err(|e| Error::from_reason(format!("LEGAL_PARSE: {e}")))?,
        ),
        None => None,
    };
    let obs = observe_protocol(&mut state, parse_pid(&viewer), &rt.db, precomputed);
    serde_json::to_string(&obs).map_err(|e| Error::from_reason(format!("OBS_SER: {e}")))
}

#[napi]
pub fn apply_action(
    state_json: String,
    revision: u32,
    action_type: String,
    action_id: String,
) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let current = parse_state(&state_json)?;
    let (next, events) =
        apply_action_checked_stateless(&current, revision, &action_type, &action_id, &rt.db)
            .map_err(Error::from_reason)?;
    let out = json!({ "state": next, "events": events });
    serde_json::to_string(&out).map_err(|e| Error::from_reason(format!("APPLY_SER: {e}")))
}

#[napi]
pub fn assert_game_state_invariants(
    state_json: String,
    exact_don_count: bool,
    unique_identities: bool,
) -> Result<()> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    rust_assert_invariants(&state, exact_don_count, unique_identities, &rt.db)
        .map_err(|e| Error::from_reason(e.to_string()))
}

#[napi]
pub fn hash_state(value_json: String) -> Result<String> {
    let val: Value = serde_json::from_str(&value_json)
        .map_err(|e| Error::from_reason(format!("HASH_PARSE: {e}")))?;
    Ok(rust_hash_state(&val))
}

// Stateful GameService fast path (avoids re-parsing full GameState on every decision).
#[napi]
pub fn service_create(input_json: String, slot_key: Option<String>) -> Result<String> {
    let mut rt = runtime_lock()?.write().unwrap();
    let mut state = create_state_from_json(&rt.db, &input_json)?;
    let key = slot_key.unwrap_or_else(|| state.game_id.clone());
    let active = state.active_player;
    let obs = observe_protocol(&mut state, active, &rt.db, None);
    rt.games.insert(key, state);
    serde_json::to_string(&obs).map_err(|e| Error::from_reason(format!("OBS_SER: {e}")))
}

#[napi]
pub fn service_observe(game_id: String, viewer: String) -> Result<String> {
    let mut rt = runtime_lock()?.write().unwrap();
    let EngineRuntime { db, games, .. } = &mut *rt;
    let state = games.get_mut(&game_id).ok_or_else(|| {
        Error::from_reason(format!(
            "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
        ))
    })?;
    let obs = observe_protocol(state, parse_pid(&viewer), db, None);
    serde_json::to_string(&obs).map_err(|e| Error::from_reason(format!("OBS_SER: {e}")))
}

#[napi]
pub fn service_act(game_id: String, revision: u32, action_id: String) -> Result<String> {
    let mut rt = runtime_lock()?.write().unwrap();
    let EngineRuntime { db, games, .. } = &mut *rt;
    let current = games.get(&game_id).ok_or_else(|| {
        Error::from_reason(format!(
            "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
        ))
    })?;
    let (mut next, events) =
        apply_action_checked(current, revision, "", &action_id, db).map_err(Error::from_reason)?;
    let active = next.active_player;
    let obs = observe_protocol(&mut next, active, db, None);
    let out = json!({
        "obs": obs,
        "events": events,
    });
    games.insert(game_id, next);
    serde_json::to_string(&out).map_err(|e| Error::from_reason(format!("ACT_SER: {e}")))
}

#[napi]
pub fn service_simulate(game_id: String, viewer: String, action_id: String) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let current = rt.games.get(&game_id).ok_or_else(|| {
        Error::from_reason(format!(
            "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
        ))
    })?;
    let (mut next, events) =
        apply_action_checked(current, current.revision, "", &action_id, &rt.db)
            .map_err(Error::from_reason)?;
    let obs = observe_protocol(&mut next, parse_pid(&viewer), &rt.db, None);
    let out = json!({ "obs": obs, "events": events });
    serde_json::to_string(&out).map_err(|e| Error::from_reason(format!("SIM_SER: {e}")))
}

#[napi]
pub fn service_save(game_id: String) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let state = rt.games.get(&game_id).ok_or_else(|| {
        Error::from_reason(format!(
            "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
        ))
    })?;
    serialize_state(state)
}

#[napi]
pub fn service_restore(state_json: String, slot_key: Option<String>) -> Result<String> {
    let mut rt = runtime_lock()?.write().unwrap();
    let mut state = parse_state(&state_json)?;
    rust_assert_invariants(&state, true, true, &rt.db)
        .map_err(|e| Error::from_reason(e.to_string()))?;
    let game_id = state.game_id.clone();
    let key = slot_key.unwrap_or_else(|| game_id.clone());
    if rt.games.contains_key(&key) {
        return Err(Error::from_reason(format!(
            "ENGINE_ERROR:ILLEGAL_ACTION:Game {game_id} is already running here."
        )));
    }
    let active = state.active_player;
    let obs = observe_protocol(&mut state, active, &rt.db, None);
    rt.games.insert(key, state);
    serde_json::to_string(&obs).map_err(|e| Error::from_reason(format!("OBS_SER: {e}")))
}

#[napi]
pub fn service_drop(game_id: String) -> Result<()> {
    let mut rt = runtime_lock()?.write().unwrap();
    rt.games.remove(&game_id);
    Ok(())
}

// Query helpers
#[napi]
pub fn current_power(
    state_json: String,
    player_id: String,
    instance_id: String,
    include_attached_don: bool,
) -> Result<i64> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    Ok(rust_current_power(
        &state,
        parse_pid(&player_id),
        &instance_id,
        include_attached_don,
        &rt.db,
    ))
}

#[napi]
pub fn effective_cost(state_json: String, player_id: String, instance_id: String) -> Result<i64> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    let pid = parse_pid(&player_id);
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
    Err(Error::from_reason(format!("MISSING_CARD: {instance_id}")))
}

#[napi]
pub fn has_keyword(
    state_json: String,
    player_id: String,
    instance_id: String,
    keyword: String,
) -> Result<bool> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    let pid = parse_pid(&player_id);
    let Some(kw) = parse_keyword(&keyword) else {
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
}

#[napi]
pub fn can_attack(state_json: String, player_id: String, instance_id: String) -> Result<bool> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    let pid = parse_pid(&player_id);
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
}

#[napi]
pub fn could_attack_this_turn(
    state_json: String,
    player_id: String,
    instance_id: String,
) -> Result<bool> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    Ok(rust_could_attack_this_turn(
        &state,
        parse_pid(&player_id),
        &instance_id,
        &rt.db,
    ))
}

#[napi]
pub fn play_cost_from_hand(
    state_json: String,
    player_id: String,
    card_number: String,
    printed_cost: i64,
) -> Result<i64> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    Ok(rust_play_cost_from_hand(
        &state,
        parse_pid(&player_id),
        &card_number,
        printed_cost,
        &rt.db,
    ))
}

#[napi]
pub fn battle_attack_power(state_json: String) -> Result<i64> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    Ok(rust_battle_attack_power(&state, &rt.db))
}

#[napi]
pub fn don_power_applies(state_json: String, player_id: String) -> Result<bool> {
    let state = parse_state(&state_json)?;
    Ok(rust_don_power_applies(&state, parse_pid(&player_id)))
}

#[napi]
pub fn field_don_count(state_json: String, player_id: String) -> Result<u32> {
    let state = parse_state(&state_json)?;
    Ok(rust_field_don_count(&state, parse_pid(&player_id)) as u32)
}

#[napi]
pub fn counter_event_power(
    state_json: String,
    player_id: String,
    card_number: String,
) -> Result<Option<i64>> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    Ok(rust_counter_event_power(
        &state,
        parse_pid(&player_id),
        &card_number,
        &rt.db,
    ))
}

#[napi]
pub fn leader_effects_negated(state_json: String, player_id: String) -> Result<bool> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    Ok(rust_leader_effects_negated(
        &state,
        parse_pid(&player_id),
        &rt.db,
    ))
}

// Compact encoder, dominance pruning, and privileged features.
#[napi]
pub fn pruned_actions_json(obs_json: String) -> Result<Vec<u32>> {
    let rt = runtime_lock()?.read().unwrap();
    let assets = rt
        .assets
        .as_ref()
        .ok_or_else(|| Error::from_reason("COMPACT_ASSETS_NOT_INITIALIZED"))?;
    let obs: Value = serde_json::from_str(&obs_json)
        .map_err(|e| Error::from_reason(format!("OBS_PARSE: {e}")))?;
    Ok(pruned_actions_from_observation(&obs, &rt.db, assets)
        .into_iter()
        .map(|i| i as u32)
        .collect())
}

#[napi]
pub fn dominance_predicate(
    predicate: String,
    action_json: String,
    obs_json: String,
) -> Result<bool> {
    let rt = runtime_lock()?.read().unwrap();
    let assets = rt
        .assets
        .as_ref()
        .ok_or_else(|| Error::from_reason("COMPACT_ASSETS_NOT_INITIALIZED"))?;
    let action: Value = serde_json::from_str(&action_json)
        .map_err(|e| Error::from_reason(format!("ACTION_PARSE: {e}")))?;
    let obs: Value = serde_json::from_str(&obs_json)
        .map_err(|e| Error::from_reason(format!("OBS_PARSE: {e}")))?;
    Ok(dominance_predicate_from_observation(
        &predicate, &action, &obs, &rt.db, assets,
    ))
}

#[napi]
pub fn compact_decision_json(
    obs_json: String,
    offered_json: String,
    rows_json: Option<String>,
    own_deck_json: Option<String>,
    features_json: Option<String>,
) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let assets = rt
        .assets
        .as_ref()
        .ok_or_else(|| Error::from_reason("COMPACT_ASSETS_NOT_INITIALIZED"))?;
    let obs: Value = serde_json::from_str(&obs_json)
        .map_err(|e| Error::from_reason(format!("OBS_PARSE: {e}")))?;
    let offered: Vec<Value> = serde_json::from_str(&offered_json)
        .map_err(|e| Error::from_reason(format!("OFFERED_PARSE: {e}")))?;
    let rows: Option<FxHashMap<String, i32>> = match rows_json {
        Some(raw) => Some(
            serde_json::from_str(&raw)
                .map_err(|e| Error::from_reason(format!("ROWS_PARSE: {e}")))?,
        ),
        None => None,
    };
    let own_deck: Option<FxHashMap<String, i32>> = match own_deck_json {
        Some(raw) => Some(
            serde_json::from_str(&raw)
                .map_err(|e| Error::from_reason(format!("DECK_PARSE: {e}")))?,
        ),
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
    serde_json::to_string(&out).map_err(|e| Error::from_reason(format!("COMPACT_SER: {e}")))
}

#[napi]
pub fn privileged_features(state_json: String, seat: String) -> Result<Vec<f64>> {
    let rt = runtime_lock()?.read().unwrap();
    let state = parse_state(&state_json)?;
    Ok(rust_privileged_features(&state, parse_pid(&seat), &rt.db)
        .into_iter()
        .map(f64::from)
        .collect())
}

#[napi]
pub fn scorer_load(pack_json: String, adapter_json: Option<String>) -> Result<u32> {
    let model = rust_load_compact(&pack_json, adapter_json.as_deref())
        .map_err(|e| Error::from_reason(e.to_string()))?;
    let mut rt = runtime_lock()?.write().unwrap();
    let bound = rt
        .assets
        .as_ref()
        .map(|a| a.clone_with_card_rows(model.card_rows().clone()));
    let id = rt.next_scorer_id;
    rt.next_scorer_id = rt.next_scorer_id.wrapping_add(1).max(1);
    rt.scorers.insert(id, (model, bound));
    Ok(id)
}

#[napi]
pub fn scorer_drop(handle: u32) -> Result<()> {
    let mut rt = runtime_lock()?.write().unwrap();
    rt.scorers.remove(&handle);
    Ok(())
}

#[napi]
pub fn scorer_score_decision(handle: u32, decision_json: String) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let (model, _) = rt
        .scorers
        .get(&handle)
        .ok_or_else(|| Error::from_reason(format!("SCORER_NOT_FOUND: {handle}")))?;
    let score = model
        .score_decision_json(&decision_json)
        .map_err(|e| Error::from_reason(e.to_string()))?;
    serde_json::to_string(&score).map_err(|e| Error::from_reason(format!("SCORER_SER: {e}")))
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

#[napi]
pub fn scorer_choose_from_obs(
    handle: u32,
    obs_json: String,
    own_deck_json: Option<String>,
    features_json: Option<String>,
) -> Result<String> {
    let rt = runtime_lock()?.read().unwrap();
    let (model, _) = rt
        .scorers
        .get(&handle)
        .ok_or_else(|| Error::from_reason(format!("SCORER_NOT_FOUND: {handle}")))?;
    let assets = rt
        .assets
        .as_ref()
        .ok_or_else(|| Error::from_reason("COMPACT_ASSETS_NOT_INITIALIZED"))?;
    let own_deck: Option<FxHashMap<String, i32>> = match own_deck_json {
        Some(raw) => Some(
            serde_json::from_str(&raw)
                .map_err(|e| Error::from_reason(format!("DECK_PARSE: {e}")))?,
        ),
        None => None,
    };
    let features = parse_compact_features_json(features_json);
    let choice = model
        .choose_from_observation_json(&obs_json, &rt.db, assets, own_deck.as_ref(), features)
        .map_err(|e| Error::from_reason(e.to_string()))?;
    serde_json::to_string(&choice).map_err(|e| Error::from_reason(format!("SCORER_SER: {e}")))
}

#[napi]
pub fn service_scorer_choose(
    game_id: String,
    handle: u32,
    player_id: Option<String>,
    own_deck_json: Option<String>,
    features_json: Option<String>,
    search_json: Option<String>,
) -> Result<String> {
    let own_deck: Option<FxHashMap<String, i32>> = match own_deck_json {
        Some(raw) => Some(
            serde_json::from_str(&raw)
                .map_err(|e| Error::from_reason(format!("DECK_PARSE: {e}")))?,
        ),
        None => None,
    };
    let features = parse_compact_features_json(features_json);
    let search_cfg: Option<SearchConfig> = match search_json {
        None => None,
        Some(raw) => {
            let v: Value = serde_json::from_str(&raw)
                .map_err(|e| Error::from_reason(format!("SEARCH_PARSE: {e}")))?;
            match v {
                Value::Null | Value::Bool(false) => None,
                Value::Bool(true) => Some(SearchConfig::default()),
                Value::Object(_) => Some(
                    serde_json::from_value(v)
                        .map_err(|e| Error::from_reason(format!("SEARCH_PARSE: {e}")))?,
                ),
                _ => {
                    return Err(Error::from_reason(
                        "SEARCH_PARSE: expected boolean or object",
                    ))
                }
            }
        }
    };

    let mut rt = runtime_lock()?.write().unwrap();
    let EngineRuntime {
        db,
        assets,
        games,
        scorers,
        ..
    } = &mut *rt;
    let state = games.get_mut(&game_id).ok_or_else(|| {
        Error::from_reason(format!(
            "ENGINE_ERROR:ILLEGAL_ACTION:Unknown game: {game_id}"
        ))
    })?;
    let (model, cached_bound) = scorers
        .get_mut(&handle)
        .ok_or_else(|| Error::from_reason(format!("SCORER_NOT_FOUND: {handle}")))?;
    if cached_bound.is_none() {
        let base = assets
            .as_ref()
            .ok_or_else(|| Error::from_reason("COMPACT_ASSETS_NOT_INITIALIZED"))?;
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
        .map_err(|e| Error::from_reason(e.to_string()))?;
        serde_json::to_string(&choice).map_err(|e| Error::from_reason(format!("SCORER_SER: {e}")))
    } else {
        let choice = model
            .choose_from_state(state, seat, db, bound, own_deck.as_ref(), features)
            .map_err(|e| Error::from_reason(e.to_string()))?;
        serde_json::to_string(&choice).map_err(|e| Error::from_reason(format!("SCORER_SER: {e}")))
    }
}
