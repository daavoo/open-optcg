use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::{apply_action_id, legal_action_ids};
use open_optcg_engine::mechanic_dsl::{MechanicEffect, MechanicProgram, PlayerId, PlayerRefOrEither};
use open_optcg_engine::model::{CardInstance, MulliganDecision, PendingEffect, Phase};
use std::fs;
use std::path::PathBuf;

fn load_db_with_start_program(program: MechanicProgram) -> CardDb {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let bundle_path = manifest_dir.join("../../dist/mechanics-bundle.json");
    let raw = fs::read_to_string(&bundle_path).expect("read dist/mechanics-bundle.json");
    let mut db = CardDb::from_bundle_json(&raw).expect("parse bundle");
    assert!(!db.on_start_of_your_turn.contains_key("ST21-001"));
    db.on_start_of_your_turn
        .insert("ST21-001".to_string(), program);
    db
}

fn setup_state(db: &CardDb, seed: &str, p2_life: Vec<&str>) -> open_optcg_engine::model::GameState {
    let p1 = ResolvedDeck {
        leader: "ST21-001".to_string(),
        cards: vec!["ST31-003".to_string(); 50],
        seed_key: None,
    };
    let p2 = ResolvedDeck {
        leader: "ST32-001".to_string(),
        cards: vec!["ST32-004".to_string(); 50],
        seed_key: None,
    };
    let mut state = create_game_with_db(
        db,
        &CreateGameInput {
            game_id: "sot-test",
            p1: &p1,
            p2: &p2,
            seed,
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(PlayerId::P1),
            time_limit: None,
            recorded_shuffles: None,
        },
    );
    state.phase = Phase::Main;
    state.turn = 11;
    state.active_player = PlayerId::P1;
    state.turn_player_id = PlayerId::P1;
    state.players.p1.mulligan_decision = MulliganDecision::Keep;
    state.players.p2.mulligan_decision = MulliganDecision::Keep;
    state.players.p1.hand.clear();
    state.players.p2.hand.clear();
    state.players.p1.deck = vec![
        CardInstance {
            instance_id: "p1-draw".to_string(),
            card_number: "ST31-003".to_string(),
            face_up: None,
        },
        CardInstance {
            instance_id: "p1-second".to_string(),
            card_number: "ST31-003".to_string(),
            face_up: None,
        },
    ];
    state.players.p2.deck = vec![CardInstance {
        instance_id: "p2-draw".to_string(),
        card_number: "ST32-004".to_string(),
        face_up: None,
    }];
    state.players.p2.life = p2_life
        .into_iter()
        .enumerate()
        .map(|(i, cn)| CardInstance {
            instance_id: format!("p2-life-{i}"),
            card_number: cn.to_string(),
            face_up: Some(false),
        })
        .collect();
    state.players.p1.active_don = vec!["p1-don-3".to_string()];
    state.players.p1.rested_don = vec!["p1-don-1".to_string(), "p1-don-2".to_string()];
    state.players.p1.don_deck = (4..=10).map(|i| format!("p1-don-{i}")).collect();
    state
}

#[test]
fn start_of_turn_don_minus_waits_before_refresh_draw_don() {
    let db = load_db_with_start_program(MechanicProgram {
        effect: MechanicEffect::Optional {
            effect: Box::new(MechanicEffect::ReturnDon {
                player: PlayerRefOrEither::Self_,
                count: 1,
                from: None,
            }),
            chooser: None,
        },
        runs_on_play: None,
    });
    let mut state = setup_state(&db, "start-of-turn-don-minus", vec![]);
    let pass1 = legal_action_ids(&state, &db, PlayerId::P1)
        .into_iter()
        .find(|a| a.ends_with(":pass"))
        .unwrap();
    apply_action_id(&mut state, &db, &pass1).unwrap();
    let pass2 = legal_action_ids(&state, &db, PlayerId::P2)
        .into_iter()
        .find(|a| a.ends_with(":pass"))
        .unwrap();
    apply_action_id(&mut state, &db, &pass2).unwrap();
    assert_eq!(state.turn, 13);

    let apply_id = legal_action_ids(&state, &db, PlayerId::P1)
        .into_iter()
        .find(|a| a.ends_with(":effect:apply"))
        .unwrap();
    apply_action_id(&mut state, &db, &apply_id).unwrap();
    assert!(matches!(
        state.pending_effect,
        Some(PendingEffect::ReturnDon { .. })
    ));
    assert!(state.players.p1.hand.is_empty());
    assert_eq!(state.players.p1.rested_don.len(), 1);

    let ret_id = legal_action_ids(&state, &db, PlayerId::P1)[0].clone();
    apply_action_id(&mut state, &db, &ret_id).unwrap();
    assert!(state.pending_effect.is_none());
    assert!(state.start_of_turn_suspended.is_none());
    let hand_ids: Vec<&str> = state
        .players
        .p1
        .hand
        .iter()
        .map(|c| c.instance_id.as_str())
        .collect();
    assert_eq!(hand_ids, vec!["p1-draw"]);
    assert!(state.players.p1.rested_don.is_empty());
    assert_eq!(state.phase, Phase::Main);
    assert_eq!(state.active_player, PlayerId::P1);
}

