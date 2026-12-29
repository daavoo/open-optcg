use crate::base_power::without_base_power_setters;
use crate::card_db::CardDb;
use crate::card_mechanics::{dispatch_mechanic_invocations, dispatch_mechanic_signals, order_simultaneous};
use crate::don::{add_don_from_deck, don_return_has_choice, field_don_count, field_don_ids, return_don_to_deck};
use crate::effects::{
    create_on_end_of_your_turn_result, create_on_start_of_your_turn_result,
    mechanic_pending_effect, run_end_of_turn_program,
};
use crate::mechanic_dsl::{
    MechanicContext, MechanicEffect, MechanicInvocation, MechanicProgram, MechanicSignal, PlayerId,
};
use crate::model::{CardInstance, GameState, PendingEffect, Phase, PlayerState};
use crate::static_eval::{
    clear_expired_negations, don_phase_gives_leader_don, effects_negated, leader_effects_negated,
    refresh_blocked, survives_empty_deck, wins_on_empty_deck,
};
use crate::time_limit::{call_time_if_due, end_on_time_if_due};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

fn activate_rested_don_for_refresh(player: &mut PlayerState) {
    let held = player.don_held_from_refresh.take().unwrap_or(0).max(0) as usize;
    let take = player.rested_don.len().saturating_sub(held);
    let moved: Vec<String> = player.rested_don.drain(0..take).collect();
    player.active_don.extend(moved);
}

fn place_don_for_turn(state: &mut GameState, player_id: PlayerId, count: usize, db: &CardDb) -> Vec<Value> {
    let preplaced = if state.turn == 2 { 1 } else { 0 };
    let had_don = field_don_count(state, player_id).saturating_sub(preplaced) > 0;
    let player = state.players.get_mut(player_id);
    let take = count.min(player.don_deck.len());
    let mut placed: Vec<String> = player.don_deck.drain(0..take).collect();
    if placed.is_empty() || !had_don || !don_phase_gives_leader_don(state, player_id, db) {
        state.players.get_mut(player_id).active_don.extend(placed);
        return Vec::new();
    }
    let to_leader = placed.remove(0);
    let player = state.players.get_mut(player_id);
    player.active_don.extend(placed);
    player.leader_attached_don.push(to_leader);
    let leader_cn = player.leader_card_number.clone();
    vec![json!({
        "type": "don-attached",
        "playerId": player_id.as_str(),
        "targetInstanceId": format!("{}-leader", player_id.as_str()),
        "count": 1,
        "sourceCardNumber": leader_cn,
    })]
}

