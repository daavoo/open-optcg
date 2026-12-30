#![allow(clippy::missing_safety_doc)]

use open_optcg_compact::{
    build_observation_view, encode_compact_decision, filter_pruned_actions,
    privileged_features_into, rich_legal_actions, CompactAssets, CompactFeatures,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{GameState, Phase, TimeLimitState};
use serde::{Deserialize, Serialize};
use std::ffi::CStr;
use std::os::raw::c_char;
use std::slice;
use std::sync::Arc;

const MAX_ACTIONS: usize = 1500;
const TRAINING_TIME_LIMIT_TURNS: u32 = 20;

type SlotOutput = (Option<GameSlot>, ResultEntry, Vec<f32>);

struct GameSlot {
    id: u64,
    state: GameState,
    starting: PlayerId,
    actions: usize,
    pending: Vec<String>,
    own_decks: [FxHashMap<String, i32>; 2],
    p1_id: String,
    p2_id: String,
}

pub struct EnvPool {
    db: Arc<CardDb>,
    assets: Arc<CompactAssets>,
    features: CompactFeatures,
    include_privileged: bool,
    num_threads: usize,
    slots: FxHashMap<u64, GameSlot>,
}

pub struct EnvResult {
    meta_json: Vec<u8>,
    floats: Vec<f32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResetSpec {
    id: u64,
    p1: String,
    p2: String,
    seed: String,
    starting_player: Option<String>,
}

#[derive(Deserialize)]
struct StepEntry {
    id: u64,
    action: usize,
    next: Option<ResetSpec>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct ResultEntry {
    id: u64,
    done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    seat: Option<&'static str>,
    turn: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    winner: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    starting: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    truncated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    capped: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    p1: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    p2: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    g_off: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    g_len: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    c_off: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    c_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    c_w: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    o_off: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    o_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    o_w: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    p_off: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    p_len: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<Box<ResultEntry>>,
}

fn parse_features(csv: &str) -> CompactFeatures {
    if csv.is_empty() {
        return CompactFeatures::default();
    }
    let has = |name: &str| csv == "all" || csv.split(',').any(|p| p == name);
    CompactFeatures {
        next_don: has("next-don"),
        life_order: has("life-order"),
        replacements: has("replacements"),
        v8_inputs: csv.split(',').any(|p| p == "v8-inputs"),
    }
}

fn pick_deck<'a>(assets: &'a CompactAssets, seed: &str, salt: u32, other: Option<&str>) -> &'a str {
    let mut hash = salt;
    for ch in seed.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(ch as u32);
    }
    let pool: Vec<&str> = assets
        .training_deck_ids
        .iter()
        .map(String::as_str)
        .filter(|d| Some(*d) != other)
        .collect();
    pool[(hash as usize) % pool.len()]
}

fn make_slot(db: &CardDb, assets: &CompactAssets, spec: &ResetSpec) -> Result<GameSlot, String> {
    let p1_id = if spec.p1 == "random" {
        pick_deck(assets, &spec.seed, 1, None).to_string()
    } else {
        spec.p1.clone()
    };
    let p2_id = if spec.p2 == "random" {
        pick_deck(assets, &spec.seed, 2, Some(&p1_id)).to_string()
    } else {
        spec.p2.clone()
    };
    let p1_asset = assets
        .decks
        .get(&p1_id)
        .ok_or_else(|| format!("unknown p1 deck: {p1_id}"))?;
    let p2_asset = assets
        .decks
        .get(&p2_id)
        .ok_or_else(|| format!("unknown p2 deck: {p2_id}"))?;
    let p1_res = p1_asset.as_resolved();
    let p2_res = p2_asset.as_resolved();
    let starting_player = match spec.starting_player.as_deref() {
        Some("p1") => StartingPlayer::Fixed(PlayerId::P1),
        Some("p2") => StartingPlayer::Fixed(PlayerId::P2),
        _ => StartingPlayer::Random,
    };
    let game_id = format!("sys1-rl-{}-{}", spec.id, spec.seed);
    let mut state = create_game_with_db(
        db,
        &CreateGameInput {
            game_id: &game_id,
            p1: &p1_res,
            p2: &p2_res,
            seed: &spec.seed,
            seed_mode: SeedMode::Seat,
            starting_player,
        },
    );
    state.fast_events = true;
    state.time_limit = Some(TimeLimitState {
        turns: TRAINING_TIME_LIMIT_TURNS,
        life_drawn_last: None,
        decided_by: None,
    });
    let starting = state.active_player;
    Ok(GameSlot {
        id: spec.id,
        state,
        starting,
        actions: 0,
        pending: Vec::new(),
        own_decks: [p1_asset.counts.clone(), p2_asset.counts.clone()],
        p1_id,
        p2_id,
    })
}

