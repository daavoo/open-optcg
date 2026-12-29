use crate::battle::{apply_attack, apply_block, apply_counter, battle_attack_power, clear_battle_scoped_power, resolve_battle};
use crate::card_db::CardDb;
use crate::don::{attach_don, field_don_count};
use crate::mechanic_dsl::{Keyword, PlayerId};
use crate::model::{BoardCard, CardInstance, GameState, MulliganDecision, Phase, StageCard};
use crate::rng::shuffle;
use crate::static_dsl::CardCategory;
use crate::static_eval::{
    attack_banned_by_own_text, characters_arrive_rested, current_power, hand_counter_power,
    has_keyword, play_cost_from_hand, survives_empty_deck, taunt_target_ids,
};
use crate::turn::end_turn;
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    GameFinished,
    StaleAction,
    IllegalAction(String),
}

fn counter_shortfall(attack_power: i64, defense_power: i64) -> i64 {
    (attack_power - defense_power + 1).max(0)
}

fn is_unblockable_attack(state: &GameState, db: &CardDb) -> bool {
    let Some(ref attack) = state.active_attack else {
        return false;
    };
    if attack.blockers_disabled.unwrap_or(false) {
        return true;
    }
    let attacker_p = state.players.get(attack.attacker_player_id);
    if attack.attacker_instance_id == format!("{}-leader", attack.attacker_player_id.as_str()) {
        return attacker_p
            .leader_unblockable_until_turn
            .is_some_and(|t| t >= state.turn);
    }
    attacker_p
        .board
        .iter()
        .find(|c| c.instance_id == attack.attacker_instance_id)
        .is_some_and(|c| has_keyword(state, attack.attacker_player_id, c, Keyword::Unblockable, db))
}

fn can_attack(state: &GameState, player_id: PlayerId, card: &BoardCard, db: &CardDb) -> bool {
    if card.rested {
        return false;
    }
    if card.cannot_attack_until_turn.is_some_and(|t| t >= state.turn) {
        return false;
    }
    if attack_banned_by_own_text(state, player_id, card, db) {
        return false;
    }
    let def = db.require(&card.card_number);
    if def.rules.cannot_attack {
        return false;
    }
    let fresh = card.played_turn == Some(state.turn);
    if fresh {
        let rush = has_keyword(state, player_id, card, Keyword::Rush, db);
        let rush_char = has_keyword(state, player_id, card, Keyword::RushCharacter, db);
        if !rush && !rush_char {
            return false;
        }
    }
    state.turn > 1
}

