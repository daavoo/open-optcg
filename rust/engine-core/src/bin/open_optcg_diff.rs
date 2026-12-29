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

fn main() {
    let bundle_path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "dist/mechanics-bundle.json".to_string());
    let raw = std::fs::read_to_string(&bundle_path)
        .unwrap_or_else(|e| panic!("failed to read bundle {bundle_path}: {e}"));
    let db = CardDb::from_bundle_json(&raw).expect("failed to parse mechanics bundle");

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
