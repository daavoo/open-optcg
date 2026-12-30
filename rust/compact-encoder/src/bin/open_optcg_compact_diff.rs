use open_optcg_compact::{
    build_observation_view, encode_compact_decision, filter_pruned_actions, privileged_features,
    rich_legal_actions, CompactAssets, CompactFeatures,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{GameState, Phase};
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
#[serde(rename_all = "camelCase")]
struct CreatePayload {
    game_id: String,
    seed: String,
    p1: DeckInput,
    p2: DeckInput,
    fast_events: Option<bool>,
}

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    Create {
        #[serde(flatten)]
        payload: Box<CreatePayload>,
    },
    Inspect,
    Act {
        #[serde(rename = "actionId")]
        action_id: String,
    },
}

fn count_cards(cards: &[String]) -> FxHashMap<String, i32> {
    let mut m = FxHashMap::default();
    for c in cards {
        *m.entry(c.clone()).or_insert(0) += 1;
    }
    m
}

fn inspect(
    state: &mut GameState,
    db: &CardDb,
    assets: &CompactAssets,
    own_decks: &[FxHashMap<String, i32>; 2],
    features: CompactFeatures,
) -> Value {
    if state.phase == Phase::Finished {
        return json!({ "ok": true, "finished": true });
    }
    let seat = state.active_player;
    let rich = rich_legal_actions(state, seat, db);
    let obs = build_observation_view(state, seat, db);
    let offered = filter_pruned_actions(&rich, state, &obs, db, assets);
    let offered_ids: Vec<&str> = offered.iter().map(|a| a.action_id()).collect();
    if offered.len() <= 1 {
        return json!({
            "ok": true,
            "finished": false,
            "seat": seat.as_str(),
            "offeredIds": offered_ids,
        });
    }
    let deck_idx = if seat == PlayerId::P1 { 0 } else { 1 };
    let enc = encode_compact_decision(
        state,
        &obs,
        &offered,
        Some(&own_decks[deck_idx]),
        db,
        assets,
        features,
    );
    let priv_f = privileged_features(state, seat, db);
    json!({
        "ok": true,
        "finished": false,
        "seat": seat.as_str(),
        "offeredIds": offered_ids,
        "cardsCount": enc.cards_count,
        "cardWidth": enc.card_width,
        "optionsCount": enc.options_count,
        "optionWidth": enc.option_width,
        "global": enc.global,
        "cards": enc.cards,
        "options": enc.options,
        "privileged": priv_f,
    })
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bundle_path = args
        .get(1)
        .map(String::as_str)
        .unwrap_or("dist/mechanics-bundle.json");
    let assets_path = args
        .get(2)
        .map(String::as_str)
        .unwrap_or("dist/compact-assets.json");
    let db = CardDb::from_bundle_json(&std::fs::read_to_string(bundle_path).expect("bundle"))
        .expect("parse bundle");
    let assets =
        CompactAssets::from_json_str(&std::fs::read_to_string(assets_path).expect("assets"))
            .expect("parse assets");
    let features = CompactFeatures::default();

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut current: Option<(GameState, [FxHashMap<String, i32>; 2])> = None;

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        let cmd: Command = match serde_json::from_str(&line) {
            Ok(c) => c,
            Err(e) => {
                let _ = writeln!(out, "{}", json!({"ok": false, "error": format!("{e}")}));
                let _ = out.flush();
                continue;
            }
        };
        let resp = match cmd {
            Command::Create { payload } => {
                let p1 = ResolvedDeck {
                    leader: payload.p1.leader,
                    cards: payload.p1.cards,
                    seed_key: payload.p1.seed_key,
                };
                let p2 = ResolvedDeck {
                    leader: payload.p2.leader,
                    cards: payload.p2.cards,
                    seed_key: payload.p2.seed_key,
                };
                let own = [count_cards(&p1.cards), count_cards(&p2.cards)];
                let mut s = create_game_with_db(
                    &db,
                    &CreateGameInput {
                        game_id: &payload.game_id,
                        p1: &p1,
                        p2: &p2,
                        seed: &payload.seed,
                        seed_mode: SeedMode::Seat,
                        starting_player: StartingPlayer::Fixed(PlayerId::P1),
                        time_limit: None,
                        recorded_shuffles: None,
                    },
                );
                if payload.fast_events.unwrap_or(false) {
                    s.fast_events = true;
                }
                current = Some((s, own));
                json!({ "ok": true })
            }
            Command::Inspect => match current.as_mut() {
                None => json!({ "ok": false, "error": "no game" }),
                Some((s, own)) => inspect(s, &db, &assets, own, features),
            },
            Command::Act { action_id } => match current.as_mut() {
                None => json!({ "ok": false, "error": "no game" }),
                Some((s, _)) => match apply_action_id(s, &db, &action_id) {
                    Ok(_) => json!({ "ok": true }),
                    Err(e) => json!({ "ok": false, "error": format!("{e:?}") }),
                },
            },
        };
        let _ = writeln!(out, "{resp}");
        let _ = out.flush();
    }
}
