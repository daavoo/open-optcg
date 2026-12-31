#![allow(clippy::missing_safety_doc)]

mod snapshot;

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
use open_optcg_engine::model::{CardInstance, GameState, Phase, PlayerState, TimeLimitState};
use open_optcg_engine::rng::{seed_rng, shuffle};
use open_optcg_scorer::{load_compact, CompactModel};
use serde::{Deserialize, Serialize};
use serde_json::json;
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
    pub trace_off: u32,
    pub trace_len: u32,
    pub snap_off: u32,
    pub snap_len: u32,
    pub next_idx: i32, // -1 if none, else index into EnvResult.entries
}

type SlotOutput = (Option<GameSlot>, ResultEntry, Vec<f32>);

pub struct LoadedScorer {
    model: CompactModel,
    bound_assets: CompactAssets,
}

#[derive(Clone)]
struct FrozenSeat {
    scorer: Arc<LoadedScorer>,
    sample: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrozenSeatObj {
    scorer_id: u32,
    #[serde(default)]
    sample: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(untagged)]
enum FrozenSeatInput {
    Id(u32),
    Obj(FrozenSeatObj),
}

impl FrozenSeatInput {
    fn into_seat(self) -> Option<(u32, bool)> {
        match self {
            Self::Id(0) => None,
            Self::Id(scorer_id) => Some((scorer_id, false)),
            Self::Obj(obj) if obj.scorer_id == 0 => None,
            Self::Obj(obj) => Some((obj.scorer_id, obj.sample)),
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
struct FrozenSeatsSpec {
    p1: Option<FrozenSeatInput>,
    p2: Option<FrozenSeatInput>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordedAction {
    revision: u32,
    action_id: String,
    turn: u32,
    player: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    offered: Option<Vec<String>>,
}

struct GameSlot {
    id: u64,
    state: GameState,
    starting: PlayerId,
    actions: usize,
    pending: Vec<String>,
    own_decks: [FxHashMap<String, i32>; 2],
    p1_id: String,
    p2_id: String,
    frozen: [Option<FrozenSeat>; 2],
    rng_state: u64,
    log: Option<Vec<RecordedAction>>,
    last_snapshot_turn: Option<u32>,
}

pub struct EnvPool {
    db: Arc<CardDb>,
    assets: Arc<CompactAssets>,
    features: CompactFeatures,
    include_privileged: bool,
    include_snapshots: bool,
    num_threads: usize,
    slots: FxHashMap<u64, GameSlot>,
    scorers: FxHashMap<u32, Arc<LoadedScorer>>,
    next_scorer_id: u32,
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
    #[serde(default)]
    record: bool,
    #[serde(default)]
    frozen: Option<FrozenSeatsSpec>,
    #[serde(default)]
    snapshot: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct StepEntry {
    id: u64,
    action: usize,
    next: Option<ResetSpec>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoadStateSpec {
    id: u64,
    state: GameState,
    p1: Option<String>,
    p2: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ForkSpec {
    source_id: u64,
    target_id: u64,
    action: Option<usize>,
    determinize_seed: Option<String>,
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
    trace: Option<String>,
    snapshot: Option<String>,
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

fn fnv1a_64(seed: &str, salt: u64) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ salt;
    for b in seed.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    if h == 0 {
        0x9e3779b97f4a7c15
    } else {
        h
    }
}

fn sample_probs(probs: &[f32], rng: &mut u64) -> usize {
    if probs.len() <= 1 {
        return 0;
    }
    // SplitMix64 step -> uniform f64 in [0, 1)
    *rng = rng.wrapping_add(0x9e3779b97f4a7c15);
    let mut z = *rng;
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
    z ^= z >> 31;
    let u = ((z >> 11) as f64) * (1.0 / ((1u64 << 53) as f64));
    let sum: f64 = probs.iter().map(|&p| (p.max(0.0)) as f64).sum();
    if sum <= 0.0 {
        return (z as usize) % probs.len();
    }
    let target = u * sum;
    let mut acc = 0.0;
    for (idx, &p) in probs.iter().enumerate() {
        acc += (p.max(0.0)) as f64;
        if target <= acc {
            return idx;
        }
    }
    probs.len() - 1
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

fn make_slot(
    db: &CardDb,
    assets: &CompactAssets,
    scorers: &FxHashMap<u32, Arc<LoadedScorer>>,
    spec: &ResetSpec,
) -> Result<GameSlot, String> {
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
    let resolve_seat = |input: Option<FrozenSeatInput>| -> Result<Option<FrozenSeat>, String> {
        match input.and_then(FrozenSeatInput::into_seat) {
            None => Ok(None),
            Some((scorer_id, sample)) => {
                let scorer = scorers
                    .get(&scorer_id)
                    .ok_or_else(|| format!("unknown frozen scorer_id: {scorer_id}"))?;
                Ok(Some(FrozenSeat {
                    scorer: Arc::clone(scorer),
                    sample,
                }))
            }
        }
    };
    let frozen = match spec.frozen {
        Some(f) => [resolve_seat(f.p1)?, resolve_seat(f.p2)?],
        None => [None, None],
    };
    let (state, starting, own_decks) = if let Some(ref snap_val) = spec.snapshot {
        let snap: snapshot::TableSnapshot = serde_json::from_value(snap_val.clone())
            .map_err(|e| format!("snapshot parse error: {e}"))?;
        let mut imported = snapshot::import_position(&snap, db, assets)?;
        imported.state.time_limit = Some(TimeLimitState {
            turns: TRAINING_TIME_LIMIT_TURNS,
            life_drawn_last: None,
            decided_by: None,
        });
        snapshot::determinize_snapshot_state(&mut imported.state, &spec.seed, db)?;
        imported.state.fast_events = true;
        (imported.state, imported.starting, imported.own_decks)
    } else {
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
        (
            state,
            starting,
            [p1_asset.counts.clone(), p2_asset.counts.clone()],
        )
    };
    Ok(GameSlot {
        id: spec.id,
        state,
        starting,
        actions: 0,
        pending: Vec::new(),
        own_decks,
        p1_id,
        p2_id,
        frozen,
        rng_state: fnv1a_64(&spec.seed, spec.id),
        log: if spec.record { Some(Vec::new()) } else { None },
        last_snapshot_turn: None,
    })
}

fn record_step(slot: &mut GameSlot, action_id: &str, offered: Option<Vec<String>>) {
    if let Some(ref mut log) = slot.log {
        log.push(RecordedAction {
            revision: slot.state.revision,
            action_id: action_id.to_string(),
            turn: slot.state.turn,
            player: slot.state.active_player.as_str(),
            offered,
        });
    }
}

fn build_trace_json(db: &CardDb, actions: &[RecordedAction]) -> String {
    json!({
        "rules": {
            "rulesVersion": db.rules_version,
            "cardDataHash": db.card_data_hash,
            "programHash": db.program_hash,
        },
        "timeLimit": { "turns": TRAINING_TIME_LIMIT_TURNS },
        "actions": actions,
    })
    .to_string()
}

#[allow(clippy::too_many_arguments)]
fn advance_slot(
    slot: &mut GameSlot,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
    include_privileged: bool,
    include_snapshots: bool,
    floats: &mut Vec<f32>,
) -> Result<ResultEntry, String> {
    while slot.state.phase != Phase::Finished && slot.actions < MAX_ACTIONS {
        let seat = slot.state.active_player;
        let rich = rich_legal_actions(&mut slot.state, seat, db);
        let obs = build_observation_view(&slot.state, seat, db);
        let offered = filter_pruned_actions(&rich, &slot.state, &obs, db, assets);
        if offered.len() == 1 {
            let aid = offered[0].action_id().to_string();
            record_step(slot, &aid, None);
            apply_action_id(&mut slot.state, db, &aid)
                .map_err(|e| format!("auto-step error on {aid}: {e:?}"))?;
            slot.actions += 1;
            continue;
        }
        let deck_idx = if seat == PlayerId::P1 { 0 } else { 1 };
        if let Some(ref frozen_seat) = slot.frozen[deck_idx] {
            let loaded = &frozen_seat.scorer;
            let enc = encode_compact_decision(
                &slot.state,
                &obs,
                &offered,
                Some(&slot.own_decks[deck_idx]),
                db,
                &loaded.bound_assets,
                features,
            );
            let score = loaded
                .model
                .score_encoded(&enc)
                .map_err(|e| format!("frozen scorer error: {e}"))?;
            let pick = if frozen_seat.sample {
                sample_probs(&score.probs, &mut slot.rng_state)
            } else {
                let mut best = 0usize;
                for i in 1..score.probs.len() {
                    if score.probs[i] > score.probs[best] {
                        best = i;
                    }
                }
                best
            };
            let aid = offered[pick].action_id().to_string();
            let offered_ids = if slot.log.is_some() {
                Some(offered.iter().map(|a| a.action_id().to_string()).collect())
            } else {
                None
            };
            record_step(slot, &aid, offered_ids);
            apply_action_id(&mut slot.state, db, &aid)
                .map_err(|e| format!("frozen apply error on {aid}: {e:?}"))?;
            slot.actions += 1;
            continue;
        }
        slot.pending = offered.iter().map(|a| a.action_id().to_string()).collect();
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
        let exported_snapshot = if include_snapshots
            && slot.last_snapshot_turn != Some(slot.state.turn)
            && slot.state.phase == Phase::Main
            && slot.state.pending_effect.is_none()
            && slot.state.pending_trigger.is_none()
            && slot.state.active_attack.is_none()
            && slot.state.start_of_turn_suspended != Some(true)
        {
            let snap = snapshot::export_main_snapshot(
                &slot.state,
                slot.starting,
                &slot.own_decks,
                db,
                assets,
            );
            if snap.is_some() {
                slot.last_snapshot_turn = Some(slot.state.turn);
            }
            snap
        } else {
            None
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
            snapshot: exported_snapshot,
            ..Default::default()
        });
    }
    slot.pending.clear();
    let truncated = slot.state.phase != Phase::Finished;
    let trace = slot
        .log
        .as_ref()
        .map(|actions| build_trace_json(db, actions));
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
        trace,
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
    let (trace_off, trace_len) = match entry.trace.as_deref() {
        Some(s) => push_str(str_buf, s),
        None => (0, 0),
    };
    let (snap_off, snap_len) = match entry.snapshot.as_deref() {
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
        trace_off,
        trace_len,
        snap_off,
        snap_len,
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
    include_snapshots: u8,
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
        include_snapshots: include_snapshots != 0,
        num_threads: threads,
        slots: FxHashMap::default(),
        scorers: FxHashMap::default(),
        next_scorer_id: 1,
    }))
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_free(env: *mut EnvPool) {
    if !env.is_null() {
        drop(Box::from_raw(env));
    }
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_load_scorer(
    env: *mut EnvPool,
    pack_ptr: *const u8,
    pack_len: usize,
    adapter_ptr: *const u8,
    adapter_len: usize,
) -> u32 {
    if env.is_null() || pack_ptr.is_null() || pack_len == 0 {
        return 0;
    }
    let pool = &mut *env;
    let Ok(pack_json) = std::str::from_utf8(slice::from_raw_parts(pack_ptr, pack_len)) else {
        return 0;
    };
    let adapter_json = if adapter_ptr.is_null() || adapter_len == 0 {
        None
    } else {
        match std::str::from_utf8(slice::from_raw_parts(adapter_ptr, adapter_len)) {
            Ok(s) => Some(s),
            Err(_) => return 0,
        }
    };
    let Ok(model) = load_compact(pack_json, adapter_json) else {
        return 0;
    };
    let bound_assets = pool.assets.clone_with_card_rows(model.card_rows().clone());
    let id = pool.next_scorer_id;
    pool.next_scorer_id = pool.next_scorer_id.wrapping_add(1).max(1);
    pool.scorers.insert(
        id,
        Arc::new(LoadedScorer {
            model,
            bound_assets,
        }),
    );
    id
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_drop_scorer(env: *mut EnvPool, scorer_id: u32) -> u8 {
    if env.is_null() {
        return 0;
    }
    let pool = &mut *env;
    u8::from(pool.scorers.remove(&scorer_id).is_some())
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
    let scorers = &pool.scorers;
    let features = pool.features;
    let include_privileged = pool.include_privileged;
    let include_snapshots = pool.include_snapshots;

    let mut chunk_outputs: Vec<Vec<SlotOutput>> = Vec::with_capacity(threads);
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in specs.chunks(chunk_size) {
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for spec in chunk {
                    let mut floats = Vec::new();
                    match make_slot(db, assets, scorers, spec) {
                        Ok(mut slot) => {
                            let p1 = slot.p1_id.clone();
                            let p2 = slot.p2_id.clone();
                            match advance_slot(
                                &mut slot,
                                db,
                                assets,
                                features,
                                include_privileged,
                                include_snapshots,
                                &mut floats,
                            ) {
                                Ok(mut entry) => {
                                    entry.p1 = Some(p1);
                                    entry.p2 = Some(p2);
                                    let keep = if entry.done { None } else { Some(slot) };
                                    local.push((keep, entry, floats));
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
    let scorers = &pool.scorers;
    let features = pool.features;
    let include_privileged = pool.include_privileged;
    let include_snapshots = pool.include_snapshots;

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
                    let offered_for_log = if slot.log.is_some() {
                        Some(slot.pending.clone())
                    } else {
                        None
                    };
                    record_step(&mut slot, &chosen, offered_for_log);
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
                        include_snapshots,
                        &mut floats,
                    ) {
                        Ok(mut entry) => {
                            if entry.done {
                                if let Some(ref next_spec) = req.next {
                                    match make_slot(db, assets, scorers, next_spec) {
                                        Ok(mut next_slot) => {
                                            let p1 = next_slot.p1_id.clone();
                                            let p2 = next_slot.p2_id.clone();
                                            match advance_slot(
                                                &mut next_slot,
                                                db,
                                                assets,
                                                features,
                                                include_privileged,
                                                include_snapshots,
                                                &mut floats,
                                            ) {
                                                Ok(mut ne) => {
                                                    ne.p1 = Some(p1);
                                                    ne.p2 = Some(p2);
                                                    let keep = if ne.done {
                                                        None
                                                    } else {
                                                        Some(next_slot)
                                                    };
                                                    entry.next = Some(Box::new(ne));
                                                    local.push((keep, entry, floats));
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

fn determinize_for_viewer(state: &mut GameState, viewer: PlayerId, seed_str: &str, _db: &CardDb) {
    if state.pending_trigger.is_some() {
        return;
    }
    let can_shuffle_own_deck = state.pending_effect.is_none();
    state.recorded_shuffles = None;
    let mut rng = seed_rng(seed_str);
    let opp = viewer.opponent();

    let known_own_top = state
        .players
        .get(viewer)
        .known_own_deck_top
        .as_ref()
        .map(|c| c.instance_id.clone());
    let known_opp_top = state
        .players
        .get(viewer)
        .known_opponent_deck_top
        .as_ref()
        .map(|c| c.instance_id.clone());

    {
        let vp = state.players.get_mut(viewer);
        let pin_own = if can_shuffle_own_deck {
            usize::from(
                known_own_top
                    .as_ref()
                    .is_some_and(|id| vp.deck.first().is_some_and(|t| &t.instance_id == id)),
            )
        } else {
            vp.deck.len()
        };
        let mut pool: Vec<CardInstance> = Vec::new();
        for mut c in vp.deck.drain(pin_own..) {
            c.face_up = None;
            pool.push(c);
        }
        let mut face_down_slots: Vec<(usize, Option<bool>)> = Vec::new();
        for (idx, c) in vp.life.iter().enumerate() {
            if c.face_up != Some(true) {
                face_down_slots.push((idx, c.face_up));
                let mut stripped = c.clone();
                stripped.face_up = None;
                pool.push(stripped);
            }
        }
        let (mut shuffled, next_rng) = shuffle(&pool, rng);
        rng = next_rng;
        for (idx, orig_fu) in face_down_slots {
            if let Some(mut card) = shuffled.pop() {
                card.face_up = orig_fu;
                vp.life[idx] = card;
            }
        }
        vp.deck.extend(shuffled);
    }

    {
        let op = state.players.get_mut(opp);
        let pin_opp = usize::from(
            known_opp_top
                .as_ref()
                .is_some_and(|id| op.deck.first().is_some_and(|t| &t.instance_id == id)),
        );
        let hand_count = op.hand.len();
        let mut pool: Vec<CardInstance> = Vec::new();
        for mut c in op.hand.drain(..) {
            c.face_up = None;
            pool.push(c);
        }
        for mut c in op.deck.drain(pin_opp..) {
            c.face_up = None;
            pool.push(c);
        }
        let mut face_down_slots: Vec<(usize, Option<bool>)> = Vec::new();
        for (idx, c) in op.life.iter().enumerate() {
            if c.face_up != Some(true) {
                face_down_slots.push((idx, c.face_up));
                let mut stripped = c.clone();
                stripped.face_up = None;
                pool.push(stripped);
            }
        }
        let (mut shuffled, next_rng) = shuffle(&pool, rng);
        rng = next_rng;
        for (idx, orig_fu) in face_down_slots {
            if let Some(mut card) = shuffled.pop() {
                card.face_up = orig_fu;
                op.life[idx] = card;
            }
        }
        for _ in 0..hand_count {
            if let Some(card) = shuffled.pop() {
                op.hand.push(card);
            }
        }
        op.deck.extend(shuffled);
        op.known_own_deck_top = None;
        op.known_opponent_deck_top = None;
    }

    state.rng_state = rng;
}

fn counts_from_player(p: &PlayerState) -> FxHashMap<String, i32> {
    let mut m: FxHashMap<String, i32> = FxHashMap::default();
    for c in p
        .deck
        .iter()
        .chain(p.hand.iter())
        .chain(p.life.iter())
        .chain(p.trash.iter())
    {
        *m.entry(c.card_number.clone()).or_insert(0) += 1;
    }
    for c in &p.board {
        *m.entry(c.card_number.clone()).or_insert(0) += 1;
    }
    if let Some(ref st) = p.stage {
        *m.entry(st.card_number.clone()).or_insert(0) += 1;
    }
    m
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_load_states(
    env: *mut EnvPool,
    req_ptr: *const u8,
    req_len: usize,
) -> *mut EnvResult {
    if env.is_null() || req_ptr.is_null() {
        return make_error_result("null pointer".to_string());
    }
    let pool = &mut *env;
    let bytes = slice::from_raw_parts(req_ptr, req_len);
    let specs: Vec<LoadStateSpec> = match serde_json::from_slice(bytes) {
        Ok(s) => s,
        Err(e) => return make_error_result(format!("load_states parse error: {e}")),
    };
    let mut packed = Vec::with_capacity(specs.len());
    for mut spec in specs {
        spec.state.fast_events = true;
        let starting = spec.state.active_player;
        let p1_counts = counts_from_player(spec.state.players.get(PlayerId::P1));
        let p2_counts = counts_from_player(spec.state.players.get(PlayerId::P2));
        let p1_id = spec.p1.unwrap_or_else(|| {
            spec.state
                .players
                .get(PlayerId::P1)
                .leader_card_number
                .clone()
        });
        let p2_id = spec.p2.unwrap_or_else(|| {
            spec.state
                .players
                .get(PlayerId::P2)
                .leader_card_number
                .clone()
        });
        let mut slot = GameSlot {
            id: spec.id,
            state: spec.state,
            starting,
            actions: 0,
            pending: Vec::new(),
            own_decks: [p1_counts, p2_counts],
            p1_id: p1_id.clone(),
            p2_id: p2_id.clone(),
            frozen: [None, None],
            rng_state: 0,
            log: None,
            last_snapshot_turn: None,
        };
        let mut floats = Vec::new();
        match advance_slot(
            &mut slot,
            &pool.db,
            &pool.assets,
            pool.features,
            pool.include_privileged,
            pool.include_snapshots,
            &mut floats,
        ) {
            Ok(mut entry) => {
                entry.p1 = Some(p1_id);
                entry.p2 = Some(p2_id);
                if !entry.done {
                    pool.slots.insert(slot.id, slot);
                } else {
                    pool.slots.remove(&slot.id);
                }
                packed.push((entry, floats));
            }
            Err(e) => {
                pool.slots.remove(&slot.id);
                packed.push((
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
    pack_batch(packed)
}

#[no_mangle]
pub unsafe extern "C" fn optcg_env_fork(
    env: *mut EnvPool,
    req_ptr: *const u8,
    req_len: usize,
) -> *mut EnvResult {
    if env.is_null() || req_ptr.is_null() {
        return make_error_result("null pointer".to_string());
    }
    let pool = &mut *env;
    let bytes = slice::from_raw_parts(req_ptr, req_len);
    let specs: Vec<ForkSpec> = match serde_json::from_slice(bytes) {
        Ok(s) => s,
        Err(e) => return make_error_result(format!("fork parse error: {e}")),
    };
    let n = specs.len();
    let threads = pool.num_threads.min(n.max(1));
    let chunk_size = n.div_ceil(threads).max(1);
    let db = &pool.db;
    let assets = &pool.assets;
    let features = pool.features;
    let include_privileged = pool.include_privileged;
    let include_snapshots = pool.include_snapshots;
    let slots_ref = &pool.slots;

    let mut chunk_outputs: Vec<Vec<SlotOutput>> = Vec::with_capacity(threads);
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in specs.chunks(chunk_size) {
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for req in chunk {
                    let mut floats = Vec::new();
                    let Some(src) = slots_ref.get(&req.source_id) else {
                        local.push((
                            None,
                            ResultEntry {
                                id: req.target_id,
                                done: true,
                                truncated: Some(true),
                                error: Some(format!("Unknown source game {}", req.source_id)),
                                ..Default::default()
                            },
                            floats,
                        ));
                        continue;
                    };
                    if req.action.is_none() && req.determinize_seed.is_none() {
                        let snap = GameSlot {
                            id: req.target_id,
                            state: src.state.clone(),
                            starting: src.starting,
                            actions: src.actions,
                            pending: src.pending.clone(),
                            own_decks: src.own_decks.clone(),
                            p1_id: src.p1_id.clone(),
                            p2_id: src.p2_id.clone(),
                            frozen: [None, None],
                            rng_state: 0,
                            log: None,
                            last_snapshot_turn: None,
                        };
                        let entry = ResultEntry {
                            id: req.target_id,
                            done: false,
                            turn: snap.state.turn,
                            ..Default::default()
                        };
                        local.push((Some(snap), entry, floats));
                        continue;
                    }
                    let mut child = GameSlot {
                        id: req.target_id,
                        state: src.state.clone(),
                        starting: src.starting,
                        actions: src.actions,
                        pending: Vec::new(),
                        own_decks: src.own_decks.clone(),
                        p1_id: src.p1_id.clone(),
                        p2_id: src.p2_id.clone(),
                        frozen: [None, None],
                        rng_state: 0,
                        log: None,
                        last_snapshot_turn: None,
                    };
                    if let Some(ref det_seed) = req.determinize_seed {
                        let viewer = child.state.active_player;
                        determinize_for_viewer(&mut child.state, viewer, det_seed, db);
                    }
                    if let Some(act_idx) = req.action {
                        let Some(chosen) = src.pending.get(act_idx).cloned() else {
                            local.push((
                                None,
                                ResultEntry {
                                    id: req.target_id,
                                    done: true,
                                    truncated: Some(true),
                                    error: Some(format!(
                                        "source {}: no pending action {}",
                                        req.source_id, act_idx
                                    )),
                                    ..Default::default()
                                },
                                floats,
                            ));
                            continue;
                        };
                        if let Err(e) = apply_action_id(&mut child.state, db, &chosen) {
                            local.push((
                                None,
                                ResultEntry {
                                    id: req.target_id,
                                    done: true,
                                    truncated: Some(true),
                                    error: Some(format!("fork apply error on {chosen}: {e:?}")),
                                    ..Default::default()
                                },
                                floats,
                            ));
                            continue;
                        }
                        child.actions += 1;
                    }
                    match advance_slot(
                        &mut child,
                        db,
                        assets,
                        features,
                        include_privileged,
                        include_snapshots,
                        &mut floats,
                    ) {
                        Ok(entry) => {
                            let keep = if entry.done { None } else { Some(child) };
                            local.push((keep, entry, floats));
                        }
                        Err(e) => {
                            local.push((
                                None,
                                ResultEntry {
                                    id: req.target_id,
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
pub unsafe extern "C" fn optcg_env_drop(
    env: *mut EnvPool,
    req_ptr: *const u8,
    req_len: usize,
) -> usize {
    if env.is_null() || req_ptr.is_null() {
        return 0;
    }
    let pool = &mut *env;
    let bytes = slice::from_raw_parts(req_ptr, req_len);
    let Ok(ids) = serde_json::from_slice::<Vec<u64>>(bytes) else {
        return 0;
    };
    let mut removed = 0usize;
    for id in ids {
        if pool.slots.remove(&id).is_some() {
            removed += 1;
        }
    }
    removed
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
        assert_eq!(std::mem::size_of::<CResultEntry>(), 104);
        assert_eq!(std::mem::align_of::<CResultEntry>(), 8);
    }

    #[test]
    fn binary_reset_step_fast_trace_and_next_reset_smoke() {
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
            let env = optcg_env_new(bp.as_ptr(), ap.as_ptr(), 2, 1, feat.as_ptr(), 0);
            assert!(!env.is_null());

            let reset_req =
                br#"[{"id":1,"p1":"random","p2":"random","seed":"native-bin-test","record":true}]"#;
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
                if done {
                    assert!(cur.trace_len > 0, "expected recorded trace JSON on done");
                    let sbuf =
                        slice::from_raw_parts(optcg_result_str_ptr(r), optcg_result_str_len(r));
                    let trace_raw = std::str::from_utf8(
                        &sbuf[cur.trace_off as usize..(cur.trace_off + cur.trace_len) as usize],
                    )
                    .unwrap();
                    let parsed: serde_json::Value = serde_json::from_str(trace_raw).unwrap();
                    assert!(parsed["actions"].as_array().unwrap().len() >= 2);
                }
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
                let entries =
                    slice::from_raw_parts(optcg_result_entries_ptr(r), optcg_result_entries_len(r));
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

    #[test]
    fn snapshot_export_import_round_trip() {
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
            let env = optcg_env_new(bp.as_ptr(), ap.as_ptr(), 2, 0, feat.as_ptr(), 1);
            assert!(!env.is_null());

            let reset_req =
                br#"[{"id":1,"p1":"random","p2":"random","seed":"native-snap-export"}]"#;
            let res = optcg_env_reset(env, reset_req.as_ptr(), reset_req.len());
            assert_eq!(optcg_result_batch_err_len(res), 0);
            optcg_result_free(res);

            let mut captured_snap: Option<serde_json::Value> = None;
            for _ in 0..200 {
                let ids = [1u64];
                let acts = [0u32];
                let r = optcg_env_step_fast(env, ids.as_ptr(), acts.as_ptr(), 1);
                assert_eq!(optcg_result_batch_err_len(r), 0);
                let cur = *optcg_result_entries_ptr(r);
                if cur.snap_len > 0 {
                    let sbuf =
                        slice::from_raw_parts(optcg_result_str_ptr(r), optcg_result_str_len(r));
                    let raw = std::str::from_utf8(
                        &sbuf[cur.snap_off as usize..(cur.snap_off + cur.snap_len) as usize],
                    )
                    .unwrap();
                    captured_snap = Some(serde_json::from_str(raw).unwrap());
                    optcg_result_free(r);
                    break;
                }
                let done = (cur.flags & FLAG_DONE) != 0;
                optcg_result_free(r);
                if done {
                    break;
                }
            }
            let snap = captured_snap.expect("expected a main-phase TableSnapshot export");
            let reimport_req = serde_json::to_vec(&json!([{
                "id": 99,
                "p1": "random",
                "p2": "random",
                "seed": "native-snap-reimport",
                "snapshot": snap,
            }]))
            .unwrap();
            let r_imp = optcg_env_reset(env, reimport_req.as_ptr(), reimport_req.len());
            assert_eq!(optcg_result_batch_err_len(r_imp), 0);
            let e_imp = *optcg_result_entries_ptr(r_imp);
            assert_eq!(
                e_imp.err_len, 0,
                "snapshot reimport should succeed without error"
            );
            let mut done = (e_imp.flags & FLAG_DONE) != 0;
            optcg_result_free(r_imp);

            for _ in 0..2000 {
                if done {
                    break;
                }
                let ids = [99u64];
                let acts = [0u32];
                let r = optcg_env_step_fast(env, ids.as_ptr(), acts.as_ptr(), 1);
                assert_eq!(optcg_result_batch_err_len(r), 0);
                let cur = *optcg_result_entries_ptr(r);
                assert_eq!(cur.err_len, 0, "reimported game should step cleanly");
                done = (cur.flags & FLAG_DONE) != 0;
                optcg_result_free(r);
            }
            assert!(done, "reimported game should finish");
            optcg_env_free(env);
        }
    }

    #[test]
    fn drop_scorer_while_frozen_game_in_flight_finishes_cleanly() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let bundle = root.join("dist/mechanics-bundle.json");
        let assets = root.join("dist/compact-assets.json");
        let pack_path = root.join("packages/web/src/scorer-model.json");
        if !bundle.exists() || !assets.exists() || !pack_path.exists() {
            return;
        }
        let pack_bytes = std::fs::read(&pack_path).unwrap();
        let bp = CString::new(bundle.to_str().unwrap()).unwrap();
        let ap = CString::new(assets.to_str().unwrap()).unwrap();
        let feat = CString::new("").unwrap();
        unsafe {
            let env = optcg_env_new(bp.as_ptr(), ap.as_ptr(), 2, 0, feat.as_ptr(), 0);
            assert!(!env.is_null());
            let sid = optcg_env_load_scorer(
                env,
                pack_bytes.as_ptr(),
                pack_bytes.len(),
                std::ptr::null(),
                0,
            );
            assert!(sid > 0);
            let reset_req = serde_json::to_vec(&json!([{
                "id": 7,
                "p1": "random",
                "p2": "random",
                "seed": "drop-while-in-flight",
                "frozen": { "p2": { "scorerId": sid, "sample": true } },
            }]))
            .unwrap();
            let res = optcg_env_reset(env, reset_req.as_ptr(), reset_req.len());
            assert_eq!(optcg_result_batch_err_len(res), 0);
            let e = *optcg_result_entries_ptr(res);
            assert_eq!(e.err_len, 0);
            let mut done = (e.flags & FLAG_DONE) != 0;
            optcg_result_free(res);

            // Evict scorer ID from pool map while slot 7 holds its Arc<LoadedScorer>.
            assert_eq!(optcg_env_drop_scorer(env, sid), 1);

            for _ in 0..2000 {
                if done {
                    break;
                }
                let ids = [7u64];
                let acts = [0u32];
                let r = optcg_env_step_fast(env, ids.as_ptr(), acts.as_ptr(), 1);
                assert_eq!(optcg_result_batch_err_len(r), 0);
                let cur = *optcg_result_entries_ptr(r);
                assert_eq!(cur.err_len, 0, "evicted frozen scorer should keep game alive");
                done = (cur.flags & FLAG_DONE) != 0;
                optcg_result_free(r);
            }
            assert!(done, "game with evicted frozen scorer should finish cleanly");
            optcg_env_free(env);
        }
    }
}
