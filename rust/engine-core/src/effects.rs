use crate::card_db::CardDb;
use crate::card_mechanics::{
    dispatch_mechanic_invocations, during_effect, get_mechanic_signal_invocations,
    get_on_ko_mechanic_program, get_trigger_mechanic_program, order_simultaneous,
    without_during_effect,
};
use crate::don::{don_return_has_choice, don_return_pools, place_returned_don};
use crate::mechanic_choices::{get_mechanic_choice_options, pick_ordered_reaction, resolve_mechanic_choice};
use crate::mechanic_conditions::SOURCE_BINDING;
use crate::mechanic_dsl::{
    CardZone, MechanicContext, MechanicEffect, MechanicInvocation, MechanicPendingChoice,
    MechanicProgram, MechanicResult, MechanicSignal, MoveDestination, PlayerId, PlayerRefOrOwner,
};
use crate::mechanic_exec::execute_mechanic_program;
use crate::mechanic_exec::helpers::new_board_card;
use crate::model::{
    forget_once_per_turn_uses, CardInstance, GameState, PendingEffect, PendingEffectResume, Phase,
};
use crate::pending::resume_main_after_battle;
use crate::removal::{knock_out, replacement_key};
use crate::replacement_eligibility::{
    damage_replacement_option, replacement_cost_effect, replacement_protector,
};
use crate::static_eval::{characters_arrive_rested, effects_negated, on_play_effects_negated};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub struct OnPlayResult {
    pub pending: Option<PendingEffect>,
    pub events: Vec<Value>,
}

pub fn mechanic_pending_effect(
    invocation: &MechanicInvocation,
    choice: MechanicPendingChoice,
    continuations: Vec<MechanicInvocation>,
    end_of_turn: bool,
    activated_by: Option<PlayerId>,
) -> PendingEffect {
    let player_id = choice
        .chooser_player_id()
        .unwrap_or(invocation.context.source_player_id);
    PendingEffect::MechanicChoice {
        player_id,
        source_card_number: invocation.context.source.card_number.clone(),
        source_instance_id: invocation.context.source.instance_id.clone(),
        choice: Box::new(choice),
        continuations: if continuations.is_empty() {
            None
        } else {
            Some(continuations)
        },
        end_of_turn: if end_of_turn { Some(true) } else { None },
        activated_by,
    }
}

pub fn place_character(
    state: &mut GameState,
    player_id: PlayerId,
    card: CardInstance,
    rested: bool,
    db: &CardDb,
) -> OnPlayResult {
    let arrive_rested = rested || characters_arrive_rested(state, player_id, db);
    if state.players.get(player_id).board.len() >= 5 {
        let eligible_instance_ids: Vec<String> = state
            .players
            .get(player_id)
            .board
            .iter()
            .map(|c| c.instance_id.clone())
            .collect();
        return OnPlayResult {
            pending: Some(PendingEffect::CharacterAreaReplacement {
                player_id,
                source_card_number: card.card_number.clone(),
                source_instance_id: card.instance_id.clone(),
                eligible_instance_ids,
                card,
                rested: arrive_rested,
            }),
            events: Vec::new(),
        };
    }
    forget_once_per_turn_uses(state, &card.instance_id);
    let turn = state.turn;
    state.players.get_mut(player_id).board.push(new_board_card(
        card.instance_id.clone(),
        card.card_number.clone(),
        arrive_rested,
        turn,
        None,
    ));
    let on_play = create_on_play_effect(state, player_id, card.clone(), db);
    let mut events = vec![json!({
        "type": "card-played",
        "playerId": player_id.as_str(),
        "cardInstanceId": card.instance_id,
        "cardNumber": card.card_number,
    })];
    events.extend(on_play.events);
    OnPlayResult {
        pending: on_play.pending,
        events,
    }
}

