use crate::base_power::without_base_power_setters;
use crate::card_db::CardDb;
use crate::don::field_don_count;
use crate::mechanic_dsl::PlayerId;
use crate::model::{GameState, Phase, PlayerState};
use crate::static_eval::{don_phase_gives_leader_don, refresh_blocked, survives_empty_deck, wins_on_empty_deck};
use serde_json::{json, Value};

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

fn clear_expired_negations(state: &mut GameState) {
    let turn = state.turn;
    if let Some(neg) = state.negated_effects.take() {
        let kept: Vec<_> = neg.into_iter().filter(|e| e.expires_at_turn > turn).collect();
        if !kept.is_empty() {
            state.negated_effects = Some(kept);
        }
    }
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
            crate::don::add_don_from_deck(state, active_player, add_count as usize, false);
        }
    }

    let ending = state.players.get_mut(active_player);
    ending.end_of_turn_card_actions = None;
    ending.end_of_turn_programs = None;
    ending.end_of_turn_life_from_deck = None;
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
            if let Some(ref mut mods) = card.power_modifiers {
                mods.retain(|m| m.expires_at_turn > turn);
            }
            if let Some(ref mut mods) = card.cost_modifiers {
                mods.retain(|m| m.expires_at_turn > turn);
            }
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
    let draw_events = draw_for_turn(state, next_player, db);
    events.extend(draw_events);
}

pub fn end_turn(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) {
    state.active_player = state.turn_player_id;
    complete_end_turn(state, events, db);
}
