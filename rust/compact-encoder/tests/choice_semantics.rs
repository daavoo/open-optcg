use open_optcg_compact::effect_semantics::pending_option_semantics;
use open_optcg_compact::types::EffectOption;
use open_optcg_engine::bundle::{OnKoEntry, WhenAttackingEntry};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::mechanic_dsl::{
    ChoiceBranch, MechanicChoiceBranch, MechanicContext, MechanicEffect, MechanicExecution,
    MechanicPendingChoice, MechanicProgram, PlayerId,
};
use open_optcg_engine::model::{CardInstance, PendingEffect};
use std::collections::BTreeMap;
use std::path::PathBuf;

fn collect_choices<'a>(effect: &'a MechanicEffect, out: &mut Vec<&'a ChoiceBranch>) {
    match effect {
        MechanicEffect::Choice { branches, .. } => {
            for b in branches {
                out.push(b);
                if let Some(ref inner) = b.effect {
                    collect_choices(inner, out);
                }
            }
        }
        MechanicEffect::Sequence { effects } => {
            for step in effects {
                collect_choices(step, out);
            }
        }
        MechanicEffect::If {
            then, else_branch, ..
        } => {
            collect_choices(then, out);
            if let Some(ref e) = else_branch {
                collect_choices(e, out);
            }
        }
        MechanicEffect::Optional { effect, .. }
        | MechanicEffect::Select { effect, .. }
        | MechanicEffect::Choose { effect, .. }
        | MechanicEffect::BindBattleTarget { effect, .. }
        | MechanicEffect::PickFromHand { effect, .. }
        | MechanicEffect::ReturnDonChoice { effect, .. }
        | MechanicEffect::AtEndOfTurnEffect { effect, .. } => collect_choices(effect, out),
        _ => {}
    }
}

#[test]
fn every_registered_choice_branch_produces_semantics() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let bundle_path = manifest_dir.join("../../dist/mechanics-bundle.json");
    let raw = std::fs::read_to_string(&bundle_path).expect("missing dist/mechanics-bundle.json");
    let db = CardDb::from_bundle_json(&raw).expect("failed to parse mechanics bundle");

    let deck_cards = db
        .cards
        .values()
        .filter(|c| c.category == open_optcg_engine::static_dsl::CardCategory::Character)
        .take(10)
        .map(|c| c.card_number.clone())
        .collect::<Vec<_>>();
    let leader = db
        .cards
        .values()
        .find(|c| c.category == open_optcg_engine::static_dsl::CardCategory::Leader)
        .unwrap()
        .card_number
        .clone();
    let deck = ResolvedDeck {
        leader,
        cards: deck_cards,
        seed_key: None,
    };
    let state = create_game_with_db(
        &db,
        &CreateGameInput {
            game_id: "choice-sem",
            p1: &deck,
            p2: &deck,
            seed: "choice-sem",
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(PlayerId::P1),
            time_limit: None,
            recorded_shuffles: None,
        },
    );

    let mut programs: Vec<(&str, &MechanicProgram)> = Vec::new();
    for (cn, p) in &db.on_play {
        programs.push((cn.as_str(), p));
    }
    for (cn, p) in &db.activate_main {
        programs.push((cn.as_str(), &p.program));
    }
    for (cn, p) in &db.event_main {
        programs.push((cn.as_str(), &p.program));
    }
    for (cn, p) in &db.counter_event {
        if let Some(ref prog) = p.program {
            programs.push((cn.as_str(), prog));
        }
    }
    for (cn, p) in &db.trigger {
        programs.push((cn.as_str(), p));
    }
    for (cn, entry) in &db.when_attacking {
        let prog = match entry {
            WhenAttackingEntry::Wrapped(w) => &w.program,
            WhenAttackingEntry::Bare(b) => b.as_ref(),
        };
        programs.push((cn.as_str(), prog));
    }
    for (cn, entry) in &db.on_ko {
        let prog = match entry {
            OnKoEntry::Wrapped(w) => &w.program,
            OnKoEntry::Bare(b) => b,
        };
        programs.push((cn.as_str(), prog));
    }
    for (cn, p) in &db.on_block {
        programs.push((cn.as_str(), &p.program));
    }
    for (cn, entry) in &db.on_opponent_attack {
        programs.push((cn.as_str(), &entry.program));
    }
    for (cn, entry) in &db.when_rested {
        programs.push((cn.as_str(), &entry.program));
    }
    for (cn, entry) in &db.leader_watcher {
        programs.push((cn.as_str(), &entry.program));
    }
    for (cn, p) in &db.on_start_of_your_turn {
        programs.push((cn.as_str(), p));
    }
    for (cn, p) in &db.on_end_of_your_turn {
        programs.push((cn.as_str(), p));
    }

    let mut branch_count = 0usize;
    let mut missing: Vec<String> = Vec::new();
    for (cn, prog) in programs {
        let mut branches = Vec::new();
        collect_choices(&prog.effect, &mut branches);
        for branch in branches {
            branch_count += 1;
            let mut bindings = BTreeMap::new();
            bindings.insert("__source".to_string(), vec!["ally".to_string()]);
            let pending = PendingEffect::MechanicChoice {
                player_id: PlayerId::P1,
                source_card_number: cn.to_string(),
                source_instance_id: "ally".to_string(),
                choice: Box::new(MechanicPendingChoice::Choice {
                    execution: Box::new(MechanicExecution {
                        context: MechanicContext {
                            source_player_id: PlayerId::P1,
                            source: CardInstance {
                                instance_id: "ally".to_string(),
                                card_number: cn.to_string(),
                                face_up: None,
                            },
                            via_trigger: None,
                            source_snapshot: None,
                        },
                        bindings,
                        queue: Vec::new(),
                    }),
                    branches: vec![MechanicChoiceBranch {
                        id: branch.id.clone(),
                        label: branch.label.clone(),
                        effect: branch.effect.clone(),
                    }],
                    chooser_player_id: None,
                }),
                continuations: None,
                end_of_turn: None,
                activated_by: None,
            };
            let opt = EffectOption::Mode {
                mode: branch.id.clone(),
            };
            let sem = pending_option_semantics(&state, PlayerId::P1, &pending, &branch.id, &opt, &db);
            if sem.is_none() {
                missing.push(format!("{cn}:{}", branch.id));
            }
        }
    }

    assert!(
        branch_count >= 120,
        "expected >=120 choice branches, got {branch_count}"
    );
    assert!(
        missing.is_empty(),
        "choice branches without semantics: {missing:?}"
    );
}