pub fn create_on_play_effect(
    state: &mut GameState,
    player_id: PlayerId,
    source: CardInstance,
    db: &CardDb,
) -> OnPlayResult {
    if effects_negated(state, &source.instance_id, db) {
        return OnPlayResult {
            pending: None,
            events: Vec::new(),
        };
    }
    let on_play_negated = on_play_effects_negated(state, player_id, db);
    let sigs = [MechanicSignal::CardPlayed {
        card: source.clone(),
        player_id,
        by_source_category: None,
    }];
    let watchers = get_mechanic_signal_invocations(state, &sigs, true, db, false);
    let queued = if on_play_negated {
        watchers
    } else if let Some(prog) = db.on_play.get(&source.card_number) {
        let mut all = vec![MechanicInvocation {
            context: MechanicContext {
                source_player_id: player_id,
                source,
                via_trigger: None,
            source_snapshot: None,
            },
            program: prog.clone(),
            bindings: None,
            automatic: None,
            declinable: None,
            order_group: None,
            on_field: None,
            during_effect: None,
            answers_own_exit: None,
        }];
        all.extend(watchers);
        order_simultaneous(state, all)
    } else {
        watchers
    };
    if queued.is_empty() {
        return OnPlayResult {
            pending: None,
            events: Vec::new(),
        };
    }
    let dispatched = dispatch_mechanic_invocations(state, queued, db);
    let pending = match (dispatched.pending, dispatched.invocation) {
        (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
            &inv,
            choice,
            dispatched.continuations,
            false,
            None,
        )),
        _ => None,
    };
    OnPlayResult {
        pending,
        events: dispatched.events,
    }
}

pub fn create_on_ko_result(
    state: &mut GameState,
    player_id: PlayerId,
    source: CardInstance,
    source_snapshot: Option<crate::mechanic_dsl::SourceSnapshot>,
    db: &CardDb,
    cause: &str,
) -> OnPlayResult {
    let negated = effects_negated(state, &source.instance_id, db);
    let sigs = [MechanicSignal::CardMoved {
        card: source.clone(),
        card_snapshot: source_snapshot.clone(),
        owner_id: player_id,
        from: CardZone::Board,
        to: CardZone::Trash,
        source_card_number: None,
        source_player_id: None,
        by_leader_attack: false,
        ko: true,
    }];
    let removal_watchers = get_mechanic_signal_invocations(state, &sigs, false, db, true);
    let queued = if negated {
        removal_watchers
    } else if let Some(prog) = get_on_ko_mechanic_program(&source.card_number, cause, false, db) {
        let mut all = vec![MechanicInvocation {
            context: MechanicContext {
                source_player_id: player_id,
                source,
                via_trigger: None,
                source_snapshot,
            },
            program: prog,
            bindings: None,
            automatic: None,
            declinable: None,
            order_group: None,
            on_field: None,
            during_effect: None,
            answers_own_exit: None,
        }];
        all.extend(removal_watchers);
        order_simultaneous(state, all)
    } else {
        removal_watchers
    };
    if queued.is_empty() {
        return OnPlayResult {
            pending: None,
            events: Vec::new(),
        };
    }
    let dispatched = dispatch_mechanic_invocations(state, queued, db);
    let pending = match (dispatched.pending, dispatched.invocation) {
        (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
            &inv,
            choice,
            dispatched.continuations,
            false,
            None,
        )),
        _ => None,
    };
    OnPlayResult {
        pending,
        events: dispatched.events,
    }
}

