use open_optcg_compact::{CompactAssets, CompactFeatures};
use open_optcg_engine::bundle::MechanicsBundle;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::model::Phase;
use open_optcg_scorer::load_compact;
use std::env;
use std::fs;
use std::time::Instant;

fn arg_val(args: &[String], flag: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let bundle_path = arg_val(&args, "--bundle").unwrap_or_else(|| "dist/mechanics-bundle.json".into());
    let assets_path = arg_val(&args, "--assets").unwrap_or_else(|| "dist/compact-assets.json".into());
    let model_path = arg_val(&args, "--model").expect("missing --model <scorer-model.json>");
    let adapter_path = arg_val(&args, "--adapter");
    let games: usize = arg_val(&args, "--games")
        .and_then(|s| s.parse().ok())
        .unwrap_or(4);
    let seed_prefix = arg_val(&args, "--seed-prefix").unwrap_or_else(|| "scorer-bench".into());

    let bundle_raw = fs::read_to_string(&bundle_path).expect("read bundle");
    let bundle: MechanicsBundle = serde_json::from_str(&bundle_raw).expect("parse bundle");
    let db = CardDb::from_bundle(bundle);

    let assets_raw = fs::read_to_string(&assets_path).expect("read assets");
    let raw_assets = CompactAssets::from_json_str(&assets_raw).expect("parse assets");

    let model_raw = fs::read_to_string(&model_path).expect("read model");
    let adapter_raw = adapter_path
        .as_deref()
        .map(|p| fs::read_to_string(p).expect("read adapter"));
    let t_load = Instant::now();
    let model = load_compact(&model_raw, adapter_raw.as_deref()).expect("load model");
    let load_ms = t_load.elapsed().as_secs_f64() * 1000.0;

    let bound_assets = raw_assets.clone_with_card_rows(model.card_rows().clone());
    let deck_ids = &raw_assets.selectable_deck_ids;
    assert!(deck_ids.len() >= 2, "need at least 2 selectable decks");

    let mut total_decisions = 0usize;
    let mut scored_decisions = 0usize;
    let mut finished = 0usize;
    let t0 = Instant::now();
    for g in 0..games {
        let d1_id = &deck_ids[g % deck_ids.len()];
        let d2_id = &deck_ids[(g + 1) % deck_ids.len()];
        let d1 = &raw_assets.decks[d1_id];
        let d2 = &raw_assets.decks[d2_id];
        let game_id = format!("{seed_prefix}-{g}");
        let p1_deck = d1.as_resolved();
        let p2_deck = d2.as_resolved();
        let mut state = create_game_with_db(
            &db,
            &CreateGameInput {
                game_id: &game_id,
                p1: &p1_deck,
                p2: &p2_deck,
                seed: &game_id,
                seed_mode: SeedMode::Seat,
                starting_player: StartingPlayer::Fixed(
                    open_optcg_engine::mechanic_dsl::PlayerId::P1,
                ),
                time_limit: None,
                recorded_shuffles: None,
            },
        );
        state.fast_events = true;
        for _ in 0..2000 {
            if state.phase == Phase::Finished {
                finished += 1;
                break;
            }
            let seat = state.active_player;
            let own_deck = if seat == open_optcg_engine::mechanic_dsl::PlayerId::P1 {
                Some(&d1.counts)
            } else {
                Some(&d2.counts)
            };
            let choice = model
                .choose_from_state(&mut state, seat, &db, &bound_assets, own_deck, CompactFeatures::default())
                .expect("choose_from_state");
            total_decisions += 1;
            if choice.probs.is_some() {
                scored_decisions += 1;
            }
            apply_action_id(&mut state, &db, &choice.action_id).expect("apply_action_id");
        }
    }
    let elapsed = t0.elapsed().as_secs_f64();
    println!(
        "load={load_ms:.1}ms games={finished}/{games} decisions={total_decisions} scored={scored_decisions} elapsed={elapsed:.3}s total={:.1} dec/s scored={:.1} dec/s",
        total_decisions as f64 / elapsed,
        scored_decisions as f64 / elapsed,
    );
}
