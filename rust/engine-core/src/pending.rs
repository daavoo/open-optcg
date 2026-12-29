use crate::base_power::without_base_power_setters;
use crate::card_db::CardDb;
use crate::card_mechanics::get_trigger_mechanic_program;
use crate::life::{bank_damaged_life_card, deal_damage};
use crate::mechanic_dsl::PlayerId;
use crate::model::{CardInstance, GameState, PendingEffectResume, PendingTrigger, Phase};
use crate::static_eval::face_up_life_banks_to_deck;
use serde_json::{json, Value};

pub fn opens_trigger_window(state: &GameState, player_id: PlayerId, card: &CardInstance, db: &CardDb) -> bool {
    if card.face_up == Some(true) && face_up_life_banks_to_deck(state, player_id, db) {
        return false;
    }
    get_trigger_mechanic_program(&card.card_number, db).is_some()
}

pub fn settle_double_attack_damage(state: &mut GameState, events: &mut Vec<Value>) {
    let Some(owed) = state.pending_battle_damage.clone() else {
        return;
    };
    if state.phase == Phase::Finished || state.phase == Phase::Trigger {
        return;
    }
    if state.pending_trigger.is_some() || state.pending_effect.is_some() || state.active_attack.is_some() {
        return;
    }
    if state.players.get(owed.player_id).life.is_empty() {
        state.pending_battle_damage = None;
        return;
    }
    if owed.remaining > 1 {
        state.pending_battle_damage = Some(crate::model::PendingBattleDamage {
            player_id: owed.player_id,
            remaining: owed.remaining - 1,
            banish: owed.banish,
        });
    } else {
        state.pending_battle_damage = None;
    }
    events.extend(deal_damage(state, owed.player_id, owed.banish == Some(true)));
}

pub fn settle_effect_damage(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) {
    let from_effect = state
        .pending_trigger
        .as_ref()
        .is_some_and(|t| t.from_effect == Some(true));
    if !from_effect || state.pending_effect.is_some() {
        return;
    }
    let trigger = state.pending_trigger.clone().unwrap();
    let interrupted = match state.phase {
        Phase::Block => Phase::Block,
        Phase::Counter => Phase::Counter,
        _ => Phase::Main,
    };
    if state.phase != Phase::Finished && opens_trigger_window(state, trigger.player_id, &trigger.card, db) {
        let mut ev = json!({
            "type": "card-revealed",
            "playerId": trigger.player_id.as_str(),
            "cardNumber": trigger.card.card_number,
            "sourceCardNumber": trigger.card.card_number,
        });
        if trigger.card.face_up != Some(true) {
            ev["visibleTo"] = json!(trigger.player_id.as_str());
        }
        events.push(ev);
        state.pending_trigger = Some(PendingTrigger {
            player_id: trigger.player_id,
            card: trigger.card,
            resume: Some(PendingEffectResume {
                phase: interrupted,
                player_id: state.active_player,
            }),
            from_effect: None,
        });
        state.phase = Phase::Trigger;
        state.active_player = trigger.player_id;
        return;
    }
    state.pending_trigger = None;
    events.extend(bank_damaged_life_card(state, trigger.player_id, trigger.card, db));
}

pub fn resume_after_trigger(state: &mut GameState) {
    let resume = state.pending_trigger.as_ref().and_then(|t| t.resume.clone());
    let Some(res) = resume else {
        resume_main_after_battle(state);
        return;
    };
    state.pending_trigger = None;
    if state.phase == Phase::Finished {
        return;
    }
    state.phase = res.phase;
    state.active_player = res.player_id;
}

pub fn hand_over_pending_effect(state: &mut GameState) {
    let Some(ref pending) = state.pending_effect else {
        return;
    };
    let pid = pending.player_id();
    if pid == state.active_player {
        return;
    }
    if state.pending_effect_resume.is_none() {
        let phase = match state.phase {
            Phase::Block => Phase::Block,
            Phase::Counter => Phase::Counter,
            _ => Phase::Main,
        };
        state.pending_effect_resume = Some(PendingEffectResume {
            phase,
            player_id: state.active_player,
        });
    }
    state.active_player = pid;
}

pub fn clear_battle_scoped_base_power(state: &mut GameState) {
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get_mut(pid);
        p.leader_base_powers = without_base_power_setters(p.leader_base_powers.take(), |s| {
            s.battle_scoped.unwrap_or(false)
        });
        for card in &mut p.board {
            card.base_power_overrides = without_base_power_setters(
                card.base_power_overrides.take(),
                |s| s.battle_scoped.unwrap_or(false),
            );
        }
    }
}

pub fn resume_main_after_battle(state: &mut GameState) {
    let attacker_player_id = state.active_attack.as_ref().map(|a| a.attacker_player_id);
    clear_battle_scoped_base_power(state);
    state.active_attack = None;
    if state
        .pending_trigger
        .as_ref()
        .is_none_or(|t| t.from_effect != Some(true))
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
        for card in &mut p.board {
            if let Some(ref mut mods) = card.power_modifiers {
                if mods.iter().any(|m| m.battle_scoped.unwrap_or(false)) {
                    mods.retain(|m| !m.battle_scoped.unwrap_or(false));
                }
            }
        }
    }
}