pub fn run_end_of_turn_program(
    state: &mut GameState,
    player_id: PlayerId,
    source: CardInstance,
    source_snapshot: Option<crate::mechanic_dsl::SourceSnapshot>,
    program: &MechanicProgram,
    db: &CardDb,
    bindings: BTreeMap<String, Vec<String>>,
) -> OnPlayResult {
    let invocation = MechanicInvocation {
        context: MechanicContext {
            source_player_id: player_id,
            source,
            via_trigger: None,
            source_snapshot,
        },
        program: program.clone(),
        bindings: None,
        automatic: None,
        declinable: None,
        order_group: None,
        on_field: None,
        during_effect: None,
        answers_own_exit: None,
    };
    let result = execute_mechanic_program(state, invocation.context.clone(), program, db, bindings);
    let continuations = get_mechanic_signal_invocations(state, &result.signals, true, db, true);
    if let Some(choice) = result.pending {
        return OnPlayResult {
            pending: Some(mechanic_pending_effect(&invocation, choice, continuations, true, None)),
            events: result.events,
        };
    }
    let dispatched = dispatch_mechanic_invocations(state, continuations, db);
    let mut events = result.events;
    events.extend(dispatched.events);
    let pending = match (dispatched.pending, dispatched.invocation) {
        (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
            &inv,
            choice,
            dispatched.continuations,
            false,
            None,
        )),
        _ => None,
    };
    OnPlayResult { pending, events }
}

pub fn create_on_end_of_your_turn_result(
    state: &mut GameState,
    player_id: PlayerId,
    source: CardInstance,
    db: &CardDb,
) -> OnPlayResult {
    if effects_negated(state, &source.instance_id, db) {
        return OnPlayResult {
            pending: None,
            events: Vec::new(),
        };
    }
    let Some(prog) = db.on_end_of_your_turn.get(&source.card_number).cloned() else {
        return OnPlayResult {
            pending: None,
            events: Vec::new(),
        };
    };
    let snap = crate::card_mechanics::source_snapshot_for(state, player_id, &source.instance_id);
    run_end_of_turn_program(state, player_id, source, snap, &prog, db, BTreeMap::new())
}

pub fn create_on_start_of_your_turn_result(
    state: &mut GameState,
    player_id: PlayerId,
    source: CardInstance,
    db: &CardDb,
) -> OnPlayResult {
    let Some(prog) = db.on_start_of_your_turn.get(&source.card_number).cloned() else {
        return OnPlayResult {
            pending: None,
            events: Vec::new(),
        };
    };
    let snap = crate::card_mechanics::source_snapshot_for(state, player_id, &source.instance_id);
    let invocation = MechanicInvocation {
        context: MechanicContext {
            source_player_id: player_id,
            source,
            via_trigger: None,
            source_snapshot: snap,
        },
        program: prog.clone(),
        bindings: None,
        automatic: None,
        declinable: None,
        order_group: None,
        on_field: None,
        during_effect: None,
        answers_own_exit: None,
    };
    let result = execute_mechanic_program(state, invocation.context.clone(), &prog, db, BTreeMap::new());
    let continuations = get_mechanic_signal_invocations(state, &result.signals, true, db, true);
    if let Some(choice) = result.pending {
        return OnPlayResult {
            pending: Some(mechanic_pending_effect(&invocation, choice, continuations, false, None)),
            events: result.events,
        };
    }
    let dispatched = dispatch_mechanic_invocations(state, continuations, db);
    let mut events = result.events;
    events.extend(dispatched.events);
    let pending = match (dispatched.pending, dispatched.invocation) {
        (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
            &inv,
            choice,
            dispatched.continuations,
            false,
            None,
        )),
        _ => None,
    };
    OnPlayResult { pending, events }
}

