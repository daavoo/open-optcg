use open_optcg_compact::{
    compact_decision_from_observation, observe_protocol, pruned_actions_from_observation,
    CompactAssets, CompactFeatures,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_checked;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::GameState;
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeckInput {
    leader: String,
    cards: Vec<String>,
    seed_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    Create {
        #[serde(rename = "gameId")]
        game_id: String,
        seed: String,
        p1: DeckInput,
        p2: DeckInput,
        #[serde(rename = "timeLimit")]
        time_limit: Option<u32>,
    },
    Act {
        revision: u32,
        #[serde(rename = "actionType")]
        action_type: String,
        #[serde(rename = "actionId")]
        action_id: String,
    },
    Observe {
        viewer: String,
    },
    ObserveState {
        state: Value,
        viewer: String,
    },
    CompactFromObs {
        obs: Value,
        offered: Vec<Value>,
        rows: FxHashMap<String, i32>,
        #[serde(rename = "ownDeck")]
        own_deck: Option<FxHashMap<String, i32>>,
    },
    PruneFromObs {
        obs: Value,
    },
}

fn parse_pid(s: &str) -> PlayerId {
    if s == "p2" {
        PlayerId::P2
    } else {
        PlayerId::P1
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bundle_path = args
        .get(1)
        .map(String::as_str)
        .unwrap_or("../dist/mechanics-bundle.json");
    let assets_path = args
        .get(2)
        .map(String::as_str)
        .unwrap_or("../dist/compact-assets.json");
    let bundle_raw = std::fs::read_to_string(bundle_path).expect("read mechanics-bundle.json");
    let assets_raw = std::fs::read_to_string(assets_path).expect("read compact-assets.json");
    let db = CardDb::from_bundle_json(&bundle_raw).expect("parse bundle");
    let assets = CompactAssets::from_json_str(&assets_raw).expect("parse compact assets");

    let mut current: Option<GameState> = None;
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line in stdin.lock().lines() {
        let line = line.expect("read line");
        if line.trim().is_empty() {
            continue;
        }
        let cmd: Command = match serde_json::from_str(&line) {
            Ok(c) => c,
            Err(e) => {
                writeln!(out, "{}", json!({ "ok": false, "error": e.to_string() })).unwrap();
                out.flush().unwrap();
                continue;
            }
        };
        let resp = match cmd {
            Command::Create {
                game_id,
                seed,
                p1,
                p2,
                time_limit,
            } => {
                let state = create_game_with_db(
                    &db,
                    &CreateGameInput {
                        game_id: &game_id,
                        p1: &ResolvedDeck {
                            leader: p1.leader,
                            cards: p1.cards,
                            seed_key: p1.seed_key,
                        },
                        p2: &ResolvedDeck {
                            leader: p2.leader,
                            cards: p2.cards,
                            seed_key: p2.seed_key,
                        },
                        seed: &seed,
                        seed_mode: SeedMode::Seat,
                        starting_player: StartingPlayer::Fixed(PlayerId::P1),
                        time_limit,
                        recorded_shuffles: None,
                    },
                );
                current = Some(state);
                json!({ "ok": true })
            }
            Command::Act {
                revision,
                action_type,
                action_id,
            } => match current.as_ref() {
                None => json!({ "ok": false, "error": "NO_GAME" }),
                Some(state) => match apply_action_checked(state, revision, &action_type, &action_id, &db) {
                    Ok((next, _events)) => {
                        current = Some(next);
                        json!({ "ok": true })
                    }
                    Err(e) => json!({ "ok": false, "error": e }),
                },
            },
            Command::Observe { viewer } => match current.as_mut() {
                None => json!({ "ok": false, "error": "NO_GAME" }),
                Some(state) => {
                    let obs = observe_protocol(state, parse_pid(&viewer), &db, None);
                    json!({ "ok": true, "obs": obs })
                }
            },
            Command::ObserveState { state, viewer } => {
                match serde_json::from_value::<GameState>(state) {
                    Err(e) => json!({ "ok": false, "error": format!("DESER: {e}") }),
                    Ok(mut gs) => {
                        let obs = observe_protocol(&mut gs, parse_pid(&viewer), &db, None);
                        json!({ "ok": true, "obs": obs })
                    }
                }
            }
            Command::CompactFromObs {
                obs,
                offered,
                rows,
                own_deck,
            } => {
                let enc = compact_decision_from_observation(
                    &obs,
                    &offered,
                    Some(&rows),
                    own_deck.as_ref(),
                    CompactFeatures::default(),
                    &db,
                    &assets,
                );
                json!({
                    "ok": true,
                    "global": enc.global,
                    "cards": enc.cards,
                    "options": enc.options,
                    "cardWidth": enc.card_width,
                    "optionWidth": enc.option_width,
                })
            }
            Command::PruneFromObs { obs } => {
                let pruned = pruned_actions_from_observation(&obs, &db, &assets);
                json!({ "ok": true, "pruned": pruned })
            }
        };
        writeln!(out, "{resp}").unwrap();
        out.flush().unwrap();
    }
}
