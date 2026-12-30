use open_optcg_compact::{CompactAssets, CompactFeatures};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::Phase;
use open_optcg_scorer::load_compact;
use open_optcg_search::{search_choose_from_state, SearchConfig};
use std::env;
use std::fs;
use std::time::Instant;

fn arg_val(args: &[String], flag: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let bundle_path =
        arg_val(&args, "--bundle").unwrap_or_else(|| "dist/mechanics-bundle.json".to_string());
    let assets_path =
        arg_val(&args, "--assets").unwrap_or_else(|| "dist/compact-assets.json".to_string());
    let model_path = arg_val(&args, "--model")
        .unwrap_or_else(|| "packages/open-optcg-model/weights/scorer-model.json".to_string());
    let games: usize = arg_val(&args, "--games")
        .and_then(|s| s.parse().ok())
        .unwrap_or(12);
    let dets: usize = arg_val(&args, "--determinizations")
        .and_then(|s| s.parse().ok())
        .unwrap_or(2);
    let top_k: usize = arg_val(&args, "--top-k")
        .and_then(|s| s.parse().ok())
        .unwrap_or(3);
    let max_depth: usize = arg_val(&args, "--max-depth")
        .and_then(|s| s.parse().ok())
        .unwrap_or(3);

    let db = CardDb::from_bundle_json(&fs::read_to_string(&bundle_path).unwrap()).unwrap();
    let raw_assets =
        CompactAssets::from_json_str(&fs::read_to_string(&assets_path).unwrap()).unwrap();
    let model = load_compact(&fs::read_to_string(&model_path).unwrap(), None).unwrap();
    let bound = raw_assets.clone_with_card_rows(model.card_rows().clone());

    let cfg = SearchConfig {
        determinizations: dets,
        top_k,
        max_depth,
        prior_weight: 0.35,
        check_tactics: true,
    };

    let deck_ids: Vec<&String> = raw_assets.selectable_deck_ids.iter().collect();
    let mut search_wins = 0usize;
    let mut greedy_wins = 0usize;
    let mut ties = 0usize;
    let mut search_decisions = 0usize;
    let mut search_secs = 0.0f64;
    let mut overrides = 0usize;

    let t_total = Instant::now();
    for g in 0..games {
        let d_a = &raw_assets.decks[deck_ids[(g * 7) % deck_ids.len()]];
        let d_b = &raw_assets.decks[deck_ids[(g * 7 + 3) % deck_ids.len()]];
        // Paired seats on the same seed so deck/first-player advantage cancels out.
        for search_seat in [PlayerId::P1, PlayerId::P2] {
            let seed = format!("search-bench-{g}");
            let game_id = format!("sb-{g}-{}", search_seat.as_str());
            let mut state = create_game_with_db(
                &db,
                &CreateGameInput {
                    game_id: &game_id,
                    p1: &d_a.as_resolved(),
                    p2: &d_b.as_resolved(),
                    seed: &seed,
                    seed_mode: SeedMode::Seat,
                    starting_player: StartingPlayer::Fixed(PlayerId::P1),
                    time_limit: Some(20),
                    recorded_shuffles: None,
                },
            );
            state.fast_events = true;
            let mut steps = 0usize;
            while state.phase != Phase::Finished && steps < 1200 {
                let seat = state.active_player;
                let own_counts = if seat == PlayerId::P1 {
                    Some(&d_a.counts)
                } else {
                    Some(&d_b.counts)
                };
                let aid = if seat == search_seat {
                    let t0 = Instant::now();
                    let choice = search_choose_from_state(
                        &mut state,
                        seat,
                        &model,
                        &db,
                        &bound,
                        own_counts,
                        CompactFeatures::default(),
                        cfg,
                    )
                    .unwrap();
                    if choice.probs.is_some() {
                        search_decisions += 1;
                        search_secs += t0.elapsed().as_secs_f64();
                    }
                    if choice.tactical_override.is_some() {
                        overrides += 1;
                    }
                    choice.action_id
                } else {
                    model
                        .choose_from_state(
                            &mut state,
                            seat,
                            &db,
                            &bound,
                            own_counts,
                            CompactFeatures::default(),
                        )
                        .unwrap()
                        .action_id
                };
                apply_action_id(&mut state, &db, &aid).unwrap();
                steps += 1;
            }
            match state.winner {
                Some(w) if w == search_seat => search_wins += 1,
                Some(_) => greedy_wins += 1,
                None => ties += 1,
            }
        }
    }

    let total_played = search_wins + greedy_wins + ties;
    let ms_per_dec = if search_decisions > 0 {
        (search_secs * 1000.0) / (search_decisions as f64)
    } else {
        0.0
    };
    println!(
        "open-optcg-search H2H ({total_played} paired games, D={dets}, K={top_k}, depth={max_depth}) in {:.2}s:",
        t_total.elapsed().as_secs_f64()
    );
    println!(
        "  search={search_wins}  0-ply={greedy_wins}  ties={ties}  win_rate={:.1}%  tactical_overrides={overrides}",
        100.0 * (search_wins as f64 + 0.5 * ties as f64) / (total_played.max(1) as f64)
    );
    println!(
        "  search latency: {ms_per_dec:.2} ms/decision ({search_decisions} non-trivial decisions)"
    );
}