pub fn create_trigger_result(
    state: &mut GameState,
    player_id: PlayerId,
    source: CardInstance,
    db: &CardDb,
    mut reactions: Vec<MechanicInvocation>,
    held: Vec<MechanicInvocation>,
) -> OnPlayResult {
    let Some(prog) = get_trigger_mechanic_program(&source.card_number, db) else {
        return OnPlayResult {
            pending: None,
            events: Vec::new(),
        };
    };
    if prog.runs_on_play.unwrap_or(false) && on_play_effects_negated(state, player_id, db) {
        reactions.extend(held);
        let dispatched = dispatch_mechanic_invocations(state, reactions, db);
        let pending = match (dispatched.pending, dispatched.invocation) {
            (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
                &inv,
                choice,
                dispatched.continuations,
                false,
                None,
            )),
            _ => None,
        };
        return OnPlayResult {
            pending,
            events: dispatched.events,
        };
    }
    let invocation = MechanicInvocation {
        context: MechanicContext {
            source_player_id: player_id,
            source,
            via_trigger: Some(true),
            source_snapshot: None,
        },
        program: prog.clone(),
        bindings: None,
        automatic: None,
        declinable: None,
        order_group: None,
        on_field: None,
        during_effect: None,
        answers_own_exit: None,
    };
    let result = execute_mechanic_program(state, invocation.context.clone(), &prog, db, BTreeMap::new());
    let mut to_order = held;
    to_order.extend(get_mechanic_signal_invocations(state, &result.signals, true, db, true));
    let mut continuations = reactions;
    continuations.extend(order_simultaneous(state, to_order));
    if let Some(choice) = result.pending {
        return OnPlayResult {
            pending: Some(mechanic_pending_effect(&invocation, choice, continuations, false, None)),
            events: result.events,
        };
    }
    let dispatched = dispatch_mechanic_invocations(state, continuations, db);
    let mut events = result.events;
    events.extend(dispatched.events);
    let pending = match (dispatched.pending, dispatched.invocation) {
        (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
            &inv,
            choice,
            dispatched.continuations,
            false,
            None,
        )),
        _ => None,
    };
    OnPlayResult { pending, events }
}

pub fn queue_pending_continuations(state: &mut GameState, invocations: Vec<MechanicInvocation>) {
    if invocations.is_empty() {
        return;
    }
    state
        .pending_continuations
        .get_or_insert_with(Vec::new)
        .extend(invocations);
}

pub fn release_damage_reactions(state: &mut GameState) {
    if state.pending_damage_reactions.is_none() {
        return;
    }
    if state.phase == Phase::Finished {
        state.pending_damage_reactions = None;
        return;
    }
    if state.phase == Phase::Trigger
        || state.pending_trigger.is_some()
        || state.pending_battle_damage.is_some()
        || state.pending_effect.is_some()
    {
        return;
    }
    let held = state.pending_damage_reactions.take().unwrap();
    queue_pending_continuations(state, held);
}

pub fn drain_pending_continuations(state: &mut GameState, db: &CardDb) -> Vec<Value> {
    let mut events = Vec::new();
    while state
        .pending_continuations
        .as_ref()
        .is_some_and(|c| !c.is_empty())
        && state.pending_effect.is_none()
        && state.pending_trigger.is_none()
    {
        let next = state.pending_continuations.as_mut().unwrap().remove(0);
        let og = next.order_group.clone();
        let mut batch = vec![next];
        if let Some(ref og_id) = og {
            while state
                .pending_continuations
                .as_ref()
                .and_then(|c| c.first())
                .is_some_and(|f| f.order_group.as_ref() == Some(og_id))
            {
                batch.push(state.pending_continuations.as_mut().unwrap().remove(0));
            }
        }
        let queued = state.pending_continuations.as_ref().map_or(0, Vec::len);
        let dispatched = dispatch_mechanic_invocations(state, batch, db);
        events.extend(dispatched.events);
        let parked: Vec<MechanicInvocation> = state
            .pending_continuations
            .as_mut()
            .map(|c| c.split_off(queued))
            .unwrap_or_default();
        if !dispatched.continuations.is_empty() || !parked.is_empty() {
            let mut front = parked;
            front.extend(dispatched.continuations);
            if let Some(ref mut c) = state.pending_continuations {
                front.append(c);
                *c = front;
            } else {
                state.pending_continuations = Some(front);
            }
        }
        if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
            state.pending_effect = Some(mechanic_pending_effect(&inv, choice, Vec::new(), false, None));
        }
    }
    if state
        .pending_continuations
        .as_ref()
        .is_some_and(Vec::is_empty)
    {
        state.pending_continuations = None;
    }
    events
}

