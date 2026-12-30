use open_optcg_engine::bundle::MechanicsBundle;
use open_optcg_engine::canonical::{canonical_json, hash_state};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::{apply_action_id, legal_action_ids};
use open_optcg_engine::mechanic_dsl::{Keyword, PlayerId};
use open_optcg_engine::model::{BasePowerSetter, BoardCard, CardInstance, TurnPlayerCounter};
use open_optcg_engine::rng::{next_int, seed_rng, shuffle};
use open_optcg_engine::static_eval::{
    cost_of, current_power, hand_counter_power, has_keyword, play_cost_from_hand,
};
use serde_json::json;
use std::path::PathBuf;

fn st31_deck() -> ResolvedDeck {
    ResolvedDeck {
        leader: "ST21-001".to_string(),
        cards: vec![
            "ST31-005", "ST31-005", "ST31-004", "ST31-004", "ST31-001", "ST31-001", "ST31-002",
            "ST31-002", "ST31-002", "ST31-002", "ST31-003", "ST31-003", "ST31-003", "ST31-003",
            "OP01-016", "OP01-016", "OP01-016", "OP01-016", "OP11-003", "OP11-003", "OP11-003",
            "OP11-003", "OP11-009", "OP11-009", "OP11-009", "OP11-009", "OP11-012", "OP11-012",
            "OP11-012", "OP11-012", "OP14-015", "OP14-015", "OP14-015", "OP14-015", "ST23-004",
            "ST23-004", "ST23-004", "ST23-004", "P-101", "P-101", "P-101", "P-101", "OP04-016",
            "OP04-016", "OP04-016", "OP04-016", "OP13-021", "OP13-021", "OP13-021", "OP13-021",
        ]
        .into_iter()
        .map(str::to_string)
        .collect(),
        seed_key: Some("(Red) Monkey.D.Luffy - Starter Deck 31".to_string()),
    }
}

fn st32_deck() -> ResolvedDeck {
    ResolvedDeck {
        leader: "OP12-020".to_string(),
        cards: vec![
            "OP12-028", "OP12-028", "OP12-028", "OP12-028", "ST32-001", "ST32-001", "ST32-001",
            "ST32-001", "ST32-002", "ST32-002", "OP12-023", "OP12-023", "OP12-023", "OP12-023",
            "ST32-003", "ST32-003", "ST32-004", "ST32-004", "ST32-004", "ST32-004", "ST32-005",
            "ST32-005", "OP10-036", "OP10-036", "OP10-036", "OP10-036", "OP12-026", "OP12-026",
            "OP12-026", "OP12-026", "OP15-036", "OP15-036", "OP15-036", "OP15-036", "OP12-031",
            "OP12-031", "OP12-031", "OP12-031", "ST24-005", "ST24-005", "ST24-005", "ST24-005",
            "OP12-027", "OP12-027", "OP12-027", "OP12-027", "OP12-039", "OP12-039", "OP12-039",
            "OP12-039",
        ]
        .into_iter()
        .map(str::to_string)
        .collect(),
        seed_key: Some("(Green) Roronoa Zoro - Starter Deck 32".to_string()),
    }
}

fn state_hash(state: &open_optcg_engine::model::GameState) -> String {
    let mut value = serde_json::to_value(state).unwrap();
    if let Some(map) = value.as_object_mut() {
        map.remove("events");
    }
    hash_state(&value)
}

fn load_bundle() -> MechanicsBundle {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/mechanics-bundle.json");
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()));
    MechanicsBundle::from_json_str(&raw).expect("bundle must deserialize with zero unknown fields")
}

#[test]
fn rng_matches_typescript_vectors() {
    let r0 = seed_rng("browser-parity-v1:p1");
    assert_eq!(r0.value, 1_536_342_792);

    let (r1, v1) = next_int(r0, 50);
    assert_eq!(r1.value, 2_458_129_233);
    assert_eq!(v1, 33);

    let (items, final_state) = shuffle(&["a", "b", "c", "d", "e", "f"], seed_rng("shuffle-vec"));
    assert_eq!(items, vec!["b", "d", "c", "a", "f", "e"]);
    assert_eq!(final_state.value, 3_231_782);
}