#[test]
fn start_of_turn_damage_waits_for_opponent_trigger_and_choice() {
    let db = load_db_with_start_program(MechanicProgram {
        effect: MechanicEffect::DealDamage {
            player: PlayerRefOrEither::Opponent,
            skip_replacements: None,
        },
        runs_on_play: None,
    });
    let mut state = setup_state(&db, "start-of-turn-damage", vec!["OP11-020"]);
    let pass1 = legal_action_ids(&state, &db, PlayerId::P1)
        .into_iter()
        .find(|a| a.ends_with(":pass"))
        .unwrap();
    apply_action_id(&mut state, &db, &pass1).unwrap();
    let pass2 = legal_action_ids(&state, &db, PlayerId::P2)
        .into_iter()
        .find(|a| a.ends_with(":pass"))
        .unwrap();
    apply_action_id(&mut state, &db, &pass2).unwrap();
    assert_eq!(state.turn, 13);
    assert_eq!(state.phase, Phase::Trigger);
    assert_eq!(state.active_player, PlayerId::P2);
    assert!(state.players.p1.hand.is_empty());

    let trig_id = legal_action_ids(&state, &db, PlayerId::P2)
        .into_iter()
        .find(|a| a.ends_with(":trigger:activate"))
        .unwrap();
    apply_action_id(&mut state, &db, &trig_id).unwrap();
    assert_eq!(state.active_player, PlayerId::P2);
    assert!(state.players.p1.hand.is_empty());

    let pick_leader = legal_action_ids(&state, &db, PlayerId::P2)
        .into_iter()
        .find(|a| a.ends_with(":effect:p2-leader"))
        .unwrap();
    apply_action_id(&mut state, &db, &pick_leader).unwrap();
    assert!(state.pending_effect.is_none());
    assert!(state.pending_trigger.is_none());
    let hand_ids: Vec<&str> = state
        .players
        .p1
        .hand
        .iter()
        .map(|c| c.instance_id.as_str())
        .collect();
    assert_eq!(hand_ids, vec!["p1-draw"]);
    assert_eq!(state.phase, Phase::Main);
    assert_eq!(state.active_player, PlayerId::P1);
}

#[test]
fn start_of_turn_silent_effect_resumes_in_same_action() {
    let db = load_db_with_start_program(MechanicProgram {
        effect: MechanicEffect::Draw {
            player: PlayerRefOrEither::Self_,
            count: 1,
            per_cards: None,
        },
        runs_on_play: None,
    });
    let mut state = setup_state(&db, "start-of-turn-silent", vec![]);
    let pass1 = legal_action_ids(&state, &db, PlayerId::P1)
        .into_iter()
        .find(|a| a.ends_with(":pass"))
        .unwrap();
    apply_action_id(&mut state, &db, &pass1).unwrap();
    let pass2 = legal_action_ids(&state, &db, PlayerId::P2)
        .into_iter()
        .find(|a| a.ends_with(":pass"))
        .unwrap();
    apply_action_id(&mut state, &db, &pass2).unwrap();
    assert_eq!(state.turn, 13);
    assert!(state.pending_effect.is_none());
    assert!(state.start_of_turn_suspended.is_none());
    let hand_ids: Vec<&str> = state
        .players
        .p1
        .hand
        .iter()
        .map(|c| c.instance_id.as_str())
        .collect();
    assert_eq!(hand_ids, vec!["p1-draw", "p1-second"]);
    assert_eq!(state.phase, Phase::Main);
    assert_eq!(state.active_player, PlayerId::P1);
}