pub fn get_effect_option_ids(state: &GameState, db: &CardDb) -> Vec<String> {
    let Some(ref effect) = state.pending_effect else {
        return Vec::new();
    };
    match effect {
        PendingEffect::ReturnDon {
            player_id,
            origins,
            on_field_at_payment,
            ..
        } => don_return_pools(state, *player_id, origins, on_field_at_payment.as_deref())
            .into_iter()
            .map(|pool| format!("return-don:{pool}"))
            .collect(),
        PendingEffect::CharacterAreaReplacement {
            eligible_instance_ids,
            ..
        } => eligible_instance_ids.clone(),
        PendingEffect::MechanicChoice { choice, .. } => {
            get_mechanic_choice_options(state, choice, db)
        }
        PendingEffect::DamageReplacement {
            protector_instance_ids,
            ..
        } => {
            let mut out: Vec<String> = protector_instance_ids
                .iter()
                .map(|id| damage_replacement_option(id))
                .collect();
            out.push("skip".to_string());
            out
        }
        PendingEffect::BattleKoReplacement {
            mechanic_options, ..
        } => {
            let mut out: Vec<String> = mechanic_options
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(|o| o.option_id.clone())
                .collect();
            out.push("skip".to_string());
            out
        }
        PendingEffect::ReplacementChoice { options, .. } => {
            let mut out: Vec<String> = options.iter().map(|o| o.option_id.clone()).collect();
            if !options.iter().any(|o| o.mandatory == Some(true)) {
                out.push("skip".to_string());
            }
            out
        }
    }
}