pub fn draw_for_turn(state: &mut GameState, player_id: PlayerId, db: &CardDb) -> Vec<Value> {
    let turn = state.turn;
    let stays_rested_ids: Vec<String> = state
        .players
        .get(player_id)
        .board
        .iter()
        .filter(|card| {
            card.cannot_refresh_until_turn.is_some_and(|t| t >= turn)
                || refresh_blocked(state, player_id, card, db)
        })
        .map(|card| card.instance_id.clone())
        .collect();

    let player = state.players.get_mut(player_id);
    let mut refreshed: Vec<String> = Vec::new();
    if player
        .leader_cannot_refresh_until_turn
        .is_none_or(|t| t < turn)
    {
        player.leader_rested = false;
    }
    if let Some(ref mut stage) = player.stage {
        stage.rested = false;
    }
    let mut leader_don = std::mem::take(&mut player.leader_attached_don);
    player.active_don.append(&mut leader_don);
    for card in &mut player.board {
        let locked = stays_rested_ids.iter().any(|id| id == &card.instance_id);
        if card.rested && !locked {
            refreshed.push(card.instance_id.clone());
            card.rested = false;
        }
        if let Some(ref mut attached) = card.attached_don {
            let mut moved = std::mem::take(attached);
            player.active_don.append(&mut moved);
        }
    }

    let drawn = if player.deck.is_empty() {
        None
    } else {
        Some(player.deck.remove(0))
    };

    let Some(card) = drawn else {
        if survives_empty_deck(state, player_id, db) {
            activate_rested_don_for_refresh(state.players.get_mut(player_id));
            let don_for_turn = if state.turn == 2 { 1 } else { 2 };
            let mut events = Vec::new();
            if !refreshed.is_empty() {
                events.push(json!({
                    "type": "characters-refreshed",
                    "playerId": player_id.as_str(),
                    "cardInstanceIds": refreshed,
                }));
            }
            events.extend(place_don_for_turn(state, player_id, don_for_turn, db));
            return events;
        }
        let winner = if wins_on_empty_deck(state, player_id, db) {
            player_id
        } else {
            player_id.opponent()
        };
        state.phase = Phase::Finished;
        state.winner = Some(winner);
        state.result_reason = Some(crate::model::GameResultReason::DeckExhaustion);
        return vec![json!({
            "type": "game-ended",
            "winner": winner.as_str(),
            "reason": "deck-exhaustion",
        })];
    };

    let player = state.players.get_mut(player_id);
    player.hand.push(card);
    activate_rested_don_for_refresh(player);
    let don_to_draw = if state.turn == 2 { 1 } else { 2 };
    let mut events = Vec::new();
    if !refreshed.is_empty() {
        events.push(json!({
            "type": "characters-refreshed",
            "playerId": player_id.as_str(),
            "cardInstanceIds": refreshed,
        }));
    }
    events.extend(place_don_for_turn(state, player_id, don_to_draw, db));
    let player = state.players.get_mut(player_id);
    let rested_at_main = (player.don_rested_at_next_main.take().unwrap_or(0).max(0) as usize)
        .min(player.active_don.len());
    let moved: Vec<String> = player.active_don.drain(0..rested_at_main).collect();
    player.rested_don.extend(moved);
    events
}

fn prune_once_per_turn(state: &mut GameState) {
    let turn = state.turn;
    state.once_per_turn.retain(|key| {
        if let Some((prefix, _)) = key.split_once(':') {
            if let Ok(stamped) = prefix.parse::<u32>() {
                return stamped >= turn;
            }
        }
        true
    });
}

fn ask_start_of_turn(state: &mut GameState, player_id: PlayerId, events: &mut Vec<Value>, db: &CardDb) -> bool {
    let leader = state.players.get(player_id).leader_card_number.clone();
    if !db.on_start_of_your_turn.contains_key(&leader) || leader_effects_negated(state, player_id, db) {
        return false;
    }
    let result = create_on_start_of_your_turn_result(
        state,
        player_id,
        CardInstance {
            instance_id: format!("{}-leader", player_id.as_str()),
            card_number: leader,
            face_up: None,
        },
        db,
    );
    events.extend(result.events);
    state.start_of_turn_suspended = Some(true);
    if let Some(pending) = result.pending {
        let pid = pending.player_id();
        state.pending_effect = Some(pending);
        state.active_player = pid;
    }
    true
}

pub fn resume_start_of_turn(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) {
    if state.start_of_turn_suspended != Some(true) {
        return;
    }
    if state.phase != Phase::Finished {
        if state.pending_effect.is_some() || state.pending_trigger.is_some() || state.don_return.is_some() {
            return;
        }
        let tp = state.turn_player_id;
        state.active_player = tp;
        events.extend(draw_for_turn(state, tp, db));
    }
    state.start_of_turn_suspended = None;
}

