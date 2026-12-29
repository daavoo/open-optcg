use crate::base_power::without_base_power_setters;
use crate::card_db::CardDb;
use crate::mechanic_dsl::{Keyword, PlayerId};
use crate::model::{ActiveAttack, CardInstance, GameState, PendingTrigger, Phase};
use crate::static_eval::{
    current_power, face_up_life_banks_to_deck, hand_counter_power, has_keyword,
    survives_battle_ko, StaticBattleKoAttacker,
};
use serde_json::{json, Value};

pub fn battle_attack_power(state: &GameState, db: &CardDb) -> i64 {
    let Some(ref attack) = state.active_attack else {
        return 0;
    };
    let attacker_is_leader =
        attack.attacker_instance_id == format!("{}-leader", attack.attacker_player_id.as_str());
    let on_field = attacker_is_leader
        || state
            .players
            .get(attack.attacker_player_id)
            .board
            .iter()
            .any(|c| c.instance_id == attack.attacker_instance_id);
    if !on_field {
        return attack.battle_attack_bonus;
    }
    current_power(
        state,
        attack.attacker_player_id,
        &attack.attacker_instance_id,
        true,
        db,
    ) + attack.battle_attack_bonus
}

fn attacking_card_number(state: &GameState, attack: &ActiveAttack) -> String {
    if attack.attacker_instance_id == format!("{}-leader", attack.attacker_player_id.as_str()) {
        return state
            .players
            .get(attack.attacker_player_id)
            .leader_card_number
            .clone();
    }
    state
        .players
        .get(attack.attacker_player_id)
        .board
        .iter()
        .find(|c| c.instance_id == attack.attacker_instance_id)
        .map(|c| c.card_number.clone())
        .unwrap_or_default()
}

pub fn clear_battle_scoped_power(state: &mut GameState) {
    if state.active_attack.is_some() {
        return;
    }
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get_mut(pid);
        if p.leader_power_modifiers
            .iter()
            .any(|m| m.battle_scoped.unwrap_or(false))
        {
            p.leader_power_modifiers
                .retain(|m| !m.battle_scoped.unwrap_or(false));
        }
        p.leader_base_powers = without_base_power_setters(p.leader_base_powers.take(), |s| {
            s.battle_scoped.unwrap_or(false)
        });
        for card in &mut p.board {
            if let Some(ref mut mods) = card.power_modifiers {
                if mods.iter().any(|m| m.battle_scoped.unwrap_or(false)) {
                    mods.retain(|m| !m.battle_scoped.unwrap_or(false));
                }
            }
            card.base_power_overrides = without_base_power_setters(
                card.base_power_overrides.take(),
                |s| s.battle_scoped.unwrap_or(false),
            );
        }
    }
}

pub fn resume_main_after_battle(state: &mut GameState) {
    let attacker_player_id = state.active_attack.as_ref().map(|a| a.attacker_player_id);
    state.active_attack = None;
    clear_battle_scoped_power(state);
    if state
        .pending_trigger
        .as_ref()
        .is_none_or(|t| !t.from_effect.unwrap_or(false))
    {
        state.pending_trigger = None;
    }
    if state.phase != Phase::Finished {
        if let Some(pid) = attacker_player_id {
            state.phase = Phase::Main;
            state.active_player = pid;
        }
    }
}

fn bank_damaged_life_card(
    state: &mut GameState,
    player_id: PlayerId,
    card: CardInstance,
    db: &CardDb,
) -> Vec<Value> {
    let face_up = card.face_up.unwrap_or(false);
    let to_deck = face_up && face_up_life_banks_to_deck(state, player_id, db);
    let landed = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: None,
    };
    if to_deck {
        state.players.get_mut(player_id).deck.push(landed);
    } else {
        state.players.get_mut(player_id).hand.push(landed);
    }
    let mut ev = json!({
        "type": "card-moved",
        "playerId": player_id.as_str(),
        "cardInstanceId": card.instance_id,
        "cardNumber": card.card_number,
        "from": "life",
        "to": if to_deck { "deck" } else { "hand" },
        "position": if to_deck { "bottom" } else { "top" },
    });
    if !face_up && !to_deck {
        ev["identityVisibleTo"] = json!(player_id.as_str());
    }
    vec![ev]
}