fn main_action_ids(state: &GameState, player_id: PlayerId, db: &CardDb) -> Vec<String> {
    let rev = state.revision;
    let player = state.players.get(player_id);
    let mut ids = Vec::new();

    // Hand plays and Event activations (in hand order to match TS mainActions).
    let board_full = player.board.len() >= 5;
    let chars_barred = player
        .cannot_play_characters_until_turn
        .is_some_and(|t| t >= state.turn);
    let chars_min_cost = player.cannot_play_characters_min_cost;
    for (hand_index, card) in player.hand.iter().enumerate() {
        let def = db.require(&card.card_number);
        match def.category {
            CardCategory::Character => {
                if chars_barred {
                    continue;
                }
                let printed = def.cost.unwrap_or(0);
                if chars_min_cost.is_some_and(|min| printed >= min) {
                    continue;
                }
                let cost = play_cost_from_hand(state, player_id, &card.card_number, printed, db);
                if (player.active_don.len() as i64) < cost {
                    continue;
                }
                if board_full && player.board.is_empty() {
                    continue;
                }
                ids.push(format!("r{rev}:play:{hand_index}:{}", card.instance_id));
            }
            CardCategory::Stage => {
                let printed = def.cost.unwrap_or(0);
                let cost = play_cost_from_hand(state, player_id, &card.card_number, printed, db);
                if (player.active_don.len() as i64) >= cost {
                    ids.push(format!("r{rev}:play:{hand_index}:{}", card.instance_id));
                }
            }
            CardCategory::Event => {
                if let Some(ev) = db.event_main.get(&card.card_number) {
                    let cost = play_cost_from_hand(state, player_id, &card.card_number, ev.cost, db);
                    if (player.active_don.len() as i64) >= cost
                        && field_don_count(state, player_id) as i64 >= ev.don_minus.unwrap_or(0)
                        && player.active_don.len() as i64 >= cost + ev.rest_don.unwrap_or(0)
                        && (player.hand.len() as i64 - 1) >= ev.trash_from_hand.unwrap_or(0)
                    {
                        ids.push(format!("r{rev}:activate:mechanic-event:{}", card.instance_id));
                    }
                }
            }
            CardCategory::Leader => {}
        }
    }

    // Activate Main (board + stage + leader).
    for card in &player.board {
        if db.activate_main.contains_key(&card.card_number) {
            ids.push(format!("r{rev}:activate:mechanic-main:{}", card.instance_id));
        }
    }

    // Attach DON!!
    if !player.active_don.is_empty() {
        ids.push(format!("r{rev}:attach:{}-leader", player_id.as_str()));
        for card in &player.board {
            ids.push(format!("r{rev}:attach:{}", card.instance_id));
        }
    }

    // Attacks (turn > 2 for p1 / turn > 1 for p2, matching TS turn rule: state.turn <= 2 cannot attack).
    if state.turn > 2 {
        let defender_id = player_id.opponent();
        let defender = state.players.get(defender_id);
        let taunts = taunt_target_ids(state, defender_id, db);
        let leader_id = format!("{}-leader", player_id.as_str());
        let def_leader_id = format!("{}-leader", defender_id.as_str());
        if !player.leader_rested
            && player
                .leader_cannot_attack_until_turn
                .is_none_or(|t| t < state.turn)
        {
            if !taunts.is_empty() {
                for card in &defender.board {
                    if taunts.contains(&card.instance_id) && card.rested {
                        ids.push(format!("r{rev}:attack:{leader_id}:{}", card.instance_id));
                    }
                }
            } else {
                if player
                    .cannot_attack_leaders_until_turn
                    .is_none_or(|t| t < state.turn)
                {
                    ids.push(format!("r{rev}:attack:{leader_id}:{def_leader_id}"));
                }
                for card in &defender.board {
                    if card.rested {
                        ids.push(format!("r{rev}:attack:{leader_id}:{}", card.instance_id));
                    }
                }
            }
        }
        for attacker in &player.board {
            if !can_attack(state, player_id, attacker, db) {
                continue;
            }
            if !taunts.is_empty() {
                for target in &defender.board {
                    if taunts.contains(&target.instance_id) && target.rested {
                        ids.push(format!(
                            "r{rev}:attack:{}:{}",
                            attacker.instance_id, target.instance_id
                        ));
                    }
                }
            } else {
                let rush_only = attacker.played_turn == Some(state.turn)
                    && !has_keyword(state, player_id, attacker, Keyword::Rush, db)
                    && has_keyword(state, player_id, attacker, Keyword::RushCharacter, db);
                if !rush_only
                    && player
                        .cannot_attack_leaders_until_turn
                        .is_none_or(|t| t < state.turn)
                {
                    ids.push(format!(
                        "r{rev}:attack:{}:{def_leader_id}",
                        attacker.instance_id
                    ));
                }
                for target in &defender.board {
                    if target.rested {
                        ids.push(format!(
                            "r{rev}:attack:{}:{}",
                            attacker.instance_id, target.instance_id
                        ));
                    }
                }
            }
        }
    }

    ids.push(format!("r{rev}:pass"));
    ids
}

fn block_action_ids(state: &GameState, player_id: PlayerId, db: &CardDb) -> Vec<String> {
    let rev = state.revision;
    if is_unblockable_attack(state, db) {
        return vec![format!("r{rev}:pass-block")];
    }
    let player = state.players.get(player_id);
    let mut ids = Vec::new();
    if !player.leader_rested
        && player
            .leader_blocker_until_turn
            .is_some_and(|t| t >= state.turn)
    {
        ids.push(format!("r{rev}:block:{}-leader", player_id.as_str()));
    }
    for card in &player.board {
        if !card.rested
            && card
                .blocker_disabled_until_turn
                .is_none_or(|t| t < state.turn)
            && has_keyword(state, player_id, card, Keyword::Blocker, db)
        {
            ids.push(format!("r{rev}:block:{}", card.instance_id));
        }
    }
    ids.push(format!("r{rev}:pass-block"));
    ids
}