pub fn complete_end_turn(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) {
    let active_player = state.turn_player_id;
    let turn = state.turn;
    let ending = state.players.get_mut(active_player);
    let barred = ending
        .cannot_activate_don_by_character_until_turn
        .is_some_and(|t| t >= turn);
    let activate_count = if barred {
        0
    } else {
        (ending.activate_don_at_end_of_turn.max(0) as usize).min(ending.rested_don.len())
    };
    let activated: Vec<String> = ending.rested_don.drain(0..activate_count).collect();
    ending.active_don.extend(activated);
    ending.activate_don_at_end_of_turn = 0;

    if let Some(add_count) = ending.add_don_at_end_of_turn.take() {
        if add_count > 0 {
            add_don_from_deck(state, active_player, add_count as usize, false);
        }
    }

    let ending = state.players.get_mut(active_player);
    if let Some(actions) = ending.end_of_turn_card_actions.take() {
        for owed in actions {
            if owed.turn != turn {
                continue;
            }
            if let Some(card) = ending.board.iter_mut().find(|c| c.instance_id == owed.instance_id) {
                card.rested = false;
            }
        }
    }
    ending.end_of_turn_programs = None;
    if let Some(life_owed) = ending.end_of_turn_life_from_deck.take() {
        for owed in life_owed {
            if owed.turn != turn {
                continue;
            }
            for _ in 0..owed.count.max(0) {
                if ending.deck.is_empty() {
                    break;
                }
                let card = ending.deck.remove(0);
                let iid = card.instance_id.clone();
                let cn = card.card_number.clone();
                ending.life.insert(
                    0,
                    CardInstance {
                        instance_id: iid.clone(),
                        card_number: cn.clone(),
                        face_up: None,
                    },
                );
                events.push(json!({
                    "type": "card-moved",
                    "playerId": active_player.as_str(),
                    "cardInstanceId": iid,
                    "cardNumber": cn,
                    "from": "deck",
                    "to": "life",
                    "position": "top",
                }));
            }
        }
    }
    ending.end_of_turn_don_equalize = None;
    ending.play_discount = None;

    clear_expired_negations(state);
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get_mut(pid);
        p.leader_power_modifiers.retain(|m| m.expires_at_turn > turn);
        p.leader_base_powers =
            without_base_power_setters(p.leader_base_powers.take(), |s| s.expires_at_turn <= turn);
        for card in &mut p.board {
            card.base_power_overrides = without_base_power_setters(
                card.base_power_overrides.take(),
                |s| s.expires_at_turn <= turn,
            );
            card.power_modifiers
                .get_or_insert_with(Vec::new)
                .retain(|m| m.expires_at_turn > turn);
            card.cost_modifiers
                .get_or_insert_with(Vec::new)
                .retain(|m| m.expires_at_turn > turn);
        }
    }

    let decked: Vec<PlayerId> = [PlayerId::P1, PlayerId::P2]
        .into_iter()
        .filter(|&pid| {
            let p = state.players.get(pid);
            (p.deck.is_empty() || p.deck_emptied_on_turn == Some(turn))
                && survives_empty_deck(state, pid, db)
        })
        .collect();
    if !decked.is_empty() {
        let loser = if decked.contains(&active_player) {
            active_player
        } else {
            decked[0]
        };
        let winner = loser.opponent();
        state.phase = Phase::Finished;
        state.winner = Some(winner);
        state.result_reason = Some(crate::model::GameResultReason::DeckExhaustion);
        events.push(json!({
            "type": "game-ended",
            "winner": winner.as_str(),
            "reason": "deck-exhaustion",
        }));
        return;
    }

    if end_on_time_if_due(state, events) {
        return;
    }

    let ending = state.players.get_mut(active_player);
    let extra = ending.extra_turns.unwrap_or(0);
    let next_player = if extra > 0 {
        active_player
    } else {
        active_player.opponent()
    };
    if extra > 0 {
        ending.extra_turns = if extra == 1 { None } else { Some(extra - 1) };
    }
    state.active_player = next_player;
    state.turn_player_id = next_player;
    state.turn += 1;
    prune_once_per_turn(state);
    events.push(json!({
        "type": "turn-ended",
        "playerId": active_player.as_str(),
        "nextPlayerId": next_player.as_str(),
    }));
    call_time_if_due(state, events);
    if ask_start_of_turn(state, next_player, events, db) {
        return;
    }
    let draw_events = draw_for_turn(state, next_player, db);
    events.extend(draw_events);
}

