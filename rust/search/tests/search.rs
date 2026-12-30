use open_optcg_compact::{
    build_observation_view, filter_pruned_actions, observe_protocol, rich_legal_actions,
    CompactAssets, CompactFeatures,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::invariants::assert_game_state_invariants;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{ActiveAttack, CardInstance, GameState, Phase};
use open_optcg_engine::rng::RngState;
use open_optcg_scorer::{CompactConfig, CompactModel, Tensor};
use open_optcg_search::{determinize_for_viewer, search_choose_from_state, SearchConfig};
use std::fs;
use std::path::PathBuf;

fn load_db_and_assets() -> Option<(CardDb, CompactAssets)> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let bundle = root.join("dist/mechanics-bundle.json");
    let assets = root.join("dist/compact-assets.json");
    if !bundle.exists() || !assets.exists() {
        return None;
    }
    let db = CardDb::from_bundle_json(&fs::read_to_string(bundle).unwrap()).unwrap();
    let ca = CompactAssets::from_json_str(&fs::read_to_string(assets).unwrap()).unwrap();
    Some((db, ca))
}

fn zero_tiny_model(assets: &CompactAssets) -> (CompactModel, CompactAssets) {
    let mut cards: Vec<(String, i32)> = assets
        .card_rows
        .iter()
        .map(|(k, v)| (k.clone(), *v))
        .collect();
    cards.sort_by_key(|(_, idx)| *idx);
    let card_list: Vec<String> = cards.into_iter().map(|(k, _)| k).collect();
    let vocab = card_list.len() + 1;
    let d = 8usize;
    let g_w = 43usize;
    let c_w = 38usize;
    let o_w = 130usize;
    let cfg = CompactConfig {
        d,
        heads: 2,
        layers: 1,
        cards: card_list.len(),
        leader_adaln: Some(false),
        opp_leader_adaln: Some(false),
        play_payoff: Some(true),
    };
    let z = |shape: &[usize]| Tensor {
        shape: shape.to_vec(),
        data: vec![0.0; shape.iter().product()],
    };
    let o = |n: usize| Tensor {
        shape: vec![n],
        data: vec![1.0; n],
    };
    let mut t: FxHashMap<String, Tensor> = FxHashMap::default();
    t.insert("card.weight".into(), z(&[vocab, d]));
    t.insert("zone.weight".into(), z(&[28, d]));
    t.insert("type.weight".into(), z(&[11, d]));
    t.insert("kind.weight".into(), z(&[13, d]));
    for (name, inp) in [
        ("glob", g_w),
        ("card_num", c_w),
        ("option_num", o_w),
        ("policy", d),
        ("value", d),
    ] {
        t.insert(format!("{name}.layers.0.w"), z(&[inp, d]));
        t.insert(format!("{name}.layers.0.b"), z(&[d]));
        t.insert(format!("{name}.layers.2.w"), z(&[d, d]));
        t.insert(format!("{name}.layers.2.b"), z(&[d]));
    }
    for name in [
        "ptr1",
        "ptr2",
        "option_card",
        "searched_card",
        "v10_ptr1",
        "v10_ptr2",
        "v10_searched",
        "pool",
    ] {
        t.insert(format!("{name}.w"), z(&[d, d]));
        t.insert(format!("{name}.b"), z(&[d]));
    }
    t.insert("blocks.0.adaln.w".into(), z(&[d, 4 * d]));
    t.insert("blocks.0.adaln.b".into(), z(&[4 * d]));
    t.insert("blocks.0.norm1.weight".into(), o(d));
    t.insert("blocks.0.norm1.bias".into(), z(&[d]));
    t.insert("blocks.0.norm2.weight".into(), o(d));
    t.insert("blocks.0.norm2.bias".into(), z(&[d]));
    t.insert("blocks.0.qkv.w".into(), z(&[d, 3 * d]));
    t.insert("blocks.0.qkv.b".into(), z(&[3 * d]));
    t.insert("blocks.0.out.w".into(), z(&[d, d]));
    t.insert("blocks.0.out.b".into(), z(&[d]));
    t.insert("blocks.0.ff.layers.0.w".into(), z(&[d, 2 * d]));
    t.insert("blocks.0.ff.layers.0.b".into(), z(&[2 * d]));
    t.insert("blocks.0.ff.layers.2.w".into(), z(&[2 * d, d]));
    t.insert("blocks.0.ff.layers.2.b".into(), z(&[d]));
    t.insert("norm.weight".into(), o(d));
    t.insert("norm.bias".into(), z(&[d]));
    t.insert("policy_out.w".into(), z(&[d, 1]));
    t.insert("policy_out.b".into(), z(&[1]));
    t.insert("value_out.w".into(), z(&[d, 1]));
    t.insert("value_out.b".into(), z(&[1]));

    let model = CompactModel::new(cfg, t, card_list, None).unwrap();
    let bound = assets.clone_with_card_rows(model.card_rows().clone());
    (model, bound)
}

