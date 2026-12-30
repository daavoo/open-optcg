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
use open_optcg_engine::model::{GameState, Phase};
use serde::Deserialize;
use std::ffi::CStr;
use std::os::raw::c_char;
use std::slice;
use std::sync::Arc;

const MAX_ACTIONS: usize = 1500;
const TRAINING_TIME_LIMIT_TURNS: u32 = 20;

pub const FLAG_DONE: u32 = 1 << 0;
pub const FLAG_HAS_TRUNCATED: u32 = 1 << 1;
pub const FLAG_TRUNCATED: u32 = 1 << 2;
pub const FLAG_HAS_COMPACT: u32 = 1 << 3;
pub const FLAG_HAS_PRIV: u32 = 1 << 4;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct CResultEntry {
    pub id: u64,
    pub flags: u32,
    pub turn: u32,
    pub seat: u8,     // 0=none, 1=p1, 2=p2
    pub winner: u8,   // 0=none, 1=p1, 2=p2
    pub starting: u8, // 0=none, 1=p1, 2=p2
    pub capped: u8,   // 0=none, 1=p1, 2=p2
    pub g_off: u32,
    pub g_len: u32,
    pub c_off: u32,
    pub c_count: u32,
    pub c_w: u32,
    pub o_off: u32,
    pub o_count: u32,
    pub o_w: u32,
    pub p_off: u32,
    pub p_len: u32,
    pub p1_off: u32,
    pub p1_len: u32,
    pub p2_off: u32,
    pub p2_len: u32,
    pub err_off: u32,
    pub err_len: u32,
    pub next_idx: i32, // -1 if none, else index into EnvResult.entries
}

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
    entries: Vec<CResultEntry>,
    top_len: usize,
    str_buf: Vec<u8>,
    batch_err_len: usize,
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

#[derive(Default)]
struct ResultEntry {
    id: u64,
    done: bool,
    seat: Option<&'static str>,
    turn: u32,
    winner: Option<&'static str>,
    starting: Option<&'static str>,
    truncated: Option<bool>,
    capped: Option<&'static str>,
    p1: Option<String>,
    p2: Option<String>,
    g_off: Option<usize>,
    g_len: Option<usize>,
    c_off: Option<usize>,
    c_count: Option<usize>,
    c_w: Option<usize>,
    o_off: Option<usize>,
    o_count: Option<usize>,
    o_w: Option<usize>,
    p_off: Option<usize>,
    p_len: Option<usize>,
    error: Option<String>,
    next: Option<Box<ResultEntry>>,
}

fn encode_seat(s: Option<&str>) -> u8 {
    match s {
        Some("p1") => 1,
        Some("p2") => 2,
        _ => 0,
    }
}

fn push_str(buf: &mut Vec<u8>, s: &str) -> (u32, u32) {
    let off = buf.len() as u32;
    let bytes = s.as_bytes();
    buf.extend_from_slice(bytes);
    (off, bytes.len() as u32)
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
            time_limit: Some(TRAINING_TIME_LIMIT_TURNS),
            recorded_shuffles: None,
        },
    );
    state.fast_events = true;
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