pub fn apply_attack(
    state: &mut GameState,
    events: &mut Vec<Value>,
    active_player: PlayerId,
    attacker_instance_id: &str,
    target_instance_id: &str,
    db: &CardDb,
) {
    let defender_id = active_player.opponent();
    let leader_id = format!("{}-leader", active_player.as_str());
    if attacker_instance_id == leader_id {
        state.players.get_mut(active_player).leader_rested = true;
    } else if let Some(card) = state
        .players
        .get_mut(active_player)
        .board
        .iter_mut()
        .find(|c| c.instance_id == attacker_instance_id)
    {
        card.rested = true;
    }
    let def_leader_don = state.players.get(defender_id).leader_attached_don.len();
    state.active_attack = Some(ActiveAttack {
        attacker_player_id: active_player,
        defender_player_id: defender_id,
        attacker_instance_id: attacker_instance_id.to_string(),
        target_instance_id: target_instance_id.to_string(),
        battle_attack_bonus: 0,
        counter_power: 0,
        blockers_disabled: None,
        defender_leader_don_at_declaration: Some(def_leader_don),
        ko_replacement_offered: None,
        damage_replacement_offered: None,
        on_opponent_attack_offered: None,
        leader_watcher_offered: None,
    });
    let power = battle_attack_power(state, db);
    events.push(json!({
        "type": "attack-declared",
        "playerId": active_player.as_str(),
        "attackerInstanceId": attacker_instance_id,
        "targetInstanceId": target_instance_id,
        "power": power,
    }));
    state.phase = Phase::Block;
    state.active_player = defender_id;
}

pub fn apply_block(
    state: &mut GameState,
    events: &mut Vec<Value>,
    active_player: PlayerId,
    blocker_instance_id: &str,
) {
    let leader_id = format!("{}-leader", active_player.as_str());
    if blocker_instance_id == leader_id {
        state.players.get_mut(active_player).leader_rested = true;
    } else if let Some(blocker) = state
        .players
        .get_mut(active_player)
        .board
        .iter_mut()
        .find(|c| c.instance_id == blocker_instance_id)
    {
        blocker.rested = true;
    }
    if let Some(ref mut attack) = state.active_attack {
        attack.target_instance_id = blocker_instance_id.to_string();
        attack.counter_power = 0;
    }
    state.phase = Phase::Counter;
    events.push(json!({
        "type": "attack-blocked",
        "playerId": active_player.as_str(),
        "blockerInstanceId": blocker_instance_id,
    }));
}

pub fn apply_counter(
    state: &mut GameState,
    events: &mut Vec<Value>,
    active_player: PlayerId,
    card_instance_id: &str,
    db: &CardDb,
) -> Result<(), String> {
    let idx = state
        .players
        .get(active_player)
        .hand
        .iter()
        .position(|c| c.instance_id == card_instance_id)
        .ok_or_else(|| "INVALID_COUNTER".to_string())?;
    let card = state.players.get_mut(active_player).hand.remove(idx);
    let power = db.require(&card.card_number).counter.unwrap_or(0)
        + hand_counter_power(state, active_player, &card.card_number, db);
    let attack = state
        .active_attack
        .as_mut()
        .ok_or_else(|| "INVALID_COUNTER".to_string())?;
    attack.counter_power += power;
    let cn = card.card_number.clone();
    state.players.get_mut(active_player).trash.push(card);
    events.push(json!({
        "type": "counter-used",
        "playerId": active_player.as_str(),
        "cardNumber": cn,
        "power": power,
    }));
    Ok(())
}