fn pay_don_equalize(state: &mut GameState, player_id: PlayerId, events: &mut Vec<Value>, db: &CardDb) -> bool {
    let turn = state.turn;
    let owed: Vec<_> = state
        .players
        .get_mut(player_id)
        .end_of_turn_don_equalize
        .take()
        .unwrap_or_default()
        .into_iter()
        .filter(|b| b.turn == turn)
        .collect();
    let mut signals = Vec::new();
    for booking in owed {
        let excess = field_don_count(state, player_id) as i64
            - field_don_count(state, player_id.opponent()) as i64;
        if excess <= 0 {
            continue;
        }
        let returned = return_don_to_deck(
            state,
            player_id,
            excess as usize,
            &booking.source_card_number,
            &booking.source_instance_id,
            events,
            false,
            db,
        );
        if returned > 0 {
            signals.push(MechanicSignal::DonReturned {
                player_id,
                count: returned as i64,
            });
        }
    }
    if signals.is_empty() {
        return false;
    }
    let dispatched = dispatch_mechanic_signals(state, &signals, db);
    events.extend(dispatched.events);
    if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
        state.pending_effect = Some(mechanic_pending_effect(
            &inv,
            choice,
            dispatched.continuations,
            true,
            None,
        ));
        return true;
    }
    false
}