fn flatten_entry(
    entry: &ResultEntry,
    float_delta: usize,
    str_buf: &mut Vec<u8>,
    next_idx: i32,
) -> CResultEntry {
    let mut flags = 0u32;
    if entry.done {
        flags |= FLAG_DONE;
    }
    if let Some(t) = entry.truncated {
        flags |= FLAG_HAS_TRUNCATED;
        if t {
            flags |= FLAG_TRUNCATED;
        }
    }
    let (mut g_off, mut g_len, mut c_off, mut c_count, mut c_w, mut o_off, mut o_count, mut o_w) =
        (0u32, 0u32, 0u32, 0u32, 0u32, 0u32, 0u32, 0u32);
    if let (Some(go), Some(gl), Some(co), Some(cc), Some(cw), Some(oo), Some(oc), Some(ow)) = (
        entry.g_off,
        entry.g_len,
        entry.c_off,
        entry.c_count,
        entry.c_w,
        entry.o_off,
        entry.o_count,
        entry.o_w,
    ) {
        flags |= FLAG_HAS_COMPACT;
        g_off = (go + float_delta) as u32;
        g_len = gl as u32;
        c_off = (co + float_delta) as u32;
        c_count = cc as u32;
        c_w = cw as u32;
        o_off = (oo + float_delta) as u32;
        o_count = oc as u32;
        o_w = ow as u32;
    }
    let (mut p_off, mut p_len) = (0u32, 0u32);
    if let (Some(po), Some(pl)) = (entry.p_off, entry.p_len) {
        flags |= FLAG_HAS_PRIV;
        p_off = (po + float_delta) as u32;
        p_len = pl as u32;
    }
    let (p1_off, p1_len) = match entry.p1.as_deref() {
        Some(s) => push_str(str_buf, s),
        None => (0, 0),
    };
    let (p2_off, p2_len) = match entry.p2.as_deref() {
        Some(s) => push_str(str_buf, s),
        None => (0, 0),
    };
    let (err_off, err_len) = match entry.error.as_deref() {
        Some(s) => push_str(str_buf, s),
        None => (0, 0),
    };
    CResultEntry {
        id: entry.id,
        flags,
        turn: entry.turn,
        seat: encode_seat(entry.seat),
        winner: encode_seat(entry.winner),
        starting: encode_seat(entry.starting),
        capped: encode_seat(entry.capped),
        g_off,
        g_len,
        c_off,
        c_count,
        c_w,
        o_off,
        o_count,
        o_w,
        p_off,
        p_len,
        p1_off,
        p1_len,
        p2_off,
        p2_len,
        err_off,
        err_len,
        next_idx,
    }
}

fn make_error_result(msg: String) -> *mut EnvResult {
    let bytes = msg.into_bytes();
    let batch_err_len = bytes.len();
    Box::into_raw(Box::new(EnvResult {
        entries: Vec::new(),
        top_len: 0,
        str_buf: bytes,
        batch_err_len,
        floats: Vec::new(),
    }))
}

