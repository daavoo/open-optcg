use open_optcg_engine::canonical::hash_state;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::{apply_action_id, legal_action_ids};
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{GameResultReason, GameState, Phase};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::time::Instant;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeckInput {
    leader: String,
    cards: Vec<String>,
    seed_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePayload {
    game_id: String,
    seed: String,
    p1: DeckInput,
    p2: DeckInput,
    seed_mode: Option<String>,
    starting_player: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BenchGame {
    create: CreatePayload,
    actions: Vec<String>,
    expected_final_hash: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    Create {
        #[serde(flatten)]
        payload: Box<CreatePayload>,
    },
    Act {
        #[serde(rename = "actionId")]
        action_id: String,
    },
    DumpPosition,
    BenchReplay {
        games: Vec<BenchGame>,
    },
}

fn state_hash(state: &GameState) -> String {
    let mut val = serde_json::to_value(state).expect("serialize state");
    if let Some(obj) = val.as_object_mut() {
        obj.remove("events");
    }
    hash_state(&val)
}

fn phase_str(phase: Phase) -> &'static str {
    match phase {
        Phase::Mulligan => "mulligan",
        Phase::Main => "main",
        Phase::Block => "block",
        Phase::Counter => "counter",
        Phase::Trigger => "trigger",
        Phase::Finished => "finished",
    }
}

fn reason_str(reason: Option<GameResultReason>) -> Value {
    match reason {
        None => Value::Null,
        Some(GameResultReason::DeckExhaustion) => json!("deck-exhaustion"),
        Some(GameResultReason::Life) => json!("life"),
        Some(GameResultReason::Time) => json!("time"),
    }
}

fn build_game(db: &CardDb, p: &CreatePayload) -> GameState {
    let p1 = ResolvedDeck {
        leader: p.p1.leader.clone(),
        cards: p.p1.cards.clone(),
        seed_key: p.p1.seed_key.clone(),
    };
    let p2 = ResolvedDeck {
        leader: p.p2.leader.clone(),
        cards: p.p2.cards.clone(),
        seed_key: p.p2.seed_key.clone(),
    };
    let seed_mode = match p.seed_mode.as_deref() {
        Some("matchup") => SeedMode::Matchup,
        _ => SeedMode::Seat,
    };
    let starting_player = match p.starting_player.as_deref() {
        Some("p1") => StartingPlayer::Fixed(PlayerId::P1),
        Some("p2") => StartingPlayer::Fixed(PlayerId::P2),
        Some("random") => StartingPlayer::Random,
        _ => StartingPlayer::Fixed(PlayerId::P1),
    };
    create_game_with_db(
        db,
        &CreateGameInput {
            game_id: &p.game_id,
            p1: &p1,
            p2: &p2,
            seed: &p.seed,
            seed_mode,
            starting_player,
            time_limit: None,
            recorded_shuffles: None,
        },
    )
}

fn snapshot(state: &GameState, db: &CardDb, events_count: usize) -> Value {
    json!({
        "ok": true,
        "stateHash": state_hash(state),
        "legalActionIds": legal_action_ids(state, db, state.active_player),
        "revision": state.revision,
        "turn": state.turn,
        "phase": phase_str(state.phase),
        "activePlayer": state.active_player.as_str(),
        "winner": state.winner.map(|w| w.as_str()),
        "resultReason": reason_str(state.result_reason),
        "eventsCount": events_count,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShadowRecord {
    label: String,
    state_before: Value,
    action_id: String,
    expected_after_hash: String,
    expected_legal_before: Vec<String>,
    expected_legal_after: Vec<String>,
    expected_winner: Option<PlayerId>,
    expected_result_reason: Option<GameResultReason>,
}

struct ShadowOutcome {
    passed: usize,
    failed: usize,
    deser_errors: usize,
    panics: usize,
    failures: Vec<String>,
}

fn collect_jsonl_files(path: &std::path::Path) -> Vec<std::path::PathBuf> {
    if path.is_file() {
        return vec![path.to_path_buf()];
    }
    let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(path)
        .unwrap_or_else(|e| panic!("failed to read dir {}: {e}", path.display()))
        .filter_map(|e| e.ok().map(|entry| entry.path()))
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("jsonl"))
        .collect();
    files.sort();
    files
}

fn verify_shadow_record(db: &CardDb, rec: &ShadowRecord) -> Result<(), (&'static str, String)> {
    let mut sb = rec.state_before.clone();
    if let Some(obj) = sb.as_object_mut() {
        obj.entry("events").or_insert_with(|| json!([]));
    }
    let mut state: GameState = match serde_json::from_value(sb) {
        Ok(s) => s,
        Err(e) => {
            return Err((
                "deser",
                format!("{} | action={} | deser: {e}", rec.label, rec.action_id),
            ));
        }
    };

    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let rust_before = legal_action_ids(&state, db, state.active_player);
        if rust_before != rec.expected_legal_before {
            return Err((
                "mismatch",
                format!(
                    "{} | action={} | legalBefore mismatch: ts={} rust={} | ts_only={:?} rust_only={:?}",
                    rec.label,
                    rec.action_id,
                    rec.expected_legal_before.len(),
                    rust_before.len(),
                    rec.expected_legal_before
                        .iter()
                        .filter(|id| !rust_before.contains(id))
                        .take(5)
                        .collect::<Vec<_>>(),
                    rust_before
                        .iter()
                        .filter(|id| !rec.expected_legal_before.contains(id))
                        .take(5)
                        .collect::<Vec<_>>(),
                ),
            ));
        }
        if let Err(e) = apply_action_id(&mut state, db, &rec.action_id) {
            return Err((
                "mismatch",
                format!("{} | action={} | apply error: {e:?}", rec.label, rec.action_id),
            ));
        }
        let rust_hash = state_hash(&state);
        if rust_hash != rec.expected_after_hash {
            return Err((
                "mismatch",
                format!(
                    "{} | action={} | afterHash mismatch: ts={} rust={}",
                    rec.label, rec.action_id, rec.expected_after_hash, rust_hash
                ),
            ));
        }
        if state.winner != rec.expected_winner || state.result_reason != rec.expected_result_reason {
            return Err((
                "mismatch",
                format!(
                    "{} | action={} | result mismatch: ts=({:?}, {:?}) rust=({:?}, {:?})",
                    rec.label,
                    rec.action_id,
                    rec.expected_winner,
                    rec.expected_result_reason,
                    state.winner,
                    state.result_reason
                ),
            ));
        }
        let rust_after = legal_action_ids(&state, db, state.active_player);
        if rust_after != rec.expected_legal_after {
            return Err((
                "mismatch",
                format!(
                    "{} | action={} | legalAfter mismatch: ts={} rust={} | ts_only={:?} rust_only={:?}",
                    rec.label,
                    rec.action_id,
                    rec.expected_legal_after.len(),
                    rust_after.len(),
                    rec.expected_legal_after
                        .iter()
                        .filter(|id| !rust_after.contains(id))
                        .take(5)
                        .collect::<Vec<_>>(),
                    rust_after
                        .iter()
                        .filter(|id| !rec.expected_legal_after.contains(id))
                        .take(5)
                        .collect::<Vec<_>>(),
                ),
            ));
        }
        Ok(())
    }));

    match res {
        Ok(inner) => inner,
        Err(payload) => {
            let msg = payload
                .downcast_ref::<&str>()
                .map(|s| (*s).to_string())
                .or_else(|| payload.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "unknown panic".to_string());
            Err((
                "panic",
                format!("{} | action={} | panic: {msg}", rec.label, rec.action_id),
            ))
        }
    }
}

