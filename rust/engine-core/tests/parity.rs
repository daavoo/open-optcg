use open_optcg_engine::bundle::MechanicsBundle;
use open_optcg_engine::canonical::{canonical_json, hash_state};
use open_optcg_engine::create_game::{
    create_game, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::rng::{next_int, seed_rng, shuffle};
use serde_json::json;
use std::path::PathBuf;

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