fn pack_batch(results_and_floats: Vec<(ResultEntry, Vec<f32>)>) -> *mut EnvResult {
    let top_len = results_and_floats.len();
    let total_floats: usize = results_and_floats.iter().map(|(_, f)| f.len()).sum();
    let mut floats = Vec::with_capacity(total_floats);
    let mut entries = Vec::with_capacity(top_len);
    let mut children: Vec<CResultEntry> = Vec::new();
    let mut str_buf = Vec::new();

    for (entry, chunk) in results_and_floats {
        let delta = floats.len();
        floats.extend_from_slice(&chunk);
        let next_idx = if let Some(ref child) = entry.next {
            let idx = (top_len + children.len()) as i32;
            children.push(flatten_entry(child, delta, &mut str_buf, -1));
            idx
        } else {
            -1
        };
        entries.push(flatten_entry(&entry, delta, &mut str_buf, next_idx));
    }
    entries.extend(children);
    Box::into_raw(Box::new(EnvResult {
        entries,
        top_len,
        str_buf,
        batch_err_len: 0,
        floats,
    }))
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

    let mut chunk_outputs: Vec<Vec<SlotOutput>> = Vec::with_capacity(threads);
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

fn run_step_batch(pool: &mut EnvPool, actions: Vec<StepEntry>) -> *mut EnvResult {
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

    let mut chunk_outputs: Vec<Vec<SlotOutput>> = Vec::with_capacity(threads);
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
    run_step_batch(pool, actions)
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_step_fast(
    env: *mut EnvPool,
    ids_ptr: *const u64,
    actions_ptr: *const u32,
    count: usize,
) -> *mut EnvResult {
    if env.is_null() || (count > 0 && (ids_ptr.is_null() || actions_ptr.is_null())) {
        return make_error_result("null pointer".to_string());
    }
    let pool = &mut *env;
    let actions = if count == 0 {
        Vec::new()
    } else {
        let ids = slice::from_raw_parts(ids_ptr, count);
        let acts = slice::from_raw_parts(actions_ptr, count);
        ids.iter()
            .zip(acts.iter())
            .map(|(&id, &action)| StepEntry {
                id,
                action: action as usize,
                next: None,
            })
            .collect()
    };
    run_step_batch(pool, actions)
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_entries_ptr(res: *const EnvResult) -> *const CResultEntry {
    if res.is_null() {
        std::ptr::null()
    } else {
        (*res).entries.as_ptr()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_entries_len(res: *const EnvResult) -> usize {
    if res.is_null() {
        0
    } else {
        (*res).entries.len()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_top_len(res: *const EnvResult) -> usize {
    if res.is_null() {
        0
    } else {
        (*res).top_len
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_str_ptr(res: *const EnvResult) -> *const u8 {
    if res.is_null() {
        std::ptr::null()
    } else {
        (*res).str_buf.as_ptr()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_str_len(res: *const EnvResult) -> usize {
    if res.is_null() {
        0
    } else {
        (*res).str_buf.len()
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_result_batch_err_len(res: *const EnvResult) -> usize {
    if res.is_null() {
        0
    } else {
        (*res).batch_err_len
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;
    use std::path::PathBuf;

    #[test]
    fn c_result_entry_layout() {
        assert_eq!(std::mem::size_of::<CResultEntry>(), 88);
        assert_eq!(std::mem::align_of::<CResultEntry>(), 8);
    }

    #[test]
    fn binary_reset_step_fast_and_next_reset_smoke() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let bundle = root.join("dist/mechanics-bundle.json");
        let assets = root.join("dist/compact-assets.json");
        if !bundle.exists() || !assets.exists() {
            return;
        }
        let bp = CString::new(bundle.to_str().unwrap()).unwrap();
        let ap = CString::new(assets.to_str().unwrap()).unwrap();
        let feat = CString::new("").unwrap();
        unsafe {
            let env = optcg_env_new(bp.as_ptr(), ap.as_ptr(), 2, 1, feat.as_ptr());
            assert!(!env.is_null());

            let reset_req = br#"[{"id":1,"p1":"random","p2":"random","seed":"native-bin-test"}]"#;
            let res = optcg_env_reset(env, reset_req.as_ptr(), reset_req.len());
            assert_eq!(optcg_result_batch_err_len(res), 0);
            assert_eq!(optcg_result_top_len(res), 1);
            let e = *optcg_result_entries_ptr(res);
            assert_eq!(e.id, 1);
            assert_eq!(e.flags & FLAG_DONE, 0);
            assert_ne!(e.flags & FLAG_HAS_COMPACT, 0);
            assert_ne!(e.flags & FLAG_HAS_PRIV, 0);
            assert!(e.p1_len > 0 && e.p2_len > 0);
            assert!(optcg_result_f32_len(res) > 0);
            optcg_result_free(res);

            let mut done = false;
            for _ in 0..2000 {
                let ids = [1u64];
                let acts = [0u32];
                let r = optcg_env_step_fast(env, ids.as_ptr(), acts.as_ptr(), 1);
                assert_eq!(optcg_result_batch_err_len(r), 0);
                let cur = *optcg_result_entries_ptr(r);
                done = (cur.flags & FLAG_DONE) != 0;
                optcg_result_free(r);
                if done {
                    break;
                }
            }
            assert!(done, "game should finish");

            // Reset with next child via optcg_env_step
            let r2 = optcg_env_reset(env, reset_req.as_ptr(), reset_req.len());
            optcg_result_free(r2);
            let mut saw_child = false;
            for _ in 0..2000 {
                let step_req = br#"[{"id":1,"action":0,"next":{"id":1,"p1":"random","p2":"random","seed":"native-bin-next"}}]"#;
                let r = optcg_env_step(env, step_req.as_ptr(), step_req.len());
                let entries = slice::from_raw_parts(
                    optcg_result_entries_ptr(r),
                    optcg_result_entries_len(r),
                );
                let cur = entries[0];
                if (cur.flags & FLAG_DONE) != 0 {
                    assert!(cur.next_idx >= 1);
                    let child = entries[cur.next_idx as usize];
                    assert_eq!(child.id, 1);
                    assert_ne!(child.flags & FLAG_HAS_COMPACT, 0);
                    assert!(child.p1_len > 0 && child.p2_len > 0);
                    saw_child = true;
                    optcg_result_free(r);
                    break;
                }
                optcg_result_free(r);
            }
            assert!(saw_child, "expected next child entry on done");
            optcg_env_free(env);
        }
    }
}