fn advance_slot(
    slot: &mut GameSlot,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
    include_privileged: bool,
    floats: &mut Vec<f32>,
) -> Result<ResultEntry, String> {
    while slot.state.phase != Phase::Finished && slot.actions < MAX_ACTIONS {
        let seat = slot.state.active_player;
        let rich = rich_legal_actions(&mut slot.state, seat, db);
        let obs = build_observation_view(&slot.state, seat, db);
        let offered = filter_pruned_actions(&rich, &slot.state, &obs, db, assets);
        if offered.len() == 1 {
            let aid = offered[0].action_id().to_string();
            apply_action_id(&mut slot.state, db, &aid)
                .map_err(|e| format!("auto-step error on {aid}: {e:?}"))?;
            slot.actions += 1;
            continue;
        }
        slot.pending = offered.iter().map(|a| a.action_id().to_string()).collect();
        let deck_idx = if seat == PlayerId::P1 { 0 } else { 1 };
        let enc = encode_compact_decision(
            &slot.state,
            &obs,
            &offered,
            Some(&slot.own_decks[deck_idx]),
            db,
            assets,
            features,
        );
        let g_off = floats.len();
        let g_len = enc.global.len();
        floats.extend_from_slice(&enc.global);
        let c_off = floats.len();
        floats.extend_from_slice(&enc.cards);
        let o_off = floats.len();
        floats.extend_from_slice(&enc.options);
        let (p_off, p_len) = if include_privileged {
            let po = floats.len();
            privileged_features_into(floats, &slot.state, seat, db);
            (Some(po), Some(floats.len() - po))
        } else {
            (None, None)
        };
        return Ok(ResultEntry {
            id: slot.id,
            done: false,
            seat: Some(seat.as_str()),
            turn: obs.turn,
            g_off: Some(g_off),
            g_len: Some(g_len),
            c_off: Some(c_off),
            c_count: Some(enc.cards_count),
            c_w: Some(enc.card_width),
            o_off: Some(o_off),
            o_count: Some(enc.options_count),
            o_w: Some(enc.option_width),
            p_off,
            p_len,
            ..Default::default()
        });
    }
    slot.pending.clear();
    let truncated = slot.state.phase != Phase::Finished;
    Ok(ResultEntry {
        id: slot.id,
        done: true,
        winner: slot.state.winner.map(|w| w.as_str()),
        starting: Some(slot.starting.as_str()),
        truncated: Some(truncated),
        capped: if truncated {
            Some(slot.state.turn_player_id.as_str())
        } else {
            None
        },
        turn: slot.state.turn,
        ..Default::default()
    })
}

fn shift_offsets(entry: &mut ResultEntry, delta: usize) {
    if let Some(ref mut v) = entry.g_off {
        *v += delta;
    }
    if let Some(ref mut v) = entry.c_off {
        *v += delta;
    }
    if let Some(ref mut v) = entry.o_off {
        *v += delta;
    }
    if let Some(ref mut v) = entry.p_off {
        *v += delta;
    }
    if let Some(ref mut n) = entry.next {
        shift_offsets(n, delta);
    }
}

fn make_error_result(msg: String) -> *mut EnvResult {
    let meta = serde_json::to_vec(&serde_json::json!({ "error": msg })).unwrap_or_default();
    Box::into_raw(Box::new(EnvResult {
        meta_json: meta,
        floats: Vec::new(),
    }))
}

fn pack_batch(
    results_and_floats: Vec<(ResultEntry, Vec<f32>)>,
) -> *mut EnvResult {
    let total_floats: usize = results_and_floats.iter().map(|(_, f)| f.len()).sum();
    let mut floats = Vec::with_capacity(total_floats);
    let mut entries = Vec::with_capacity(results_and_floats.len());
    for (mut entry, chunk) in results_and_floats {
        let delta = floats.len();
        shift_offsets(&mut entry, delta);
        floats.extend_from_slice(&chunk);
        entries.push(entry);
    }
    let meta_json = serde_json::to_vec(&serde_json::json!({ "results": entries }))
        .unwrap_or_else(|e| format!("{{\"error\":\"{e}\"}}").into_bytes());
    Box::into_raw(Box::new(EnvResult { meta_json, floats }))
}