pub fn resolve_battle(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) {
    let Some(attack) = state.active_attack.clone() else {
        return;
    };
    let offense = battle_attack_power(state, db);
    let defense = current_power(
        state,
        attack.defender_player_id,
        &attack.target_instance_id,
        false,
        db,
    ) + attack.counter_power;

    if offense < defense {
        events.push(json!({
            "type": "battle-resolved",
            "attackerPlayerId": attack.attacker_player_id.as_str(),
            "defenderPlayerId": attack.defender_player_id.as_str(),
            "targetInstanceId": attack.target_instance_id,
            "attackPower": offense,
            "defensePower": defense,
            "outcome": "defended",
        }));
        resume_main_after_battle(state);
        return;
    }

    let defender_leader_id = format!("{}-leader", attack.defender_player_id.as_str());
    if attack.target_instance_id != defender_leader_id {
        let attacker_cn = attacking_card_number(state, &attack);
        let attacker_is_leader = attack.attacker_instance_id
            == format!("{}-leader", attack.attacker_player_id.as_str());
        let attacker_attrs = db.card_attributes(db.require(&attacker_cn));
        let threatened = state
            .players
            .get(attack.defender_player_id)
            .board
            .iter()
            .find(|c| c.instance_id == attack.target_instance_id)
            .cloned();
        if let Some(ref card) = threatened {
            let attacker = StaticBattleKoAttacker {
                is_leader: attacker_is_leader,
                card_number: &attacker_cn,
                attributes: attacker_attrs,
            };
            if survives_battle_ko(state, attack.defender_player_id, card, &attacker, db) {
                events.push(json!({
                    "type": "battle-resolved",
                    "attackerPlayerId": attack.attacker_player_id.as_str(),
                    "defenderPlayerId": attack.defender_player_id.as_str(),
                    "targetInstanceId": attack.target_instance_id,
                    "attackPower": offense,
                    "defensePower": defense,
                    "outcome": "defended",
                }));
                resume_main_after_battle(state);
                return;
            }
        }
        let defender = state.players.get_mut(attack.defender_player_id);
        let idx = defender
            .board
            .iter()
            .position(|c| c.instance_id == attack.target_instance_id)
            .expect("MISSING_ATTACK_TARGET");
        let target = defender.board.remove(idx);
        if let Some(don) = target.attached_don {
            defender.rested_don.extend(don);
        }
        defender.trash.push(CardInstance {
            instance_id: target.instance_id.clone(),
            card_number: target.card_number.clone(),
            face_up: None,
        });
        let counter = state
            .character_koed_on_turn
            .get_or_insert(crate::model::TurnPlayerCounter { p1: None, p2: None });
        match attack.defender_player_id {
            PlayerId::P1 => counter.p1 = Some(state.turn as i64),
            PlayerId::P2 => counter.p2 = Some(state.turn as i64),
        }
        events.push(json!({
            "type": "battle-resolved",
            "attackerPlayerId": attack.attacker_player_id.as_str(),
            "defenderPlayerId": attack.defender_player_id.as_str(),
            "targetInstanceId": attack.target_instance_id,
            "attackPower": offense,
            "defensePower": defense,
            "outcome": "character-ko",
        }));
        events.push(json!({
            "type": "character-ko",
            "playerId": attack.defender_player_id.as_str(),
            "cardInstanceId": target.instance_id,
            "cardNumber": target.card_number,
            "sourceCardNumber": attacker_cn,
        }));
        resume_main_after_battle(state);
        return;
    }

    let life_opt = {
        let defender = state.players.get_mut(attack.defender_player_id);
        if defender.life.is_empty() {
            None
        } else {
            Some(defender.life.remove(0))
        }
    };
    let Some(life) = life_opt else {
        state.active_attack = None;
        state.phase = Phase::Finished;
        state.winner = Some(attack.attacker_player_id);
        state.result_reason = Some(crate::model::GameResultReason::Life);
        events.push(json!({
            "type": "battle-resolved",
            "attackerPlayerId": attack.attacker_player_id.as_str(),
            "defenderPlayerId": attack.defender_player_id.as_str(),
            "targetInstanceId": attack.target_instance_id,
            "attackPower": offense,
            "defensePower": defense,
            "outcome": "game-win",
        }));
        events.push(json!({
            "type": "game-ended",
            "winner": attack.attacker_player_id.as_str(),
            "reason": "life",
        }));
        return;
    };

    let life_remaining = state.players.get(attack.defender_player_id).life.len();
    events.push(json!({
        "type": "battle-resolved",
        "attackerPlayerId": attack.attacker_player_id.as_str(),
        "defenderPlayerId": attack.defender_player_id.as_str(),
        "targetInstanceId": attack.target_instance_id,
        "attackPower": offense,
        "defensePower": defense,
        "outcome": "damage",
    }));
    events.push(json!({
        "type": "damage-taken",
        "playerId": attack.defender_player_id.as_str(),
        "lifeRemaining": life_remaining,
    }));

    let attacker_has_banish = state
        .players
        .get(attack.attacker_player_id)
        .board
        .iter()
        .find(|c| c.instance_id == attack.attacker_instance_id)
        .is_some_and(|c| has_keyword(state, attack.attacker_player_id, c, Keyword::Banish, db));
    if attacker_has_banish {
        state
            .players
            .get_mut(attack.defender_player_id)
            .trash
            .push(CardInstance {
                instance_id: life.instance_id.clone(),
                card_number: life.card_number.clone(),
                face_up: None,
            });
        events.push(json!({
            "type": "card-moved",
            "playerId": attack.defender_player_id.as_str(),
            "cardInstanceId": life.instance_id,
            "cardNumber": life.card_number,
            "from": "life",
            "to": "trash",
        }));
        resume_main_after_battle(state);
        return;
    }

    let trigger_open =
        !(life.face_up.unwrap_or(false) && face_up_life_banks_to_deck(state, attack.defender_player_id, db))
            && db.trigger.contains_key(&life.card_number);
    if trigger_open {
        let mut ev = json!({
            "type": "card-revealed",
            "playerId": attack.defender_player_id.as_str(),
            "cardNumber": life.card_number,
            "sourceCardNumber": life.card_number,
        });
        if !life.face_up.unwrap_or(false) {
            ev["visibleTo"] = json!(attack.defender_player_id.as_str());
        }
        events.push(ev);
        state.pending_trigger = Some(PendingTrigger {
            player_id: attack.defender_player_id,
            card: life,
            resume: None,
            from_effect: None,
        });
        state.phase = Phase::Trigger;
        state.active_player = attack.defender_player_id;
        return;
    }

    let move_events = bank_damaged_life_card(state, attack.defender_player_id, life, db);
    events.extend(move_events);
    resume_main_after_battle(state);
}