#[test]
fn canonical_json_and_hash_match_typescript() {
    let value = json!({
        "b": 2,
        "10": "ten",
        "2": "two",
        "0": "zero",
        "a": [1, { "z": true, "a": null }],
        "c": "hi"
    });
    assert_eq!(
        canonical_json(&value),
        "{\"0\":\"zero\",\"2\":\"two\",\"10\":\"ten\",\"a\":[1,{\"a\":null,\"z\":true}],\"b\":2,\"c\":\"hi\"}"
    );
    assert_eq!(
        hash_state(&value),
        "0743261657331649ddfa2b9275d0d58b4387343b2217db37760c5c93099234e6"
    );
}

#[test]
fn loads_full_mechanics_bundle_without_unknown_fields() {
    let bundle = load_bundle();
    assert_eq!(bundle.schema_version, 1);
    assert_eq!(bundle.cards.len(), 2402);
    assert!(!bundle.static_abilities.is_empty());
    assert!(!bundle.removal_immunities.is_empty());
    assert!(!bundle.reaction_rules.is_empty());
    assert!(!bundle.don_returned_reactions.is_empty());

    // Round-trip through JSON to verify no information is lost or mis-tagged.
    let reencoded = serde_json::to_string(&bundle).expect("bundle re-serializes cleanly");
    let reloaded = MechanicsBundle::from_json_str(&reencoded).expect("bundle reloads cleanly");
    assert_eq!(reloaded.rules, bundle.rules);
    assert_eq!(reloaded.cards.len(), bundle.cards.len());
    assert_eq!(reloaded.mechanics.on_ko.len(), bundle.mechanics.on_ko.len());
}

#[test]
fn create_game_matches_typescript_state_hash_for_st31_vs_st32() {
    let bundle = load_bundle();
    let p1 = ResolvedDeck {
        leader: "ST21-001".to_string(),
        cards: vec![
            "ST31-005", "ST31-005", "ST31-004", "ST31-004", "ST31-001", "ST31-001", "ST31-002",
            "ST31-002", "ST31-002", "ST31-002", "ST31-003", "ST31-003", "ST31-003", "ST31-003",
            "OP01-016", "OP01-016", "OP01-016", "OP01-016", "OP11-003", "OP11-003", "OP11-003",
            "OP11-003", "OP11-009", "OP11-009", "OP11-009", "OP11-009", "OP11-012", "OP11-012",
            "OP11-012", "OP11-012", "OP14-015", "OP14-015", "OP14-015", "OP14-015", "ST23-004",
            "ST23-004", "ST23-004", "ST23-004", "P-101", "P-101", "P-101", "P-101", "OP04-016",
            "OP04-016", "OP04-016", "OP04-016", "OP13-021", "OP13-021", "OP13-021", "OP13-021",
        ]
        .into_iter()
        .map(str::to_string)
        .collect(),
        seed_key: Some("(Red) Monkey.D.Luffy - Starter Deck 31".to_string()),
    };
    let p2 = ResolvedDeck {
        leader: "OP12-020".to_string(),
        cards: vec![
            "OP12-028", "OP12-028", "OP12-028", "OP12-028", "ST32-001", "ST32-001", "ST32-001",
            "ST32-001", "ST32-002", "ST32-002", "OP12-023", "OP12-023", "OP12-023", "OP12-023",
            "ST32-003", "ST32-003", "ST32-004", "ST32-004", "ST32-004", "ST32-004", "ST32-005",
            "ST32-005", "OP10-036", "OP10-036", "OP10-036", "OP10-036", "OP12-026", "OP12-026",
            "OP12-026", "OP12-026", "OP15-036", "OP15-036", "OP15-036", "OP15-036", "OP12-031",
            "OP12-031", "OP12-031", "OP12-031", "ST24-005", "ST24-005", "ST24-005", "ST24-005",
            "OP12-027", "OP12-027", "OP12-027", "OP12-027", "OP12-039", "OP12-039", "OP12-039",
            "OP12-039",
        ]
        .into_iter()
        .map(str::to_string)
        .collect(),
        seed_key: Some("(Green) Roronoa Zoro - Starter Deck 32".to_string()),
    };

    let state = create_game(
        &bundle,
        &CreateGameInput {
            game_id: "parity-game-1",
            p1: &p1,
            p2: &p2,
            seed: "browser-parity-v1",
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(PlayerId::P1),
            time_limit: None,
            recorded_shuffles: None,
        },
    );

    assert_eq!(state.rng_state.value, 1_832_897_766);
    assert_eq!(state.players.p1.deck.len(), 45);
    assert_eq!(state.players.p2.deck.len(), 45);
    assert_eq!(
        state
            .players
            .p1
            .hand
            .iter()
            .map(|c| c.instance_id.as_str())
            .collect::<Vec<_>>(),
        vec!["p1-card-31", "p1-card-17", "p1-card-1", "p1-card-36", "p1-card-8"]
    );
    assert_eq!(
        state
            .players
            .p2
            .hand
            .iter()
            .map(|c| c.instance_id.as_str())
            .collect::<Vec<_>>(),
        vec!["p2-card-4", "p2-card-33", "p2-card-35", "p2-card-32", "p2-card-28"]
    );

    let value = serde_json::to_value(&state).expect("state converts to JSON");
    assert_eq!(
        hash_state(&value),
        "bb5b39598437500b433c35cee85aa75323ae1a3eddf5e549a2675ddb414081f5"
    );
}