fn sample_game(db: &CardDb, assets: &CompactAssets) -> (GameState, FxHashMap<String, i32>) {
    let mut keys: Vec<&String> = assets.decks.keys().collect();
    keys.sort();
    let d1 = &assets.decks[keys[0]];
    let d2 = &assets.decks[keys[1]];
    let mut state = create_game_with_db(
        db,
        &CreateGameInput {
            game_id: "test-search",
            p1: &d1.as_resolved(),
            p2: &d2.as_resolved(),
            seed: "search-seed-alpha",
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(PlayerId::P1),
            time_limit: Some(20),
            recorded_shuffles: None,
        },
    );
    // Advance past mulligans to Turn 1 Main Phase.
    while state.phase == Phase::Mulligan {
        let seat = state.active_player;
        let legal = rich_legal_actions(&mut state, seat, db);
        let keep = legal
            .iter()
            .find(|a| a.action_id().contains("keep"))
            .unwrap();
        apply_action_id(&mut state, db, keep.action_id()).unwrap();
    }
    (state, d1.counts.clone())
}

#[test]
fn zero_hidden_information_leakage_across_opponent_hand_and_life() {
    let Some((db, assets)) = load_db_and_assets() else {
        return;
    };
    let (model, bound) = zero_tiny_model(&assets);
    let (mut state_a, p1_counts) = sample_game(&db, &assets);
    let mut state_b = state_a.clone();

    // Mutate every hidden field in `state_b` that `observe(state, P1)` withholds:
    // 1. Completely different opponent hand, deck, and face-down life cards + instance IDs
    let alt_card = bound
        .card_rows
        .keys()
        .find(|cn| {
            db.cards
                .get(*cn)
                .is_some_and(|d| d.category != open_optcg_engine::static_dsl::CardCategory::Leader)
        })
        .unwrap()
        .clone();
    for (i, c) in state_b.players.p2.hand.iter_mut().enumerate() {
        c.card_number = alt_card.clone();
        c.instance_id = format!("secret-opp-hand-{i}");
    }
    for (i, c) in state_b.players.p2.deck.iter_mut().enumerate() {
        c.card_number = alt_card.clone();
        c.instance_id = format!("secret-opp-deck-{i}");
    }
    for (i, c) in state_b.players.p2.life.iter_mut().enumerate() {
        c.card_number = alt_card.clone();
        c.face_up = None;
        c.instance_id = format!("secret-opp-life-{i}");
    }
    state_b.players.p2.known_own_deck_top = Some(CardInstance {
        instance_id: "secret-opp-deck-0".into(),
        card_number: alt_card,
        face_up: None,
    });
    // 2. Permute P1's own unseen deck + face-down life order & instance IDs
    state_b.players.p1.deck.reverse();
    state_b.players.p1.life.reverse();
    // 3. Different hidden engine RNG & seed
    state_b.seed = "completely-different-secret-seed".into();
    state_b.rng_state = RngState { value: 987654321 };

    // Confirm `observe(state, P1)` sees identical public/viewer observations (except stateHash).
    let mut obs_a = observe_protocol(&mut state_a, PlayerId::P1, &db, None);
    let mut obs_b = observe_protocol(&mut state_b, PlayerId::P1, &db, None);
    obs_a.as_object_mut().unwrap().remove("stateHash");
    obs_b.as_object_mut().unwrap().remove("stateHash");
    assert_eq!(obs_a, obs_b);

    // Determinized worlds MUST be bit-for-bit identical and pass all engine invariants!
    let legal_a = rich_legal_actions(&mut state_a, PlayerId::P1, &db);
    let view_a = build_observation_view(&state_a, PlayerId::P1, &db);
    let offered_a = filter_pruned_actions(&legal_a, &state_a, &view_a, &db, &bound);

    let legal_b = rich_legal_actions(&mut state_b, PlayerId::P1, &db);
    let view_b = build_observation_view(&state_b, PlayerId::P1, &db);
    let offered_b = filter_pruned_actions(&legal_b, &state_b, &view_b, &db, &bound);

    for w in 0..3 {
        let det_a = determinize_for_viewer(
            &state_a,
            PlayerId::P1,
            &offered_a,
            Some(&p1_counts),
            &db,
            &bound,
            w,
        );
        let det_b = determinize_for_viewer(
            &state_b,
            PlayerId::P1,
            &offered_b,
            Some(&p1_counts),
            &db,
            &bound,
            w,
        );
        assert_eq!(det_a, det_b, "determinized world {w} leaked hidden state");
        assert_game_state_invariants(&det_a, true, true, &db)
            .expect("determinized state must satisfy invariants");
    }

    let cfg = SearchConfig {
        determinizations: 2,
        top_k: 3,
        max_depth: 3,
        prior_weight: 0.35,
        check_tactics: true,
    };
    let choice_a = search_choose_from_state(
        &mut state_a,
        PlayerId::P1,
        &model,
        &db,
        &bound,
        Some(&p1_counts),
        CompactFeatures::default(),
        cfg,
    )
    .unwrap();
    let choice_b = search_choose_from_state(
        &mut state_b,
        PlayerId::P1,
        &model,
        &db,
        &bound,
        Some(&p1_counts),
        CompactFeatures::default(),
        cfg,
    )
    .unwrap();
    assert_eq!(choice_a, choice_b, "search choice leaked hidden state");
}