fn counter_action_ids(state: &GameState, player_id: PlayerId, db: &CardDb) -> Vec<String> {
    let rev = state.revision;
    let player = state.players.get(player_id);
    let attack_power = battle_attack_power(state, db);
    let current_defense = state.active_attack.as_ref().map_or(0, |attack| {
        current_power(state, player_id, &attack.target_instance_id, false, db)
            + attack.counter_power
    });
    let already_safe = counter_shortfall(attack_power, current_defense) == 0;
    let mut ids = Vec::new();
    if !already_safe {
        for card in &player.hand {
            let total = db.require(&card.card_number).counter.unwrap_or(0)
                + hand_counter_power(state, player_id, &card.card_number, db);
            if total > 0 {
                ids.push(format!("r{rev}:counter:{}", card.instance_id));
            }
        }
    }
    ids.push(format!("r{rev}:pass-counter"));
    ids
}

pub fn legal_action_ids(state: &GameState, db: &CardDb, player_id: PlayerId) -> Vec<String> {
    if state.phase == Phase::Finished || player_id != state.active_player {
        return Vec::new();
    }
    let rev = state.revision;
    match state.phase {
        Phase::Mulligan => vec![
            format!("r{rev}:mulligan:keep"),
            format!("r{rev}:mulligan:mulligan"),
        ],
        Phase::Block => block_action_ids(state, player_id, db),
        Phase::Counter => counter_action_ids(state, player_id, db),
        Phase::Trigger => vec![
            format!("r{rev}:trigger:activate"),
            format!("r{rev}:trigger:skip"),
        ],
        Phase::Main => main_action_ids(state, player_id, db),
        Phase::Finished => Vec::new(),
    }
}