#[test]
fn replay_browser_parity_v1_r0_through_r12_matches_typescript() {
    let bundle = load_bundle();
    let db = CardDb::from_bundle(bundle.clone());
    let p1 = st31_deck();
    let p2 = st32_deck();
    let mut state = create_game(
        &bundle,
        &CreateGameInput {
            game_id: "g-1",
            p1: &p1,
            p2: &p2,
            seed: "browser-parity-v1",
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(PlayerId::P1),
            time_limit: None,
            recorded_shuffles: None,
        },
    );

    let initial_hash = state_hash(&state);
    assert_eq!(
        initial_hash,
        "dac9881e4524deb768d093cf9872d40fb1e69019de69f1a441b49050c50082a3"
    );
    assert_eq!(
        legal_action_ids(&state, &db, state.active_player),
        vec!["r0:mulligan:keep", "r0:mulligan:mulligan"]
    );

    let steps: Vec<(&str, &str, Vec<&str>)> = vec![
        (
            "r0:mulligan:keep",
            "e35aafc1a0312966012fa9ead75832fb43354d5dc8226106cd4e115bfce98926",
            vec!["r1:mulligan:keep", "r1:mulligan:mulligan"],
        ),
        (
            "r1:mulligan:mulligan",
            "6c2c4a2d3a8686d19b3781996d9ebe1e8c1433ea3c1cdaf466763bf979ec7e48",
            vec![
                "r2:play:1:p1-card-17",
                "r2:play:2:p1-card-1",
                "r2:play:3:p1-card-36",
                "r2:attach:p1-leader",
                "r2:pass",
            ],
        ),
        (
            "r2:attach:p1-leader",
            "f2a6f32ea61f9beed590375c001f90790b3cf8ef30ed50da9cb394b88f459c6f",
            vec!["r3:pass"],
        ),
        (
            "r3:pass",
            "482462ec5c74bf7c00d7de7e40cdcca43192f0e1033bab266d6c06e320de9855",
            vec![
                "r4:play:0:p2-card-43",
                "r4:play:1:p2-card-6",
                "r4:play:5:p2-card-1",
                "r4:attach:p2-leader",
                "r4:pass",
            ],
        ),
        (
            "r4:pass",
            "6672f797fc4b506a383c3baca5b231ed300b2c93770a878158e8a05914a4351f",
            vec![
                "r5:play:1:p1-card-17",
                "r5:play:2:p1-card-1",
                "r5:play:3:p1-card-36",
                "r5:attach:p1-leader",
                "r5:attack:p1-leader:p2-leader",
                "r5:pass",
            ],
        ),
        (
            "r5:attack:p1-leader:p2-leader",
            "1183017c94dfa24f489cb971a1f7be7806fabeebd903494d304f3acf8726e477",
            vec!["r6:pass-block"],
        ),
        (
            "r6:pass-block",
            "0140e511e5d1ddf319d37ca9580ea045efaa6615c2b22cc5170799ab0dbcabd1",
            vec![
                "r7:counter:p2-card-43",
                "r7:counter:p2-card-6",
                "r7:counter:p2-card-30",
                "r7:counter:p2-card-1",
                "r7:pass-counter",
            ],
        ),
        (
            "r7:counter:p2-card-6",
            "ba1dae7d1f607c2120930cc4b9d946ca60e12b205018c15b67f4fe98c6b5ac57",
            vec!["r8:pass-counter"],
        ),
        (
            "r8:pass-counter",
            "2085d7aa90ad2f0077b74a5d8e3e6a601e8c5caa10337a8283703c4fd1d52e1f",
            vec![
                "r9:play:1:p1-card-17",
                "r9:play:2:p1-card-1",
                "r9:play:3:p1-card-36",
                "r9:attach:p1-leader",
                "r9:pass",
            ],
        ),
        (
            "r9:attach:p1-leader",
            "1239b41ee2a4652a560584c988a57224a8c56db9dba8557cee8cfe0bbb1d24c4",
            vec![
                "r10:play:1:p1-card-17",
                "r10:play:2:p1-card-1",
                "r10:play:3:p1-card-36",
                "r10:attach:p1-leader",
                "r10:pass",
            ],
        ),
        (
            "r10:pass",
            "f8f757874241dc4e865c6e27be8dfdb05aed63b8922a09dbe9d364c82ea08913",
            vec![
                "r11:play:0:p2-card-43",
                "r11:play:1:p2-card-30",
                "r11:activate:mechanic-event:p2-card-49",
                "r11:play:4:p2-card-1",
                "r11:attach:p2-leader",
                "r11:attack:p2-leader:p1-leader",
                "r11:pass",
            ],
        ),
        (
            "r11:attach:p2-leader",
            "20d6440d3363afd0115be335dceb91ddb9fd4150944ade5703ec8a52f0365166",
            vec![
                "r12:play:0:p2-card-43",
                "r12:activate:mechanic-event:p2-card-49",
                "r12:play:4:p2-card-1",
                "r12:attach:p2-leader",
                "r12:attack:p2-leader:p1-leader",
                "r12:pass",
            ],
        ),
    ];

    for (action_id, expected_hash, expected_legal) in steps {
        apply_action_id(&mut state, &db, action_id)
            .unwrap_or_else(|e| panic!("action {action_id} failed: {e:?}"));
        let got_hash = state_hash(&state);
        assert_eq!(got_hash, expected_hash, "stateHash mismatch after {action_id}");
        if !expected_legal.is_empty() {
            assert_eq!(
                legal_action_ids(&state, &db, state.active_player),
                expected_legal,
                "legalActionIds mismatch after {action_id}"
            );
        }
    }
}