unsafe fn cstr_to_str<'a>(ptr: *const c_char) -> Result<&'a str, String> {
    if ptr.is_null() {
        return Err("null string pointer".to_string());
    }
    CStr::from_ptr(ptr)
        .to_str()
        .map_err(|e| format!("invalid utf-8: {e}"))
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_new(
    bundle_path: *const c_char,
    assets_path: *const c_char,
    num_threads: usize,
    include_privileged: u8,
    features_csv: *const c_char,
) -> *mut EnvPool {
    let Ok(bp) = cstr_to_str(bundle_path) else {
        return std::ptr::null_mut();
    };
    let Ok(ap) = cstr_to_str(assets_path) else {
        return std::ptr::null_mut();
    };
    let feat_str = if features_csv.is_null() {
        ""
    } else {
        cstr_to_str(features_csv).unwrap_or("")
    };
    let Ok(bundle_raw) = std::fs::read_to_string(bp) else {
        return std::ptr::null_mut();
    };
    let Ok(assets_raw) = std::fs::read_to_string(ap) else {
        return std::ptr::null_mut();
    };
    let Ok(db) = CardDb::from_bundle_json(&bundle_raw) else {
        return std::ptr::null_mut();
    };
    let Ok(assets) = CompactAssets::from_json_str(&assets_raw) else {
        return std::ptr::null_mut();
    };
    let threads = num_threads.max(1);
    Box::into_raw(Box::new(EnvPool {
        db: Arc::new(db),
        assets: Arc::new(assets),
        features: parse_features(feat_str),
        include_privileged: include_privileged != 0,
        num_threads: threads,
        slots: FxHashMap::default(),
    }))
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_free(env: *mut EnvPool) {
    if !env.is_null() {
        drop(Box::from_raw(env));
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_reset(
    env: *mut EnvPool,
    req_ptr: *const u8,
    req_len: usize,
) -> *mut EnvResult {
    if env.is_null() || req_ptr.is_null() {
        return make_error_result("null pointer".to_string());
    }
    let pool = &mut *env;
    let bytes = slice::from_raw_parts(req_ptr, req_len);
    let specs: Vec<ResetSpec> = match serde_json::from_slice(bytes) {
        Ok(s) => s,
        Err(e) => return make_error_result(format!("reset parse error: {e}")),
    };
    let n = specs.len();
    let threads = pool.num_threads.min(n.max(1));
    let chunk_size = n.div_ceil(threads).max(1);
    let db = &pool.db;
    let assets = &pool.assets;
    let features = pool.features;
    let include_privileged = pool.include_privileged;

    let mut chunk_outputs: Vec<Vec<SlotOutput>> =
        Vec::with_capacity(threads);
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in specs.chunks(chunk_size) {
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for spec in chunk {
                    let mut floats = Vec::new();
                    match make_slot(db, assets, spec) {
                        Ok(mut slot) => {
                            let p1 = slot.p1_id.clone();
                            let p2 = slot.p2_id.clone();
                            match advance_slot(
                                &mut slot,
                                db,
                                assets,
                                features,
                                include_privileged,
                                &mut floats,
                            ) {
                                Ok(mut entry) => {
                                    entry.p1 = Some(p1);
                                    entry.p2 = Some(p2);
                                    local.push((Some(slot), entry, floats));
                                }
                                Err(e) => {
                                    local.push((
                                        None,
                                        ResultEntry {
                                            id: spec.id,
                                            done: true,
                                            truncated: Some(true),
                                            error: Some(e),
                                            ..Default::default()
                                        },
                                        floats,
                                    ));
                                }
                            }
                        }
                        Err(e) => {
                            local.push((
                                None,
                                ResultEntry {
                                    id: spec.id,
                                    done: true,
                                    truncated: Some(true),
                                    error: Some(e),
                                    ..Default::default()
                                },
                                floats,
                            ));
                        }
                    }
                }
                local
            }));
        }
        for h in handles {
            chunk_outputs.push(h.join().unwrap_or_default());
        }
    });

    let mut packed = Vec::with_capacity(n);
    for chunk in chunk_outputs {
        for (slot_opt, entry, floats) in chunk {
            if let Some(slot) = slot_opt {
                pool.slots.insert(slot.id, slot);
            } else {
                pool.slots.remove(&entry.id);
            }
            packed.push((entry, floats));
        }
    }
    pack_batch(packed)
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_step(
    env: *mut EnvPool,
    req_ptr: *const u8,
    req_len: usize,
) -> *mut EnvResult {
    if env.is_null() || req_ptr.is_null() {
        return make_error_result("null pointer".to_string());
    }
    let pool = &mut *env;
    let bytes = slice::from_raw_parts(req_ptr, req_len);
    let actions: Vec<StepEntry> = match serde_json::from_slice(bytes) {
        Ok(a) => a,
        Err(e) => return make_error_result(format!("step parse error: {e}")),
    };
    let n = actions.len();
    let mut work: Vec<(StepEntry, Option<GameSlot>)> = actions
        .into_iter()
        .map(|entry| {
            let slot = pool.slots.remove(&entry.id);
            (entry, slot)
        })
        .collect();

    let threads = pool.num_threads.min(n.max(1));
    let chunk_size = n.div_ceil(threads).max(1);
    let db = &pool.db;
    let assets = &pool.assets;
    let features = pool.features;
    let include_privileged = pool.include_privileged;

    let mut chunk_outputs: Vec<Vec<SlotOutput>> =
        Vec::with_capacity(threads);
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in work.chunks_mut(chunk_size) {
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for (req, slot_opt) in chunk.iter_mut() {
                    let mut floats = Vec::new();
                    let Some(mut slot) = slot_opt.take() else {
                        local.push((
                            None,
                            ResultEntry {
                                id: req.id,
                                done: true,
                                truncated: Some(true),
                                error: Some(format!("Unknown game {}", req.id)),
                                ..Default::default()
                            },
                            floats,
                        ));
                        continue;
                    };
                    let Some(chosen) = slot.pending.get(req.action).cloned() else {
                        local.push((
                            None,
                            ResultEntry {
                                id: req.id,
                                done: true,
                                truncated: Some(true),
                                error: Some(format!(
                                    "game {}: no pending action {}",
                                    req.id, req.action
                                )),
                                ..Default::default()
                            },
                            floats,
                        ));
                        continue;
                    };
                    if let Err(e) = apply_action_id(&mut slot.state, db, &chosen) {
                        local.push((
                            None,
                            ResultEntry {
                                id: req.id,
                                done: true,
                                truncated: Some(true),
                                error: Some(format!("apply error on {chosen}: {e:?}")),
                                ..Default::default()
                            },
                            floats,
                        ));
                        continue;
                    }
                    slot.actions += 1;
                    match advance_slot(
                        &mut slot,
                        db,
                        assets,
                        features,
                        include_privileged,
                        &mut floats,
                    ) {
                        Ok(mut entry) => {
                            if entry.done {
                                if let Some(ref next_spec) = req.next {
                                    match make_slot(db, assets, next_spec) {
                                        Ok(mut next_slot) => {
                                            let p1 = next_slot.p1_id.clone();
                                            let p2 = next_slot.p2_id.clone();
                                            match advance_slot(
                                                &mut next_slot,
                                                db,
                                                assets,
                                                features,
                                                include_privileged,
                                                &mut floats,
                                            ) {
                                                Ok(mut ne) => {
                                                    ne.p1 = Some(p1);
                                                    ne.p2 = Some(p2);
                                                    entry.next = Some(Box::new(ne));
                                                    local.push((Some(next_slot), entry, floats));
                                                }
                                                Err(e) => {
                                                    entry.next = Some(Box::new(ResultEntry {
                                                        id: next_spec.id,
                                                        done: true,
                                                        truncated: Some(true),
                                                        error: Some(e),
                                                        ..Default::default()
                                                    }));
                                                    local.push((None, entry, floats));
                                                }
                                            }
                                        }
                                        Err(e) => {
                                            entry.next = Some(Box::new(ResultEntry {
                                                id: next_spec.id,
                                                done: true,
                                                truncated: Some(true),
                                                error: Some(e),
                                                ..Default::default()
                                            }));
                                            local.push((None, entry, floats));
                                        }
                                    }
                                } else {
                                    local.push((None, entry, floats));
                                }
                            } else {
                                local.push((Some(slot), entry, floats));
                            }
                        }
                        Err(e) => {
                            local.push((
                                None,
                                ResultEntry {
                                    id: req.id,
                                    done: true,
                                    truncated: Some(true),
                                    error: Some(e),
                                    ..Default::default()
                                },
                                floats,
                            ));
                        }
                    }
                }
                local
            }));
        }
        for h in handles {
            chunk_outputs.push(h.join().unwrap_or_default());
        }
    });

    let mut packed = Vec::with_capacity(n);
    for chunk in chunk_outputs {
        for (slot_opt, entry, floats) in chunk {
            if let Some(slot) = slot_opt {
                pool.slots.insert(slot.id, slot);
            }
            packed.push((entry, floats));
        }
    }
    pack_batch(packed)
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_meta_ptr(res: *const EnvResult) -> *const u8 {
    if res.is_null() {
        std::ptr::null()
    } else {
        (*res).meta_json.as_ptr()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_meta_len(res: *const EnvResult) -> usize {
    if res.is_null() {
        0
    } else {
        (*res).meta_json.len()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_f32_ptr(res: *const EnvResult) -> *const f32 {
    if res.is_null() {
        std::ptr::null()
    } else {
        (*res).floats.as_ptr()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_f32_len(res: *const EnvResult) -> usize {
    if res.is_null() {
        0
    } else {
        (*res).floats.len()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_free(res: *mut EnvResult) {
    if !res.is_null() {
        drop(Box::from_raw(res));
    }
}