pub fn apply_action_id(
    state: &mut GameState,
    db: &CardDb,
    action_id: &str,
) -> Result<Vec<Value>, EngineError> {
    if state.phase == Phase::Finished {
        return Err(EngineError::GameFinished);
    }
    let prefix = format!("r{}:", state.revision);
    let body = action_id
        .strip_prefix(&prefix)
        .ok_or(EngineError::StaleAction)?;
    let legal = legal_action_ids(state, db, state.active_player);
    if !legal.iter().any(|id| id == action_id) {
        return Err(EngineError::IllegalAction(action_id.to_string()));
    }

    let active_player = state.active_player;
    let mut events: Vec<Value> = Vec::new();

    if let Some(decision) = body.strip_prefix("mulligan:") {
        let m = if decision == "mulligan" {
            MulliganDecision::Mulligan
        } else {
            MulliganDecision::Keep
        };
        let player = state.players.get_mut(active_player);
        player.mulligan_decision = m;
        if m == MulliganDecision::Mulligan {
            let mut combined = Vec::with_capacity(player.hand.len() + player.deck.len());
            combined.append(&mut player.hand);
            combined.append(&mut player.deck);
            let (reshuffled, next_rng) = shuffle(&combined, state.rng_state);
            state.rng_state = next_rng;
            let player = state.players.get_mut(active_player);
            player.hand = reshuffled[..reshuffled.len().min(5)].to_vec();
            player.deck = if reshuffled.len() > 5 {
                reshuffled[5..].to_vec()
            } else {
                Vec::new()
            };
        }
        events.push(json!({
            "type": "mulligan-decided",
            "playerId": active_player.as_str(),
            "decision": decision,
        }));
        let next_player = active_player.opponent();
        if state.players.get(next_player).mulligan_decision == MulliganDecision::Pending {
            state.active_player = next_player;
        } else {
            for pid in [PlayerId::P1, PlayerId::P2] {
                let life_count = db
                    .require(&state.players.get(pid).leader_card_number)
                    .cost
                    .unwrap_or(0)
                    .max(0) as usize;
                let p = state.players.get_mut(pid);
                let take = life_count.min(p.deck.len());
                let mut dealt: Vec<CardInstance> = p.deck.drain(0..take).collect();
                dealt.reverse();
                p.life.extend(dealt);
            }
            state.phase = Phase::Main;
            state.active_player = next_player;
            events.push(json!({
                "type": "setup-complete",
                "activePlayer": next_player.as_str(),
            }));
        }
    } else if let Some(target) = body.strip_prefix("attach:") {
        let player = state.players.get_mut(active_player);
        let don = vec![player.active_don.remove(0)];
        attach_don(state, active_player, target, don);
        events.push(json!({
            "type": "don-attached",
            "playerId": active_player.as_str(),
            "targetInstanceId": target,
            "count": 1,
        }));
    } else if body == "pass" {
        end_turn(state, &mut events, db);
    } else if body == "pass-block" {
        state.phase = Phase::Counter;
    } else if body == "pass-counter" {
        resolve_battle(state, &mut events, db);
    } else if let Some(rest) = body.strip_prefix("attack:") {
        let (attacker, target) = rest
            .split_once(':')
            .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        apply_attack(state, &mut events, active_player, attacker, target, db);
    } else if let Some(blocker) = body.strip_prefix("block:") {
        apply_block(state, &mut events, active_player, blocker);
    } else if let Some(card_id) = body.strip_prefix("counter:") {
        apply_counter(state, &mut events, active_player, card_id, db)
            .map_err(EngineError::IllegalAction)?;
    } else if let Some(rest) = body.strip_prefix("play:") {
        let (_cost_str, card_id) = rest
            .split_once(':')
            .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        let idx = state
            .players
            .get(active_player)
            .hand
            .iter()
            .position(|c| c.instance_id == card_id)
            .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        let card = state.players.get_mut(active_player).hand.remove(idx);
        let def = db.require(&card.card_number);
        let printed_cost = def.cost.unwrap_or(0);
        let cost = play_cost_from_hand(state, active_player, &card.card_number, printed_cost, db)
            .max(0) as usize;
        let player = state.players.get_mut(active_player);
        let paid: Vec<String> = player.active_don.drain(0..cost.min(player.active_don.len())).collect();
        player.rested_don.extend(paid);
        if def.category == CardCategory::Stage {
            if let Some(old_stage) = player.stage.take() {
                player.trash.push(CardInstance {
                    instance_id: old_stage.instance_id,
                    card_number: old_stage.card_number,
                    face_up: None,
                });
            }
            player.stage = Some(StageCard {
                instance_id: card.instance_id.clone(),
                card_number: card.card_number.clone(),
                face_up: card.face_up,
                rested: false,
            });
            events.push(json!({
                "type": "stage-played",
                "playerId": active_player.as_str(),
                "cardInstanceId": card.instance_id,
                "cardNumber": card.card_number,
            }));
        } else {
            let rested = characters_arrive_rested(state, active_player, db);
            let turn = state.turn;
            state.players.get_mut(active_player).board.push(BoardCard {
                instance_id: card.instance_id.clone(),
                card_number: card.card_number.clone(),
                face_up: None,
                rested,
                played_turn: Some(turn),
                attached_don: Some(Vec::new()),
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
                base_power_overrides: None,
                battle_ko_immune_until_turn: None,
                blocker_disabled_until_turn: None,
                double_attack_until_turn: None,
                rush_character_until_turn: None,
                granted_attributes: None,
                remembered_target: None,
            });
            events.push(json!({
                "type": "card-played",
                "playerId": active_player.as_str(),
                "cardInstanceId": card.instance_id,
                "cardNumber": card.card_number,
            }));
        }
    } else {
        return Err(EngineError::IllegalAction(action_id.to_string()));
    }

    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if p.deck.is_empty() && survives_empty_deck(state, pid, db) {
            state.players.get_mut(pid).deck_emptied_on_turn = Some(state.turn);
        }
    }
    clear_battle_scoped_power(state);
    state.revision += 1;
    state.events.extend(events.iter().cloned());
    state.event_sequence = state.events.len() as u32;
    Ok(events)
}