#[test]
fn static_eval_matches_typescript_vectors() {
    let bundle = load_bundle();
    let db = CardDb::from_bundle(bundle.clone());
    let mut state = create_game(
        &bundle,
        &CreateGameInput {
            game_id: "static-vec",
            p1: &st31_deck(),
            p2: &st32_deck(),
            seed: "static-vec",
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(PlayerId::P1),
            time_limit: None,
            recorded_shuffles: None,
        },
    );
    state.turn = 5;
    state.turn_player_id = PlayerId::P1;
    state.active_player = PlayerId::P1;
    state.players.p1.leader_card_number = "ST21-001".to_string();
    state.players.p1.leader_attached_don = vec!["d1".into(), "d2".into(), "d3".into()];
    let mk = |id: &str, cn: &str, don: Vec<&str>, base: Option<i64>| BoardCard {
        instance_id: id.into(),
        card_number: cn.into(),
        face_up: None,
        rested: false,
        played_turn: Some(1),
        attached_don: Some(don.into_iter().map(str::to_string).collect()),
        power_modifiers: Some(Vec::new()),
        cost_modifiers: Some(Vec::new()),
        cannot_rest_until_turn: None,
        cannot_rest_source_card_number: None,
        cannot_refresh_until_turn: None,
        cannot_attack_until_turn: None,
        attack_tax_until_turn: None,
        attack_tax_hand_cards: None,
        attack_tax_source_card_number: None,
        cannot_attack_source_card_number: None,
        blocker_until_turn: None,
        unblockable_until_turn: None,
        rush_until_turn: None,
        banish_until_turn: None,
        attacks_active_until_turn: None,
        ko_immune_to_opponent_effects_until_turn: None,
        ko_immune_to_effects_until_turn: None,
        base_power_overrides: base.map(|v| {
            vec![BasePowerSetter {
                value: v,
                expires_at_turn: 5,
                battle_scoped: None,
            }]
        }),
        battle_ko_immune_until_turn: None,
        blocker_disabled_until_turn: None,
        double_attack_until_turn: None,
        rush_character_until_turn: None,
        granted_attributes: None,
        remembered_target: None,
    };
    state.players.p1.board = vec![
        mk("brook", "ST31-003", vec![], None),
        mk("luffy34", "OP16-034", vec!["d4"], None),
        mk("linlin-target", "ST31-002", vec![], Some(0)),
    ];
    state.players.p2.board = vec![mk("opp-koby", "ST33-001", vec![], None)];
    state.players.p1.hand = vec![CardInstance {
        instance_id: "borsalino".into(),
        card_number: "ST33-004".into(),
        face_up: None,
    }];
    state.hand_trashed_by_effect_on_turn = Some(TurnPlayerCounter {
        p1: Some(5),
        p2: None,
    });

    assert_eq!(current_power(&state, PlayerId::P1, "brook", true, &db), 3000);
    assert!(!has_keyword(
        &state,
        PlayerId::P1,
        &state.players.p1.board[0],
        Keyword::Blocker,
        &db
    ));
    assert_eq!(current_power(&state, PlayerId::P1, "luffy34", true, &db), 4000);
    assert_eq!(
        current_power(&state, PlayerId::P1, "linlin-target", true, &db),
        0
    );
    assert_eq!(
        play_cost_from_hand(&state, PlayerId::P1, "ST33-004", 6, &db),
        3
    );
    let brook_inst = CardInstance {
        instance_id: "brook".into(),
        card_number: "ST31-003".into(),
        face_up: None,
    };
    assert_eq!(
        cost_of(
            &state,
            PlayerId::P1,
            &brook_inst,
            Some(&state.players.p1.board[0]),
            &db
        ),
        2
    );
    assert_eq!(hand_counter_power(&state, PlayerId::P2, "ST33-001", &db), 0);
    assert_eq!(
        current_power(&state, PlayerId::P1, "p1-leader", true, &db),
        8000
    );

    // Flip turn to p2: ST31-003 Brook's [Opponent's Turn] +3000 and [Blocker] turn on.
    state.turn_player_id = PlayerId::P2;
    assert_eq!(current_power(&state, PlayerId::P1, "brook", true, &db), 6000);
    assert!(has_keyword(
        &state,
        PlayerId::P1,
        &state.players.p1.board[0],
        Keyword::Blocker,
        &db
    ));
}