#[test]
fn forced_survival_refuses_lethal_counter_pass() {
    let Some((db, assets)) = load_db_and_assets() else {
        return;
    };
    let (model, bound) = zero_tiny_model(&assets);
    let (mut state, p1_counts) = sample_game(&db, &assets);

    // Put P1 in a 0-Life Counter step facing a lethal +1000 attack on P1 Leader,
    // while giving P1 two +1000 Counter characters in hand (so dominance pruning
    // leaves multiple actions if needed, or even if dominance already prunes pass,
    // verify Stage A/dominance never picks lethal pass!).
    let counter_cn = db
        .cards
        .iter()
        .find(|(_, d)| {
            d.category == open_optcg_engine::static_dsl::CardCategory::Character
                && d.counter.unwrap_or(0) >= 2000
        })
        .map(|(cn, _)| cn.clone())
        .unwrap();

    state.players.p1.life.clear();
    state.players.p1.hand = vec![CardInstance {
        instance_id: "p1-counter-1".into(),
        card_number: counter_cn,
        face_up: None,
    }];
    state.phase = Phase::Counter;
    state.active_player = PlayerId::P1;
    state.turn_player_id = PlayerId::P2;
    state.active_attack = Some(ActiveAttack {
        attacker_player_id: PlayerId::P2,
        defender_player_id: PlayerId::P1,
        attacker_instance_id: "p2-leader".into(),
        target_instance_id: "p1-leader".into(),
        battle_attack_bonus: 1000,
        counter_power: 0,
        blockers_disabled: None,
        defender_leader_don_at_declaration: Some(0),
        ko_replacement_offered: None,
        damage_replacement_offered: None,
        on_opponent_attack_offered: None,
        on_opponent_attack_pending: None,
        leader_watcher_offered: None,
        leader_watcher_pending: None,
    });

    let choice = search_choose_from_state(
        &mut state,
        PlayerId::P1,
        &model,
        &db,
        &bound,
        Some(&p1_counts),
        CompactFeatures::default(),
        SearchConfig::default(),
    )
    .unwrap();
    assert_ne!(choice.action_id, "pass", "must not choose lethal pass");
    assert!(
        choice.action_id.ends_with(":counter:p1-counter-1"),
        "expected counter action, got {}",
        choice.action_id
    );
}

#[test]
fn guaranteed_main_lethal_finds_don_attach_into_leader_swing() {
    let Some((db, assets)) = load_db_and_assets() else {
        return;
    };
    let (model, bound) = zero_tiny_model(&assets);
    let (mut state, p1_counts) = sample_game(&db, &assets);

    // Advance to Turn 3 so P1 can attack, put P2 at 0 Life, 0 Hand, 0 Blockers,
    // and give P2 Leader +1000 power modifier for the turn (6000 power) while
    // P1 Leader is 5000 power with 1 active DON!! (so bare attack loses, while
    // attaching 1 DON!! to P1 Leader then swinging 6000 -> 6000 wins immediately!).
    state.turn = 3;
    state.phase = Phase::Main;
    state.active_player = PlayerId::P1;
    state.turn_player_id = PlayerId::P1;
    state.players.p2.life.clear();
    state.players.p2.hand.clear();
    state.players.p2.board.clear();
    state.players.p1.hand.clear();
    state.players.p1.board.clear();
    state.players.p1.active_don = vec!["p1-don-1".into()];
    state.players.p1.rested_don.clear();
    state.players.p1.leader_attached_don.clear();
    state.players.p1.leader_rested = false;
    state.players.p2.leader_power_modifiers = vec![open_optcg_engine::model::PowerModifier {
        amount: 1000,
        expires_at_turn: 3,
        source_card_number: None,
        source_instance_id: None,
        battle_scoped: None,
    }];

    // With zero weights, 0-ply policy logits are completely uniform across `attach-don`,
    // `attack` (doomed/pruned), and `pass`, so only Stage A guaranteed-lethal DFS
    // identifies `attach-don:p1-leader` as a forced 100% win!
    let choice = search_choose_from_state(
        &mut state,
        PlayerId::P1,
        &model,
        &db,
        &bound,
        Some(&p1_counts),
        CompactFeatures::default(),
        SearchConfig {
            determinizations: 0,
            top_k: 1,
            max_depth: 0,
            prior_weight: 0.35,
            check_tactics: true,
        },
    )
    .unwrap();
    assert!(
        choice.action_id.ends_with(":attach:p1-leader"),
        "expected attach to p1-leader, got {}",
        choice.action_id
    );
    assert_eq!(
        choice.tactical_override.as_deref(),
        Some("guaranteed-lethal")
    );
}