fn run_shadow_replay(db: &CardDb, target: &str) {
    let start = Instant::now();
    let files = collect_jsonl_files(std::path::Path::new(target));
    let mut records: Vec<ShadowRecord> = Vec::new();
    let mut bad_lines: usize = 0;
    for f in &files {
        let content = std::fs::read_to_string(f)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", f.display()));
        for (i, line) in content.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            match serde_json::from_str::<ShadowRecord>(line) {
                Ok(rec) => records.push(rec),
                Err(e) => {
                    bad_lines += 1;
                    if bad_lines <= 10 {
                        eprintln!("bad JSONL {}:{} -> {e}", f.display(), i + 1);
                    }
                }
            }
        }
    }
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(records.len().max(1));
    let chunk = records.len().div_ceil(threads).max(1);
    let mut total = ShadowOutcome {
        passed: 0,
        failed: 0,
        deser_errors: 0,
        panics: 0,
        failures: Vec::new(),
    };
    let outcomes: Vec<ShadowOutcome> = std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for slice in records.chunks(chunk) {
            handles.push(scope.spawn(move || {
                let mut out = ShadowOutcome {
                    passed: 0,
                    failed: 0,
                    deser_errors: 0,
                    panics: 0,
                    failures: Vec::new(),
                };
                for rec in slice {
                    match verify_shadow_record(db, rec) {
                        Ok(()) => out.passed += 1,
                        Err((kind, msg)) => {
                            out.failed += 1;
                            if kind == "deser" {
                                out.deser_errors += 1;
                            } else if kind == "panic" {
                                out.panics += 1;
                            }
                            if out.failures.len() < 200 {
                                out.failures.push(msg);
                            }
                        }
                    }
                }
                out
            }));
        }
        handles.into_iter().map(|h| h.join().expect("thread join")).collect()
    });
    for o in outcomes {
        total.passed += o.passed;
        total.failed += o.failed;
        total.deser_errors += o.deser_errors;
        total.panics += o.panics;
        total.failures.extend(o.failures);
    }
    let elapsed = start.elapsed().as_secs_f64();
    println!(
        "SHADOW REPLAY: files={} records={} bad_lines={} passed={} failed={} (deser={} panic={}) elapsed={elapsed:.2}s",
        files.len(),
        records.len(),
        bad_lines,
        total.passed,
        total.failed,
        total.deser_errors,
        total.panics,
    );
    let mut seen_keys: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut printed = 0usize;
    for msg in &total.failures {
        let key = msg.split(" | ").nth(2).unwrap_or(msg).chars().take(120).collect::<String>();
        if seen_keys.insert(key) {
            println!("  FAIL: {msg}");
            printed += 1;
            if printed >= 40 {
                println!("  ... (truncated, {} total failure messages captured)", total.failures.len());
                break;
            }
        }
    }
    if total.failed > 0 || bad_lines > 0 {
        std::process::exit(1);
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bundle_path = args
        .get(1)
        .cloned()
        .unwrap_or_else(|| "dist/mechanics-bundle.json".to_string());
    let raw = std::fs::read_to_string(&bundle_path)
        .unwrap_or_else(|e| panic!("failed to read bundle {bundle_path}: {e}"));
    let db = CardDb::from_bundle_json(&raw).expect("failed to parse mechanics bundle");

    if args.get(2).map(String::as_str) == Some("--shadow-replay") {
        let target = args.get(3).expect("--shadow-replay requires a path");
        run_shadow_replay(&db, target);
        return;
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut current: Option<GameState> = None;

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(e) => {
                let _ = writeln!(out, "{}", json!({"ok": false, "error": format!("read error: {e}")}));
                let _ = out.flush();
                break;
            }
        };
        if line.trim().is_empty() {
            continue;
        }
        let cmd: Command = match serde_json::from_str(&line) {
            Ok(c) => c,
            Err(e) => {
                let _ = writeln!(out, "{}", json!({"ok": false, "error": format!("parse error: {e}")}));
                let _ = out.flush();
                continue;
            }
        };
        let resp = match cmd {
            Command::Create { payload } => {
                let s = build_game(&db, &payload);
                let snap = snapshot(&s, &db, s.events.len());
                current = Some(s);
                snap
            }
            Command::Act { action_id } => match current.as_mut() {
                None => json!({"ok": false, "error": "no active game"}),
                Some(s) => match apply_action_id(s, &db, &action_id) {
                    Ok(evs) => snapshot(s, &db, evs.len()),
                    Err(e) => json!({"ok": false, "error": format!("{e:?}")}),
                },
            },
            Command::DumpPosition => match current.as_ref() {
                None => json!({"ok": false, "error": "no active game"}),
                Some(s) => {
                    let mut val = serde_json::to_value(s).expect("serialize state");
                    if let Some(obj) = val.as_object_mut() {
                        obj.remove("events");
                    }
                    json!({"ok": true, "position": val})
                }
            },
            Command::BenchReplay { games } => {
                let mut total_actions: usize = 0;
                let mut mismatched: usize = 0;
                let start = Instant::now();
                for g in &games {
                    let mut s = build_game(&db, &g.create);
                    for aid in &g.actions {
                        let _ = legal_action_ids(&s, &db, s.active_player);
                        if let Err(e) = apply_action_id(&mut s, &db, aid) {
                            mismatched += 1;
                            eprintln!("bench error in {}: {e:?} on {aid}", g.create.game_id);
                            break;
                        }
                        total_actions += 1;
                    }
                    if let Some(ref exp) = g.expected_final_hash {
                        if state_hash(&s) != *exp {
                            mismatched += 1;
                        }
                    }
                }
                let elapsed_us = start.elapsed().as_micros();
                let start_apply = Instant::now();
                for g in &games {
                    let mut s = build_game(&db, &g.create);
                    for aid in &g.actions {
                        if apply_action_id(&mut s, &db, aid).is_err() {
                            break;
                        }
                    }
                }
                let apply_only_us = start_apply.elapsed().as_micros();
                let start_fast = Instant::now();
                for g in &games {
                    let mut s = build_game(&db, &g.create);
                    s.fast_events = true;
                    for aid in &g.actions {
                        let _ = legal_action_ids(&s, &db, s.active_player);
                        if apply_action_id(&mut s, &db, aid).is_err() {
                            break;
                        }
                    }
                }
                let fast_events_us = start_fast.elapsed().as_micros();
                let threads = std::thread::available_parallelism()
                    .map(|n| n.get())
                    .unwrap_or(1)
                    .min(games.len().max(1));
                let start_mt = Instant::now();
                std::thread::scope(|scope| {
                    let chunk = games.len().div_ceil(threads);
                    for slice in games.chunks(chunk.max(1)) {
                        let db_ref = &db;
                        scope.spawn(move || {
                            for g in slice {
                                let mut s = build_game(db_ref, &g.create);
                                s.fast_events = true;
                                for aid in &g.actions {
                                    let _ = legal_action_ids(&s, db_ref, s.active_player);
                                    if apply_action_id(&mut s, db_ref, aid).is_err() {
                                        break;
                                    }
                                }
                            }
                        });
                    }
                });
                let mt_us = start_mt.elapsed().as_micros();
                json!({
                    "ok": mismatched == 0,
                    "games": games.len(),
                    "actions": total_actions,
                    "elapsedUs": elapsed_us,
                    "applyOnlyUs": apply_only_us,
                    "fastEventsUs": fast_events_us,
                    "mtUs": mt_us,
                    "mtThreads": threads,
                    "mismatched": mismatched,
                })
            }
        };
        let _ = writeln!(out, "{resp}");
        let _ = out.flush();
    }
}