#[test]
fn replay_browser_parity_v1_full_150_actions_matches_typescript() {
    use open_optcg_engine::model::{GameResultReason, Phase};

    let bundle = load_bundle();
    let db = CardDb::from_bundle(bundle.clone());
    let fixture: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string("../../fixtures/replay/browser-parity-v1.json")
            .expect("fixture"),
    )
    .expect("fixture json");

    let p1 = st31_deck();
    let p2 = st32_deck();
    let mut state = create_game(
        &bundle,
        &CreateGameInput {
            game_id: "parity-v1",
            p1: &p1,
            p2: &p2,
            seed: fixture["seed"].as_str().unwrap(),
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(PlayerId::P1),
            time_limit: None,
            recorded_shuffles: None,
        },
    );

    let actions = fixture["actions"].as_array().expect("actions array");
    assert_eq!(actions.len(), 150);
    for (i, action_val) in actions.iter().enumerate() {
        let action_id = action_val.as_str().expect("action id");
        apply_action_id(&mut state, &db, action_id)
            .unwrap_or_else(|e| panic!("step {i} ({action_id}) failed: {e:?}"));
    }

    assert_eq!(state.phase, Phase::Finished);
    assert_eq!(state.winner, Some(PlayerId::P2));
    assert_eq!(state.result_reason, Some(GameResultReason::Life));
    assert_eq!(
        state_hash(&state),
        "2d6d3a6202073f31372194101bd3922b083166e02576eb90f96e5e9f94a7de6a"
    );
}