pub fn end_turn(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) {
    let player_id = state.turn_player_id;
    state.active_player = player_id;
    if pay_don_equalize(state, player_id, events, db) {
        return;
    }
    if let Some(bookings) = state.end_of_turn_don_activation.take() {
        for booking in bookings {
            if booking.turn != state.turn || booking.player_id != player_id {
                continue;
            }
            let p = state.players.get_mut(booking.player_id);
            let take = (booking.count.max(0) as usize).min(p.rested_don.len());
            let moved: Vec<String> = p.rested_don.drain(0..take).collect();
            p.active_don.extend(moved);
        }
    }
    let booked_opt = {
        let p = state.players.get_mut(player_id);
        let turn = state.turn;
        let pos = p
            .end_of_turn_programs
            .as_ref()
            .and_then(|list| list.iter().position(|b| b.turn == turn));
        pos.map(|idx| p.end_of_turn_programs.as_mut().unwrap().remove(idx))
    };
    if let Some(booked) = booked_opt {
        let on_field: HashSet<String> = state
            .players
            .get(player_id)
            .board
            .iter()
            .map(|c| c.instance_id.clone())
            .collect();
        let bindings: BTreeMap<String, Vec<String>> = booked
            .bindings
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| (k, v.into_iter().filter(|id| on_field.contains(id)).collect()))
            .collect();
        let prog = MechanicProgram {
            effect: booked.effect,
            runs_on_play: None,
        };
        let result = run_end_of_turn_program(state, player_id, booked.source, &prog, db, bindings);
        events.extend(result.events);
        if let Some(pending) = result.pending {
            let pid = pending.player_id();
            state.pending_effect = Some(pending);
            state.active_player = pid;
            return;
        }
        end_turn(state, events, db);
        return;
    }

    let mut end_of_turn_sources: Vec<CardInstance> = Vec::new();
    {
        let p = state.players.get(player_id);
        end_of_turn_sources.push(CardInstance {
            instance_id: format!("{}-leader", player_id.as_str()),
            card_number: p.leader_card_number.clone(),
            face_up: None,
        });
        for c in &p.board {
            end_of_turn_sources.push(CardInstance {
                instance_id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
                face_up: c.face_up,
            });
        }
        if let Some(ref st) = p.stage {
            end_of_turn_sources.push(CardInstance {
                instance_id: st.instance_id.clone(),
                card_number: st.card_number.clone(),
                face_up: st.face_up,
            });
        }
    }

    let unresolved: Vec<CardInstance> = end_of_turn_sources
        .iter()
        .filter(|card| {
            db.on_end_of_your_turn.contains_key(&card.card_number)
                && !effects_negated(state, &card.instance_id, db)
                && !state
                    .once_per_turn
                    .iter()
                    .any(|k| k == &format!("{}:{}:end-of-turn", state.turn, card.instance_id))
        })
        .cloned()
        .collect();
    let distinct_unresolved: HashSet<&str> = unresolved.iter().map(|c| c.card_number.as_str()).collect();
    if distinct_unresolved.len() >= 2 {
        let invs: Vec<MechanicInvocation> = unresolved
            .iter()
            .map(|card| {
                let prog = db.on_end_of_your_turn.get(&card.card_number).unwrap();
                let snap = crate::card_mechanics::source_snapshot_for(state, player_id, &card.instance_id);
                MechanicInvocation {
                    context: MechanicContext {
                        source_player_id: player_id,
                        source: card.clone(),
                        via_trigger: None,
                        source_snapshot: snap,
                    },
                    program: MechanicProgram {
                        effect: MechanicEffect::Sequence {
                            effects: vec![
                                MechanicEffect::SpendOncePerTurn {
                                    key: format!("{}:{}:end-of-turn", state.turn, card.instance_id),
                                },
                                prog.effect.clone(),
                            ],
                        },
                        runs_on_play: prog.runs_on_play,
                    },
                    bindings: None,
                    automatic: None,
                    declinable: None,
                    order_group: None,
                    on_field: None,
                    during_effect: None,
                    answers_own_exit: None,
                }
            })
            .collect();
        let ordered = order_simultaneous(state, invs);
        let dispatched = dispatch_mechanic_invocations(state, ordered, db);
        events.extend(dispatched.events);
        if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
            let pending = mechanic_pending_effect(&inv, choice, dispatched.continuations, true, None);
            let pid = pending.player_id();
            state.pending_effect = Some(pending);
            state.active_player = pid;
            return;
        }
    }

    for card in end_of_turn_sources {
        let key = format!("{}:{}:end-of-turn", state.turn, card.instance_id);
        if !db.on_end_of_your_turn.contains_key(&card.card_number)
            || state.once_per_turn.iter().any(|k| k == &key)
        {
            continue;
        }
        let result = create_on_end_of_your_turn_result(state, player_id, card, db);
        state.once_per_turn.push(key);
        if let Some(pending) = result.pending {
            let pid = pending.player_id();
            state.pending_effect = Some(pending);
            state.active_player = pid;
            events.extend(result.events);
            return;
        }
        events.extend(result.events);
    }
    complete_end_turn(state, events, db);
}

pub fn offer_don_return_choice(state: &mut GameState) {
    let Some(record) = state.don_return.take() else {
        return;
    };
    if state.phase == Phase::Finished {
        return;
    }
    let on_field = field_don_ids(state, record.player_id);
    let all_in = on_field
        .iter()
        .all(|don| record.on_field_at_payment.iter().any(|a| a == don));
    let on_field_at_payment = if all_in {
        None
    } else {
        Some(record.on_field_at_payment)
    };
    if !don_return_has_choice(
        state,
        record.player_id,
        &record.origins,
        on_field_at_payment.as_deref(),
    ) {
        return;
    }
    let displaced = state.pending_effect.take().map(Box::new);
    state.pending_effect = Some(PendingEffect::ReturnDon {
        player_id: record.player_id,
        source_card_number: record.source_card_number,
        source_instance_id: record.source_instance_id,
        origins: record.origins,
        on_field_at_payment,
        resume_phase: state.phase,
        resume_player_id: state.active_player,
        displaced,
    });
    state.active_player = record.player_id;
}