pub fn resolve_effect(state: &mut GameState, option_id: &str, db: &CardDb) -> Vec<Value> {
    let effect = state.pending_effect.take().expect("NO_PENDING_EFFECT");
    match effect {
        PendingEffect::ReturnDon {
            player_id,
            source_card_number,
            source_instance_id,
            origins,
            on_field_at_payment,
            resume_phase,
            resume_player_id,
            displaced,
        } => {
            let pool = option_id
                .strip_prefix("return-don:")
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            if !don_return_pools(state, player_id, &origins, on_field_at_payment.as_deref())
                .iter()
                .any(|p| p == pool)
            {
                panic!("INVALID_EFFECT_OPTION: {option_id}");
            }
            let remaining = place_returned_don(
                state,
                player_id,
                &origins,
                pool,
                on_field_at_payment.as_deref(),
            );
            if !remaining.is_empty()
                && don_return_has_choice(
                    state,
                    player_id,
                    &remaining,
                    on_field_at_payment.as_deref(),
                )
            {
                state.pending_effect = Some(PendingEffect::ReturnDon {
                    player_id,
                    source_card_number,
                    source_instance_id,
                    origins: remaining,
                    on_field_at_payment,
                    resume_phase,
                    resume_player_id,
                    displaced,
                });
                return Vec::new();
            }
            state.pending_effect = displaced.map(|d| *d);
            state.phase = resume_phase;
            state.active_player = resume_player_id;
            Vec::new()
        }
        PendingEffect::CharacterAreaReplacement {
            player_id,
            eligible_instance_ids,
            card,
            rested,
            ..
        } => {
            if !eligible_instance_ids.iter().any(|id| id == option_id) {
                panic!("INVALID_EFFECT_OPTION: {option_id}");
            }
            let trashed = {
                let p = state.players.get_mut(player_id);
                let idx = p
                    .board
                    .iter()
                    .position(|c| c.instance_id == option_id)
                    .unwrap_or_else(|| panic!("MISSING_EFFECT_TARGET: {option_id}"));
                let t = p.board.remove(idx);
                if let Some(ref don) = t.attached_don {
                    p.rested_don.extend(don.iter().cloned());
                }
                p.trash.push(CardInstance {
                    instance_id: t.instance_id.clone(),
                    card_number: t.card_number.clone(),
                    face_up: None,
                });
                t
            };
            let placement = place_character(state, player_id, card, rested, db);
            state.pending_effect = placement.pending;
            let mut events = vec![json!({
                "type": "character-trashed",
                "playerId": player_id.as_str(),
                "cardInstanceId": trashed.instance_id,
                "cardNumber": trashed.card_number,
                "reason": "character-area-limit",
            })];
            events.extend(placement.events);
            events
        }
        PendingEffect::ReplacementChoice {
            player_id,
            source_player_id,
            target_instance_id,
            source_card_number,
            options,
            resume_phase,
            resume_player_id,
            ..
        } => {
            let resume = |state: &mut GameState| {
                state.pending_effect = None;
                if let (Some(rp), Some(rpid)) = (resume_phase, resume_player_id) {
                    state.phase = rp;
                    state.active_player = rpid;
                } else {
                    state.active_player = source_player_id;
                }
            };
            if option_id == "skip" {
                let removed = knock_out(state, player_id, &target_instance_id, &source_card_number);
                resume(state);
                let Some((removed_card, mut ko_events)) = removed else {
                    return Vec::new();
                };
                let snap = Some(crate::mechanic_dsl::SourceSnapshot::Board(Box::new(removed_card.clone())));
                let on_ko = create_on_ko_result(
                    state,
                    player_id,
                    CardInstance {
                        instance_id: removed_card.instance_id,
                        card_number: removed_card.card_number,
                        face_up: None,
                    },
                    snap,
                    db,
                    "effect",
                );
                ko_events.extend(on_ko.events);
                if let Some(p) = on_ko.pending {
                    state.pending_effect = Some(p);
                }
                return ko_events;
            }
            if !options.iter().any(|o| o.option_id == option_id) {
                panic!("INVALID_EFFECT_OPTION: {option_id}");
            }
            let parts: Vec<&str> = option_id.split(':').collect();
            if parts.first() != Some(&"mechanic") || parts.len() < 3 {
                panic!("INVALID_EFFECT_OPTION: {option_id}");
            }
            let threatened_id = parts[1];
            let protector_id = parts[2];
            let protector = replacement_protector(state, player_id, protector_id)
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            let entry = db
                .replacement
                .get(&protector.card_number)
                .cloned()
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            if entry.once_per_turn {
                state
                    .once_per_turn
                    .push(replacement_key(state, player_id, &protector.instance_id));
            }
            let mut bindings = BTreeMap::new();
            bindings.insert(
                format!("{SOURCE_BINDING}-threatened"),
                vec![threatened_id.to_string()],
            );
            let cost_eff = replacement_cost_effect(
                &crate::replacement_eligibility::EligibleReplacement {
                    protector: protector.clone(),
                    entry,
                },
                true,
                SOURCE_BINDING,
            );
            let prot_snap = crate::card_mechanics::source_snapshot_for(state, player_id, &protector.instance_id);
            let inv = MechanicInvocation {
                context: MechanicContext {
                    source_player_id: player_id,
                    source: CardInstance {
                        instance_id: protector.instance_id,
                        card_number: protector.card_number,
                        face_up: None,
                    },
                    via_trigger: None,
                    source_snapshot: prot_snap,
                },
                program: MechanicProgram {
                    effect: cost_eff,
                    runs_on_play: None,
                },
                bindings: Some(bindings),
                automatic: None,
                declinable: None,
                order_group: None,
                on_field: None,
                during_effect: None,
                answers_own_exit: None,
            };
            let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
            if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
                state.pending_effect = Some(mechanic_pending_effect(
                    &inv,
                    choice,
                    dispatched.continuations,
                    false,
                    None,
                ));
                if let (Some(rp), Some(rpid)) = (resume_phase, resume_player_id) {
                    state.pending_effect_resume = Some(PendingEffectResume {
                        phase: rp,
                        player_id: rpid,
                    });
                }
                state.active_player = player_id;
            } else {
                resume(state);
            }
            dispatched.events
        }
        PendingEffect::BattleKoReplacement {
            player_id,
            target_instance_id,
            mechanic_options,
            ..
        } => {
            let valid = option_id == "skip"
                || (option_id.starts_with("mechanic:")
                    && mechanic_options
                        .as_deref()
                        .unwrap_or(&[])
                        .iter()
                        .any(|o| o.option_id == option_id));
            if !valid {
                panic!("INVALID_EFFECT_OPTION: {option_id}");
            }
            if option_id == "skip" {
                return Vec::new();
            }
            let protector_id = option_id
                .split(':')
                .nth(2)
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            let protector = replacement_protector(state, player_id, protector_id)
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            let entry = db
                .replacement
                .get(&protector.card_number)
                .cloned()
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            if entry.once_per_turn {
                state
                    .once_per_turn
                    .push(replacement_key(state, player_id, &protector.instance_id));
            }
            let mut bindings = BTreeMap::new();
            bindings.insert(
                format!("{SOURCE_BINDING}-threatened"),
                vec![target_instance_id],
            );
            let cost_eff = replacement_cost_effect(
                &crate::replacement_eligibility::EligibleReplacement {
                    protector: protector.clone(),
                    entry,
                },
                true,
                SOURCE_BINDING,
            );
            let prot_snap = crate::card_mechanics::source_snapshot_for(state, player_id, &protector.instance_id);
            let inv = MechanicInvocation {
                context: MechanicContext {
                    source_player_id: player_id,
                    source: CardInstance {
                        instance_id: protector.instance_id,
                        card_number: protector.card_number,
                        face_up: None,
                    },
                    via_trigger: None,
                    source_snapshot: prot_snap,
                },
                program: MechanicProgram {
                    effect: cost_eff,
                    runs_on_play: None,
                },
                bindings: Some(bindings),
                automatic: None,
                declinable: None,
                order_group: None,
                on_field: None,
                during_effect: None,
                answers_own_exit: None,
            };
            let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
            let attacker_pid = state.active_attack.as_ref().map(|a| a.attacker_player_id);
            state.active_attack = None;
            state.pending_trigger = None;
            if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
                state.pending_effect = Some(mechanic_pending_effect(
                    &inv,
                    choice,
                    dispatched.continuations,
                    false,
                    None,
                ));
                if let Some(apid) = attacker_pid {
                    state.pending_effect_resume = Some(PendingEffectResume {
                        phase: Phase::Main,
                        player_id: apid,
                    });
                }
                state.active_player = player_id;
                return dispatched.events;
            }
            if let Some(apid) = attacker_pid {
                state.phase = Phase::Main;
                state.active_player = apid;
            }
            dispatched.events
        }
        PendingEffect::DamageReplacement {
            player_id,
            protector_instance_ids,
            ..
        } => {
            if option_id == "skip" {
                return Vec::new();
            }
            let prot_id = protector_instance_ids
                .into_iter()
                .find(|id| damage_replacement_option(id) == option_id)
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            let protector = state
                .players
                .get(player_id)
                .board
                .iter()
                .find(|c| c.instance_id == prot_id)
                .cloned()
                .unwrap_or_else(|| panic!("INVALID_EFFECT_OPTION: {option_id}"));
            let prot_snap = crate::card_mechanics::source_snapshot_for(state, player_id, &protector.instance_id);
            let inv = MechanicInvocation {
                context: MechanicContext {
                    source_player_id: player_id,
                    source: CardInstance {
                        instance_id: protector.instance_id,
                        card_number: protector.card_number,
                        face_up: None,
                    },
                    via_trigger: None,
                    source_snapshot: prot_snap,
                },
                program: MechanicProgram {
                    effect: MechanicEffect::Move {
                        binding: SOURCE_BINDING.to_string(),
                        to: MoveDestination {
                            player: PlayerRefOrOwner::Self_,
                            zone: CardZone::Trash,
                            position: None,
                        },
                        face_up: None,
                        rested: None,
                        skip_replacements: Some(true),
                        exclude_protectors: None,
                        source_binding: None,
                    },
                    runs_on_play: None,
                },
                bindings: None,
                automatic: None,
                declinable: None,
                order_group: None,
                on_field: None,
                during_effect: None,
                answers_own_exit: None,
            };
            let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
            let attacker_pid = state.active_attack.as_ref().map(|a| a.attacker_player_id);
            resume_main_after_battle(state);
            if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
                state.pending_effect = Some(mechanic_pending_effect(
                    &inv,
                    choice,
                    dispatched.continuations,
                    false,
                    None,
                ));
                if let Some(apid) = attacker_pid {
                    state.pending_effect_resume = Some(PendingEffectResume {
                        phase: Phase::Main,
                        player_id: apid,
                    });
                }
                state.active_player = player_id;
            }
            dispatched.events
        }
        PendingEffect::MechanicChoice {
            player_id,
            source_card_number,
            source_instance_id,
            choice,
            continuations,
            end_of_turn,
            activated_by,
        } => {
            let (result, ordered): (MechanicResult, Vec<MechanicInvocation>) = match *choice {
                MechanicPendingChoice::OrderReactions { reactions, .. } => {
                    let (mut chosen, rest) = pick_ordered_reaction(&reactions, option_id);
                    chosen.order_group = None;
                    let mut ord = vec![chosen];
                    ord.extend(rest);
                    (
                        MechanicResult {
                            pending: None,
                            events: Vec::new(),
                            signals: Vec::new(),
                        },
                        ord,
                    )
                }
                other => (resolve_mechanic_choice(state, other, option_id, db), Vec::new()),
            };
            let conts = continuations.unwrap_or_default();
            let mut waiting = Vec::new();
            let mut held = Vec::new();
            for inv in conts {
                if inv.during_effect == Some(true) {
                    held.push(inv);
                } else {
                    waiting.push(inv);
                }
            }
            let raised = get_mechanic_signal_invocations(state, &result.signals, true, db, true);
            let mut next_conts = ordered;
            next_conts.extend(waiting);
            if result.pending.is_some() {
                next_conts.extend(held);
                next_conts.extend(raised.into_iter().map(during_effect));
            } else {
                let mut combined: Vec<MechanicInvocation> = held.into_iter().map(without_during_effect).collect();
                combined.extend(raised);
                next_conts.extend(order_simultaneous(state, combined));
            }
            if let Some(next_choice) = result.pending {
                let next_pid = next_choice
                    .chooser_player_id()
                    .unwrap_or(next_choice.execution().context.source_player_id);
                state.pending_effect = Some(PendingEffect::MechanicChoice {
                    player_id: next_pid,
                    source_card_number,
                    source_instance_id,
                    choice: Box::new(next_choice),
                    continuations: if next_conts.is_empty() {
                        None
                    } else {
                        Some(next_conts)
                    },
                    end_of_turn,
                    activated_by,
                });
                return result.events;
            }
            let dispatched = dispatch_mechanic_invocations(state, next_conts, db);
            state.pending_effect = match (dispatched.pending, dispatched.invocation) {
                (Some(c), Some(inv)) => Some(mechanic_pending_effect(
                    &inv,
                    c,
                    dispatched.continuations,
                    false,
                    activated_by,
                )),
                _ => None,
            };
            let mut events = result.events;
            events.extend(dispatched.events);
            if let Some(ab) = activated_by {
                if state.pending_effect.is_none() && !events.is_empty() {
                    events.insert(
                        0,
                        json!({
                            "type": "ability-activated",
                            "playerId": ab.as_str(),
                            "sourceCardNumber": source_card_number,
                            "sourceInstanceId": source_instance_id,
                        }),
                    );
                }
            }
            let _ = player_id;
            events
        }
    }
}
