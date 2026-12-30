use crate::ability_availability::activate_main_available;
use crate::battle::{
    apply_attack, apply_block, apply_counter, battle_attack_power, end_battle_if_target_left_field,
    offer_attack_reactions, resolve_battle,
};
use crate::card_db::CardDb;
use crate::card_mechanics::{
    apply_mechanic_reactions, dispatch_mechanic_invocations, get_mechanic_signal_invocations,
    get_trigger_mechanic_program, trigger_program_can_act,
};
use crate::don::{attach_don, field_don_count, return_don_to_deck};
use crate::effects::{
    create_on_play_effect, create_trigger_result, drain_pending_continuations,
    get_effect_option_ids, mechanic_pending_effect, place_character, queue_pending_continuations,
    release_damage_reactions, resolve_effect,
};
use crate::life::bank_damaged_life_card;
use crate::mechanic_conditions::{bare_gate_condition, condition_matches, SOURCE_BINDING};
use crate::mechanic_dsl::{Keyword, MechanicContext, MechanicEffect, MechanicInvocation, MechanicProgram, MechanicSignal, PlayerId};
use crate::model::{
    forget_once_per_turn_uses, BoardCard, CardInstance, EventsActivatedOnTurn, GameState,
    MulliganDecision, PendingEffect, PendingEffectResume, Phase, StageCard,
};
use crate::pending::{
    clear_battle_scoped_power, hand_over_pending_effect, resume_after_trigger,
    settle_double_attack_damage, settle_effect_damage,
};
use crate::program_analysis::{counter_event_forecast_power, counter_event_power};
use crate::recorded_shuffle::shuffle_cards;
use crate::static_dsl::CardCategory;
use crate::static_eval::{
    attack_banned_by_own_text, attacks_active_characters, character_effects_switched_off,
    current_power, effects_negated, event_activation_cost, hand_counter_power, has_keyword,
    has_leader_keyword, play_cost_from_hand, spend_play_cost_from_hand, survives_empty_deck,
    taunt_target_ids,
};
use crate::time_limit::note_life_drawn;
use crate::turn::{end_turn, offer_don_return_choice, resume_start_of_turn};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    GameFinished,
    StaleAction,
    IllegalAction(String),
}

fn counter_shortfall(attack_power: i64, defense_power: i64) -> i64 {
    (attack_power - defense_power + 1).max(0)
}

pub fn is_unblockable_attack(state: &GameState, db: &CardDb) -> bool {
    let Some(ref attack) = state.active_attack else {
        return false;
    };
    if attack.blockers_disabled.unwrap_or(false) {
        return true;
    }
    let attacker_p = state.players.get(attack.attacker_player_id);
    if attack.attacker_instance_id == format!("{}-leader", attack.attacker_player_id.as_str()) {
        return has_leader_keyword(state, attack.attacker_player_id, Keyword::Unblockable, db);
    }
    attacker_p
        .board
        .iter()
        .find(|c| c.instance_id == attack.attacker_instance_id)
        .is_some_and(|c| has_keyword(state, attack.attacker_player_id, c, Keyword::Unblockable, db))
}

pub fn can_attack(state: &GameState, player_id: PlayerId, card: &BoardCard, db: &CardDb) -> bool {
    if card.rested {
        return false;
    }
    if card.cannot_attack_until_turn.is_some_and(|t| t >= state.turn) {
        return false;
    }
    if card.cannot_rest_until_turn.is_some_and(|t| t >= state.turn) {
        return false;
    }
    let player = state.players.get(player_id);
    if card.attack_tax_until_turn.is_some_and(|t| t >= state.turn)
        && (player.hand.len() as i64) < card.attack_tax_hand_cards.unwrap_or(0)
    {
        return false;
    }
    if attack_banned_by_own_text(state, player_id, card, db) {
        return false;
    }
    let def = db.require(&card.card_number);
    if def.rules.cannot_attack && !character_effects_switched_off(state, player_id, card, db) {
        return false;
    }
    if def.power.is_none() {
        return false;
    }
    let fresh = card.played_turn.unwrap_or(0) >= state.turn;
    if fresh {
        let rush = card.rush_until_turn.is_some_and(|t| t >= state.turn)
            || has_keyword(state, player_id, card, Keyword::Rush, db);
        let rush_char = card.rush_character_until_turn.is_some_and(|t| t >= state.turn)
            || has_keyword(state, player_id, card, Keyword::RushCharacter, db);
        if !rush && !rush_char {
            return false;
        }
    }
    state.turn > 2
}

pub fn can_leader_attack(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    if state.turn <= 2 {
        return false;
    }
    let player = state.players.get(player_id);
    if db.require(&player.leader_card_number).rules.cannot_attack {
        return false;
    }
    if player
        .leader_cannot_attack_until_turn
        .is_some_and(|t| t >= state.turn)
    {
        return false;
    }
    !player.leader_rested
}

pub fn can_block(state: &GameState, player_id: PlayerId, card: &BoardCard, db: &CardDb) -> bool {
    if card.rested {
        return false;
    }
    if card.cannot_rest_until_turn.is_some_and(|t| t >= state.turn) {
        return false;
    }
    if card
        .blocker_disabled_until_turn
        .is_some_and(|t| t >= state.turn)
    {
        return false;
    }
    if state
        .active_attack
        .as_ref()
        .is_some_and(|a| a.blockers_disabled == Some(true))
    {
        return false;
    }
    card.blocker_until_turn.is_some_and(|t| t >= state.turn)
        || has_keyword(state, player_id, card, Keyword::Blocker, db)
}

pub fn can_leader_block(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    let Some(ref attack) = state.active_attack else {
        return false;
    };
    if attack.defender_player_id != player_id {
        return false;
    }
    if attack.target_instance_id == format!("{}-leader", player_id.as_str()) {
        return false;
    }
    if attack.blockers_disabled == Some(true) {
        return false;
    }
    let player = state.players.get(player_id);
    if player.leader_rested {
        return false;
    }
    has_leader_keyword(state, player_id, Keyword::Blocker, db)
}

fn opted_in(effect: MechanicEffect) -> MechanicEffect {
    match effect {
        MechanicEffect::Optional { effect, chooser } => {
            if chooser.is_none() || chooser == Some(crate::mechanic_dsl::PlayerRefOrEither::Self_) {
                *effect
            } else {
                MechanicEffect::Optional { effect, chooser }
            }
        }
        MechanicEffect::If {
            condition,
            then,
            else_branch,
        } => MechanicEffect::If {
            condition,
            then: Box::new(opted_in(*then)),
            else_branch,
        },
        MechanicEffect::Sequence { mut effects } if !effects.is_empty() => {
            let first = effects.remove(0);
            effects.insert(0, opted_in(first));
            MechanicEffect::Sequence { effects }
        }
        other => other,
    }
}

fn already_opted_in(program: &MechanicProgram) -> MechanicProgram {
    MechanicProgram {
        effect: opted_in(program.effect.clone()),
        runs_on_play: program.runs_on_play,
    }
}

fn main_action_ids(state: &GameState, player_id: PlayerId, db: &CardDb) -> Vec<String> {
    let rev = state.revision;
    let player = state.players.get(player_id);
    let mut raw: Vec<(String, Option<String>)> = Vec::new();

    let cannot_play_from_hand = player
        .cannot_play_from_hand_until_turn
        .is_some_and(|t| t >= state.turn);
    let chars_barred = player
        .cannot_play_characters_until_turn
        .is_some_and(|t| t >= state.turn);
    let chars_min_cost = player.cannot_play_characters_min_cost.unwrap_or(0);

    for (hand_index, card) in player.hand.iter().enumerate() {
        let def = db.require(&card.card_number);
        if let Some(printed) = def.cost {
            let cost = play_cost_from_hand(state, player_id, &card.card_number, printed, db);
            if cost <= player.active_don.len() as i64
                && matches!(def.category, CardCategory::Character | CardCategory::Stage)
                && !cannot_play_from_hand
                && !(def.category == CardCategory::Character && chars_barred && printed >= chars_min_cost)
            {
                raw.push((format!("r{rev}:play:{hand_index}:{}", card.instance_id), None));
            }
        }
        if let Some(ev) = db.event_main.get(&card.card_number) {
            let ev_cost = event_activation_cost(state, player_id, &card.card_number, ev.cost, db);
            if !cannot_play_from_hand
                && (player.active_don.len() as i64) >= ev_cost + ev.rest_don.unwrap_or(0)
                && (field_don_count(state, player_id) as i64) >= ev.don_minus.unwrap_or(0)
                && (player.hand.len() as i64 - 1) >= ev.trash_from_hand.unwrap_or(0)
            {
                let gate_ok = match bare_gate_condition(&ev.program) {
                    None => true,
                    Some(gate) => {
                        let mut post_trash = state.clone();
                        let pp = post_trash.players.get_mut(player_id);
                        pp.hand.retain(|c| c.instance_id != card.instance_id);
                        pp.trash.push(card.clone());
                        let ctx = MechanicContext {
                            source_player_id: player_id,
                            source: card.clone(),
                            via_trigger: None,
            source_snapshot: None,
                        };
                        let mut bindings = BTreeMap::new();
                        bindings.insert(SOURCE_BINDING.to_string(), vec![card.instance_id.clone()]);
                        condition_matches(&post_trash, &ctx, gate, &bindings, db)
                    }
                };
                if gate_ok {
                    raw.push((
                        format!("r{rev}:activate:mechanic-event:{}", card.instance_id),
                        Some(card.instance_id.clone()),
                    ));
                }
            }
        }
    }

    // Activate Main: board + stage + leader.
    for card in &player.board {
        if let Some(act) = db.activate_main.get(&card.card_number) {
            let inst = CardInstance {
                instance_id: card.instance_id.clone(),
                card_number: card.card_number.clone(),
                face_up: card.face_up,
            };
            if activate_main_available(state, player_id, &inst, act, db) {
                raw.push((
                    format!("r{rev}:activate:mechanic-main:{}", card.instance_id),
                    Some(card.instance_id.clone()),
                ));
            }
        }
    }
    if let Some(ref st) = player.stage {
        if let Some(act) = db.activate_main.get(&st.card_number) {
            let inst = CardInstance {
                instance_id: st.instance_id.clone(),
                card_number: st.card_number.clone(),
                face_up: st.face_up,
            };
            if activate_main_available(state, player_id, &inst, act, db) {
                raw.push((
                    format!("r{rev}:activate:mechanic-main:{}", st.instance_id),
                    Some(st.instance_id.clone()),
                ));
            }
        }
    }
    if let Some(act) = db.activate_main.get(&player.leader_card_number) {
        let lid = format!("{}-leader", player_id.as_str());
        let inst = CardInstance {
            instance_id: lid.clone(),
            card_number: player.leader_card_number.clone(),
            face_up: None,
        };
        if activate_main_available(state, player_id, &inst, act, db) {
            raw.push((format!("r{rev}:activate:mechanic-main:{lid}"), Some(lid)));
        }
    }

    // Attach DON!!
    if !player.active_don.is_empty() {
        raw.push((format!("r{rev}:attach:{}-leader", player_id.as_str()), None));
        for card in &player.board {
            raw.push((format!("r{rev}:attach:{}", card.instance_id), None));
        }
    }

    // Attacks
    if state.turn > 2 {
        let defender_id = player_id.opponent();
        let defender = state.players.get(defender_id);
        let taunts = taunt_target_ids(state, defender_id, db);
        let leader_id = format!("{}-leader", player_id.as_str());
        let def_leader_id = format!("{}-leader", defender_id.as_str());
        let rested_targets: Vec<String> = std::iter::once(def_leader_id.clone())
            .chain(defender.board.iter().filter(|c| c.rested).map(|c| c.instance_id.clone()))
            .collect();
        let active_targets: Vec<String> = defender
            .board
            .iter()
            .filter(|c| !c.rested)
            .map(|c| c.instance_id.clone())
            .collect();
        let leaders_barred = player
            .cannot_attack_leaders_until_turn
            .is_some_and(|t| t >= state.turn);
        let mut attackers: Vec<String> = Vec::new();
        if can_leader_attack(state, player_id, db) {
            attackers.push(leader_id.clone());
        }
        for c in &player.board {
            if can_attack(state, player_id, c, db) {
                attackers.push(c.instance_id.clone());
            }
        }
        for attacker_id in attackers {
            let attacker_card = player.board.iter().find(|c| c.instance_id == attacker_id);
            let attacks_active = if attacker_id == leader_id {
                player
                    .leader_attacks_active_until_turn
                    .is_some_and(|t| t >= state.turn)
            } else {
                attacker_card.is_some_and(|c| {
                    c.attacks_active_until_turn.is_some_and(|t| t >= state.turn)
                        || attacks_active_characters(state, player_id, c, db)
                })
            };
            let targets: Vec<&String> = if attacks_active {
                rested_targets.iter().chain(active_targets.iter()).collect()
            } else {
                rested_targets.iter().collect()
            };
            let char_rush_only = attacker_card.is_some_and(|c| {
                c.played_turn == Some(state.turn)
                    && !(c.rush_until_turn.is_some_and(|t| t >= state.turn)
                        || has_keyword(state, player_id, c, Keyword::Rush, db))
                    && (c.rush_character_until_turn.is_some_and(|t| t >= state.turn)
                        || has_keyword(state, player_id, c, Keyword::RushCharacter, db))
            });
            let leader_ceil = if attacker_id == leader_id
                && player
                    .leader_cannot_attack_characters_until_turn
                    .is_some_and(|t| t >= state.turn)
            {
                Some(player.leader_cannot_attack_characters_max_base_cost.unwrap_or(0))
            } else {
                None
            };
            for target_id in targets {
                if leaders_barred && *target_id == def_leader_id {
                    continue;
                }
                if !taunts.is_empty() {
                    if !taunts.contains(target_id) {
                        continue;
                    }
                } else {
                    if char_rush_only && *target_id == def_leader_id {
                        continue;
                    }
                    if let Some(ceil) = leader_ceil {
                        if *target_id != def_leader_id {
                            let tc = defender.board.iter().find(|c| c.instance_id == *target_id);
                            if !tc.is_some_and(|c| db.require(&c.card_number).cost.unwrap_or(0) > ceil) {
                                continue;
                            }
                        }
                    }
                }
                raw.push((format!("r{rev}:attack:{attacker_id}:{target_id}"), None));
            }
        }
    }

    raw.push((format!("r{rev}:pass"), None));
    raw.into_iter()
        .filter(|(_, src_id)| src_id.as_deref().is_none_or(|id| !effects_negated(state, id, db)))
        .map(|(id, _)| id)
        .collect()
}

fn block_action_ids(state: &GameState, player_id: PlayerId, db: &CardDb) -> Vec<String> {
    let rev = state.revision;
    if is_unblockable_attack(state, db) {
        return vec![format!("r{rev}:pass-block")];
    }
    let player = state.players.get(player_id);
    let mut ids = Vec::new();
    if can_leader_block(state, player_id, db) {
        ids.push(format!("r{rev}:block:{}-leader", player_id.as_str()));
    }
    for card in &player.board {
        if can_block(state, player_id, card, db) {
            ids.push(format!("r{rev}:block:{}", card.instance_id));
        }
    }
    ids.push(format!("r{rev}:pass-block"));
    ids
}

fn counter_action_ids(state: &GameState, player_id: PlayerId, db: &CardDb) -> Vec<String> {
    let rev = state.revision;
    let player = state.players.get(player_id);
    let target_id = state.active_attack.as_ref().map(|a| a.target_instance_id.as_str());
    let attack_power = battle_attack_power(state, db);
    let current_defense = target_id.map_or(0, |tid| {
        current_power(state, player_id, tid, false, db)
            + state.active_attack.as_ref().map_or(0, |a| a.counter_power)
    });
    let already_safe = counter_shortfall(attack_power, current_defense) == 0;
    let mut ids = Vec::new();
    let counter_value = |cn: &str| -> i64 {
        db.require(cn).counter.unwrap_or(0) + hand_counter_power(state, player_id, cn, db)
    };
    if !already_safe {
        for card in &player.hand {
            if counter_value(&card.card_number) > 0 {
                ids.push(format!("r{rev}:counter:{}", card.instance_id));
            }
        }
    }
    if target_id.is_some() {
        for card in &player.hand {
            let Some(prog) = db.counter_event.get(&card.card_number) else {
                continue;
            };
            let ev_cost = event_activation_cost(state, player_id, &card.card_number, prog.cost, db);
            if (player.active_don.len() as i64) < ev_cost {
                continue;
            }
            if (field_don_count(state, player_id) as i64) < prog.don_minus.unwrap_or(0) {
                continue;
            }
            if (player.hand.len() as i64 - 1) < prog.trash_from_hand.unwrap_or(0) {
                continue;
            }
            if let Some(ref req) = prog.requires {
                let ctx = MechanicContext {
                    source_player_id: player_id,
                    source: card.clone(),
                    via_trigger: None,
            source_snapshot: None,
                };
                if !condition_matches(state, &ctx, req, &BTreeMap::new(), db) {
                    continue;
                }
            }
            let has_other_effect = db
                .require(&card.card_number)
                .rules
                .clause_summaries
                .get("[Counter]")
                .is_some_and(|cs| cs.has_other_effect);
            if has_other_effect {
                ids.push(format!("r{rev}:counter-event:{}", card.instance_id));
                continue;
            }
            let power = counter_event_forecast_power(state, player_id, &card.card_number, db);
            let show = match power {
                None => !already_safe,
                Some(p) => p > 0 && !already_safe,
            };
            if show {
                ids.push(format!("r{rev}:counter-event:{}", card.instance_id));
            }
        }
    }
    ids.push(format!("r{rev}:pass-counter"));
    if let Some(tid) = target_id {
        let mut aside_targets: Vec<String> = Vec::new();
        let lid = format!("{}-leader", player_id.as_str());
        if lid != tid {
            aside_targets.push(lid);
        }
        for c in &player.board {
            if c.instance_id != tid {
                aside_targets.push(c.instance_id.clone());
            }
        }
        for card in &player.hand {
            if counter_value(&card.card_number) > 0 {
                for at in &aside_targets {
                    ids.push(format!("r{rev}:counter:{}:{at}", card.instance_id));
                }
            }
        }
    }
    ids
}

fn trigger_action_ids(state: &GameState, db: &CardDb) -> Vec<String> {
    let Some(ref trigger) = state.pending_trigger else {
        return Vec::new();
    };
    let rev = state.revision;
    let mut ids = Vec::new();
    if trigger_program_can_act(state, trigger.player_id, &trigger.card, db) {
        ids.push(format!("r{rev}:trigger:activate"));
    }
    ids.push(format!("r{rev}:trigger:skip"));
    ids
}

pub fn legal_action_ids(state: &GameState, db: &CardDb, player_id: PlayerId) -> Vec<String> {
    if state.phase == Phase::Finished || player_id != state.active_player {
        return Vec::new();
    }
    let rev = state.revision;
    if state.phase == Phase::Mulligan {
        return vec![
            format!("r{rev}:mulligan:keep"),
            format!("r{rev}:mulligan:mulligan"),
        ];
    }
    if state.pending_effect.is_some() {
        return get_effect_option_ids(state, db)
            .into_iter()
            .map(|opt| format!("r{rev}:effect:{opt}"))
            .collect();
    }
    match state.phase {
        Phase::Block => block_action_ids(state, player_id, db),
        Phase::Counter => counter_action_ids(state, player_id, db),
        Phase::Trigger => trigger_action_ids(state, db),
        Phase::Main => main_action_ids(state, player_id, db),
        Phase::Mulligan | Phase::Finished => Vec::new(),
    }
}

fn match_order_action_id(legal: &[String], requested: &str) -> Option<String> {
    if legal.iter().any(|id| id == requested) {
        return Some(requested.to_string());
    }
    let (req_head, req_tail) = requested.rsplit_once(':')?;
    let (req_idx_str, req_split) = match req_tail.split_once('|') {
        Some((i, s)) => (i, Some(s)),
        None => (req_tail, None),
    };
    let mut req_sorted: Vec<&str> = req_idx_str.split(',').collect();
    let req_len = req_sorted.len();
    req_sorted.sort_unstable();
    for candidate in legal {
        let Some((cand_head, cand_tail)) = candidate.rsplit_once(':') else {
            continue;
        };
        if cand_head != req_head {
            continue;
        }
        let (cand_idx_str, cand_split) = match cand_tail.split_once('|') {
            Some((i, s)) => (i, Some(s)),
            None => (cand_tail, None),
        };
        let mut cand_sorted: Vec<&str> = cand_idx_str.split(',').collect();
        cand_sorted.sort_unstable();
        if cand_sorted != req_sorted {
            continue;
        }
        match (cand_split, req_split) {
            (None, None) => return Some(requested.to_string()),
            (Some(_), Some(rs)) if !rs.is_empty() && rs.bytes().all(|b| b.is_ascii_digit()) => {
                if let Ok(n) = rs.parse::<usize>() {
                    if n == 0 || n == req_len {
                        return Some(requested.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    None
}

fn record_event_activation(state: &mut GameState, player_id: PlayerId, base_cost: i64) {
    let turn = state.turn;
    let mut cur = match state.events_activated_on_turn.take() {
        Some(e) if e.turn == turn => e,
        _ => EventsActivatedOnTurn {
            turn,
            p1: None,
            p2: None,
        },
    };
    match player_id {
        PlayerId::P1 => cur.p1 = Some(cur.p1.unwrap_or(0).max(base_cost)),
        PlayerId::P2 => cur.p2 = Some(cur.p2.unwrap_or(0).max(base_cost)),
    }
    state.events_activated_on_turn = Some(cur);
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
    let resolved_id = match_order_action_id(&legal, action_id)
        .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
    let _ = resolved_id;

    let active_player = state.active_player;
    let mut events: Vec<Value> = Vec::new();
    let mut triggered_event_cn: Option<String> = None;

    if let Some(decision) = body.strip_prefix("mulligan:") {
        let m = if decision == "mulligan" {
            MulliganDecision::Mulligan
        } else {
            MulliganDecision::Keep
        };
        state.players.get_mut(active_player).mulligan_decision = m;
        if m == MulliganDecision::Mulligan {
            let mut combined = {
                let player = state.players.get_mut(active_player);
                let mut c = Vec::with_capacity(player.hand.len() + player.deck.len());
                c.append(&mut player.hand);
                c.append(&mut player.deck);
                c
            };
            let reshuffled = shuffle_cards(state, active_player, &combined);
            combined.clear();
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
    } else if let Some(option_id) = body.strip_prefix("effect:") {
        let is_end_of_turn = matches!(
            state.pending_effect.as_ref(),
            Some(PendingEffect::MechanicChoice { end_of_turn: Some(true), .. })
        );
        let is_battle_replacement = matches!(
            state.pending_effect.as_ref(),
            Some(PendingEffect::BattleKoReplacement { .. } | PendingEffect::DamageReplacement { .. })
        );
        let on_opp_pending = state
            .active_attack
            .as_ref()
            .and_then(|a| a.on_opponent_attack_pending.clone());
        let lw_pending = state
            .active_attack
            .as_ref()
            .and_then(|a| a.leader_watcher_pending.clone());
        events.extend(resolve_effect(state, option_id, db));
        if let Some(ref pend) = on_opp_pending {
            if option_id != "skip" {
                state.once_per_turn.push(pend.once_per_turn_key.clone());
            }
            if let Some(ref mut a) = state.active_attack {
                if a.on_opponent_attack_pending.as_ref() == Some(pend) {
                    a.on_opponent_attack_pending = None;
                }
            }
        }
        if let Some(ref pend) = lw_pending {
            if option_id != "skip" {
                state.once_per_turn.push(pend.once_per_turn_key.clone());
            }
            if let Some(ref mut a) = state.active_attack {
                if a.leader_watcher_pending.as_ref() == Some(pend) {
                    a.leader_watcher_pending = None;
                }
            }
        }
        if is_battle_replacement && state.pending_effect.is_none() && state.active_attack.is_some() {
            resolve_battle(state, &mut events, db);
        }
        if is_end_of_turn && state.pending_effect.is_none() {
            end_turn(state, &mut events, db);
        } else if is_end_of_turn {
            if let Some(PendingEffect::MechanicChoice { ref mut end_of_turn, .. }) =
                state.pending_effect
            {
                *end_of_turn = Some(true);
            }
        }
        hand_over_pending_effect(state);
        if state.pending_effect.is_none() {
            if let Some(resume) = state.pending_effect_resume.take() {
                let open_trigger = state
                    .pending_trigger
                    .as_ref()
                    .filter(|t| t.from_effect != Some(true))
                    .map(|t| t.player_id);
                if state.phase != Phase::Finished {
                    if let Some(tp) = open_trigger {
                        state.phase = Phase::Trigger;
                        state.active_player = tp;
                    } else {
                        state.phase = resume.phase;
                        state.active_player = resume.player_id;
                    }
                }
            }
        }
        if state.pending_effect.is_none() && state.phase == Phase::Block && state.active_attack.is_some()
        {
            let def_pid = state.active_attack.as_ref().unwrap().defender_player_id;
            if !offer_attack_reactions(state, &mut events, db) {
                state.phase = Phase::Block;
                state.active_player = def_pid;
            }
        }
    } else if let Some(option_id) = body.strip_prefix("trigger:") {
        let trigger = state
            .pending_trigger
            .clone()
            .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        triggered_event_cn = Some(trigger.card.card_number.clone());
        let resume = trigger.resume.clone().or_else(|| {
            state.active_attack.as_ref().map(|a| PendingEffectResume {
                phase: Phase::Main,
                player_id: a.attacker_player_id,
            })
        }).ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        if option_id == "skip" {
            events.extend(bank_damaged_life_card(state, trigger.player_id, trigger.card, db));
            resume_after_trigger(state);
        } else {
            if get_trigger_mechanic_program(&trigger.card.card_number, db).is_none() {
                return Err(EngineError::IllegalAction(action_id.to_string()));
            }
            let opposing_pid = resume.player_id;
            let eff_resume_phase = if resume.phase == Phase::Counter {
                Phase::Main
            } else {
                resume.phase
            };
            events.push(json!({
                "type": "card-revealed",
                "playerId": trigger.player_id.as_str(),
                "cardNumber": trigger.card.card_number,
                "sourceCardNumber": trigger.card.card_number,
            }));
            let trig_sigs = [MechanicSignal::TriggerActivated {
                player_id: trigger.player_id,
            }];
            let reactions = get_mechanic_signal_invocations(state, &trig_sigs, true, db, true);
            let held = if state.pending_battle_damage.is_some() {
                Vec::new()
            } else {
                state.pending_damage_reactions.take().unwrap_or_default()
            };
            let triggered = create_trigger_result(
                state,
                trigger.player_id,
                trigger.card.clone(),
                db,
                reactions,
                held,
            );
            let p = state.players.get_mut(trigger.player_id);
            let tid = &trigger.card.instance_id;
            let relocated = p.board.iter().any(|c| c.instance_id == *tid)
                || p.hand.iter().any(|c| c.instance_id == *tid)
                || p.trash.iter().any(|c| c.instance_id == *tid)
                || p.deck.iter().any(|c| c.instance_id == *tid)
                || p.life.iter().any(|c| c.instance_id == *tid)
                || p.stage.as_ref().is_some_and(|s| s.instance_id == *tid);
            if !relocated {
                p.trash.push(CardInstance {
                    instance_id: trigger.card.instance_id,
                    card_number: trigger.card.card_number,
                    face_up: None,
                });
            }
            events.extend(triggered.events);
            if trigger.resume.is_none() {
                state.active_attack = None;
            }
            state.pending_trigger = None;
            state.phase = resume.phase;
            if let Some(pending) = triggered.pending {
                state.active_player = pending.player_id();
                state.pending_effect = Some(pending);
                state.pending_effect_resume = Some(PendingEffectResume {
                    phase: eff_resume_phase,
                    player_id: opposing_pid,
                });
            } else {
                state.pending_effect = None;
                state.active_player = opposing_pid;
            }
        }
    } else if let Some(opt_rest) = body.strip_prefix("activate:") {
        let (kind, first) = opt_rest
            .split_once(':')
            .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        if kind == "mechanic-main" {
            let source: CardInstance = {
                let p = state.players.get(active_player);
                p.board
                    .iter()
                    .find(|c| c.instance_id == first)
                    .map(|c| CardInstance {
                        instance_id: c.instance_id.clone(),
                        card_number: c.card_number.clone(),
                        face_up: c.face_up,
                    })
                    .or_else(|| {
                        p.stage.as_ref().filter(|s| s.instance_id == first).map(|s| {
                            CardInstance {
                                instance_id: s.instance_id.clone(),
                                card_number: s.card_number.clone(),
                                face_up: s.face_up,
                            }
                        })
                    })
                    .or_else(|| {
                        if first == format!("{}-leader", active_player.as_str()) {
                            Some(CardInstance {
                                instance_id: first.to_string(),
                                card_number: p.leader_card_number.clone(),
                                face_up: None,
                            })
                        } else {
                            None
                        }
                    })
                    .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?
            };
            let act = db
                .activate_main
                .get(&source.card_number)
                .cloned()
                .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
            if act.once_per_turn {
                state.once_per_turn.push(format!(
                    "{}:{}:{}:activate-main",
                    state.turn,
                    active_player.as_str(),
                    source.instance_id
                ));
            }
            let snap = crate::card_mechanics::source_snapshot_for(
                state,
                active_player,
                &source.instance_id,
            );
            let inv = MechanicInvocation {
                context: MechanicContext {
                    source_player_id: active_player,
                    source: source.clone(),
                    via_trigger: None,
                    source_snapshot: snap,
                },
                program: already_opted_in(&act.program),
                bindings: None,
                automatic: None,
                declinable: None,
                order_group: None,
                on_field: None,
                during_effect: None,
                answers_own_exit: None,
            };
            let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
            if dispatched.pending.is_none() && !dispatched.events.is_empty() {
                events.push(json!({
                    "type": "ability-activated",
                    "playerId": active_player.as_str(),
                    "sourceCardNumber": source.card_number,
                    "sourceInstanceId": source.instance_id,
                }));
            }
            events.extend(dispatched.events);
            state.pending_effect = match (dispatched.pending, dispatched.invocation) {
                (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
                    &inv,
                    choice,
                    dispatched.continuations,
                    false,
                    Some(active_player),
                )),
                _ => None,
            };
            hand_over_pending_effect(state);
        } else if kind == "mechanic-event" {
            let idx = state
                .players
                .get(active_player)
                .hand
                .iter()
                .position(|c| c.instance_id == first)
                .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
            let ev_card = state.players.get_mut(active_player).hand.remove(idx);
            let prog = db
                .event_main
                .get(&ev_card.card_number)
                .cloned()
                .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
            let cost = event_activation_cost(state, active_player, &ev_card.card_number, prog.cost, db)
                .max(0) as usize;
            {
                let p = state.players.get_mut(active_player);
                let take = cost.min(p.active_don.len());
                let paid: Vec<String> = p.active_don.drain(0..take).collect();
                p.rested_don.extend(paid);
                p.trash.push(ev_card.clone());
            }
            events.push(json!({
                "type": "event-activated",
                "playerId": active_player.as_str(),
                "cardNumber": ev_card.card_number,
            }));
            if let Some(dm) = prog.don_minus {
                if dm > 0 {
                    return_don_to_deck(
                        state,
                        active_player,
                        dm as usize,
                        &ev_card.card_number,
                        &ev_card.instance_id,
                        &mut events,
                        false,
                        db,
                    );
                }
            }
            if let Some(rd) = prog.rest_don {
                if rd > 0 {
                    let p = state.players.get_mut(active_player);
                    let take = (rd as usize).min(p.active_don.len());
                    let moved: Vec<String> = p.active_don.drain(0..take).collect();
                    p.rested_don.extend(moved);
                }
            }
            let don_reactions = match prog.don_minus {
                Some(dm) if dm > 0 => {
                    let sigs = [MechanicSignal::DonReturned {
                        player_id: active_player,
                        count: dm,
                    }];
                    get_mechanic_signal_invocations(state, &sigs, true, db, true)
                }
                _ => Vec::new(),
            };
            let mut queue = vec![MechanicInvocation {
                context: MechanicContext {
                    source_player_id: active_player,
                    source: ev_card.clone(),
                    via_trigger: None,
            source_snapshot: None,
                },
                program: prog.program,
                bindings: None,
                automatic: None,
                declinable: None,
                order_group: None,
                on_field: None,
                during_effect: None,
                answers_own_exit: None,
            }];
            queue.extend(don_reactions);
            let dispatched = dispatch_mechanic_invocations(state, queue, db);
            events.extend(dispatched.events);
            state.pending_effect = match (dispatched.pending, dispatched.invocation) {
                (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
                    &inv,
                    choice,
                    dispatched.continuations,
                    false,
                    None,
                )),
                _ => None,
            };
            hand_over_pending_effect(state);
        } else {
            return Err(EngineError::IllegalAction(action_id.to_string()));
        }
    } else if let Some(ev_id) = body.strip_prefix("counter-event:") {
        let idx = state
            .players
            .get(active_player)
            .hand
            .iter()
            .position(|c| c.instance_id == ev_id)
            .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        let ev_card = state.players.get_mut(active_player).hand.remove(idx);
        let prog = db
            .counter_event
            .get(&ev_card.card_number)
            .cloned()
            .ok_or_else(|| EngineError::IllegalAction(action_id.to_string()))?;
        if state.active_attack.is_none() {
            return Err(EngineError::IllegalAction(action_id.to_string()));
        }
        state
            .players
            .get_mut(active_player)
            .trash
            .push(ev_card.clone());
        events.push(json!({
            "type": "event-activated",
            "playerId": active_player.as_str(),
            "cardNumber": ev_card.card_number,
        }));
        let cost = event_activation_cost(state, active_player, &ev_card.card_number, prog.cost, db)
            .max(0) as usize;
        {
            let p = state.players.get_mut(active_player);
            let take = cost.min(p.active_don.len());
            let paid: Vec<String> = p.active_don.drain(0..take).collect();
            p.rested_don.extend(paid);
        }
        if let Some(dm) = prog.don_minus {
            if dm > 0 {
                return_don_to_deck(
                    state,
                    active_player,
                    dm as usize,
                    &ev_card.card_number,
                    &ev_card.instance_id,
                    &mut events,
                    false,
                    db,
                );
            }
        }
        if let Some(power) = counter_event_power(state, active_player, &ev_card.card_number, db) {
            if power > 0 {
                if let Some(ref mut a) = state.active_attack {
                    a.counter_power += power;
                }
                events.push(json!({
                    "type": "counter-used",
                    "playerId": active_player.as_str(),
                    "cardNumber": ev_card.card_number,
                    "power": power,
                }));
            }
        }
        if let Some(inner_prog) = prog.program {
            let inv = MechanicInvocation {
                context: MechanicContext {
                    source_player_id: active_player,
                    source: ev_card,
                    via_trigger: None,
            source_snapshot: None,
                },
                program: inner_prog,
                bindings: None,
                automatic: None,
                declinable: None,
                order_group: None,
                on_field: None,
                during_effect: None,
                answers_own_exit: None,
            };
            let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
            events.extend(dispatched.events);
            if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
                state.pending_effect_resume = Some(PendingEffectResume {
                    phase: Phase::Counter,
                    player_id: active_player,
                });
                state.pending_effect = Some(mechanic_pending_effect(
                    &inv,
                    choice,
                    dispatched.continuations,
                    false,
                    None,
                ));
                hand_over_pending_effect(state);
            }
        }
    } else if let Some(target) = body.strip_prefix("attach:") {
        let don = vec![state.players.get_mut(active_player).active_don.remove(0)];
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
        apply_block(state, &mut events, active_player, blocker, db);
    } else if let Some(rest) = body.strip_prefix("counter:") {
        let (card_id, aside_target) = match rest.split_once(':') {
            Some((c, t)) => (c, Some(t)),
            None => (rest, None),
        };
        apply_counter(state, &mut events, active_player, card_id, aside_target, db)
            .map_err(EngineError::IllegalAction)?;
    } else if let Some(rest) = body.strip_prefix("play:") {
        let (_idx_str, card_id) = rest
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
        let cost = spend_play_cost_from_hand(state, active_player, &card.card_number, printed_cost, db)
            .max(0) as usize;
        {
            let player = state.players.get_mut(active_player);
            let paid: Vec<String> = player
                .active_don
                .drain(0..cost.min(player.active_don.len()))
                .collect();
            player.rested_don.extend(paid);
        }
        let on_play = if def.category == CardCategory::Stage {
            {
                let player = state.players.get_mut(active_player);
                if let Some(old_stage) = player.stage.take() {
                    player.trash.push(CardInstance {
                        instance_id: old_stage.instance_id,
                        card_number: old_stage.card_number,
                        face_up: None,
                    });
                }
            }
            forget_once_per_turn_uses(state, &card.instance_id);
            state.players.get_mut(active_player).stage = Some(StageCard {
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
            create_on_play_effect(state, active_player, card, db)
        } else {
            place_character(state, active_player, card, false, db)
        };
        state.pending_effect = on_play.pending;
        hand_over_pending_effect(state);
        events.extend(on_play.events);
    } else {
        return Err(EngineError::IllegalAction(action_id.to_string()));
    }

    // Post-handler hooks (exact TS applyOfferedAction order).
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if p.deck.is_empty() && survives_empty_deck(state, pid, db) {
            state.players.get_mut(pid).deck_emptied_on_turn = Some(state.turn);
        }
    }

    let mut activation_signals: Vec<MechanicSignal> = Vec::new();
    for ev in &events {
        if ev.get("type").and_then(Value::as_str) != Some("event-activated") {
            continue;
        }
        if ev.get("mainOnly").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let cn = ev.get("cardNumber").and_then(Value::as_str).unwrap_or("");
        if triggered_event_cn.as_deref() == Some(cn) {
            continue;
        }
        let pid = match ev.get("playerId").and_then(Value::as_str) {
            Some("p1") => PlayerId::P1,
            Some("p2") => PlayerId::P2,
            _ => continue,
        };
        let cost = db.require(cn).cost.unwrap_or(0);
        record_event_activation(state, pid, cost);
        activation_signals.push(MechanicSignal::EventActivated { player_id: pid });
    }
    if !activation_signals.is_empty() {
        if state.pending_effect.is_some() {
            let invs = get_mechanic_signal_invocations(state, &activation_signals, true, db, true);
            queue_pending_continuations(state, invs);
        } else {
            let reacted = apply_mechanic_reactions(state, &activation_signals, db);
            events.extend(reacted.events);
            if let Some(choice) = reacted.pending {
                let ctx = choice.execution().context.clone();
                let inv = MechanicInvocation {
                    context: ctx,
                    program: MechanicProgram {
                        effect: MechanicEffect::Sequence { effects: vec![] },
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
                state.pending_effect = Some(mechanic_pending_effect(&inv, choice, Vec::new(), false, None));
                hand_over_pending_effect(state);
            }
        }
    }

    settle_double_attack_damage(state, &mut events);
    settle_effect_damage(state, &mut events, db);
    end_battle_if_target_left_field(state);
    clear_battle_scoped_power(state);
    release_damage_reactions(state);
    let pending_before_drain = state.pending_effect.is_some();
    let drained_events = drain_pending_continuations(state, db);
    events.extend(drained_events);
    if state.pending_effect.is_some() && !pending_before_drain {
        hand_over_pending_effect(state);
    }
    offer_don_return_choice(state);
    resume_start_of_turn(state, &mut events, db);
    note_life_drawn(state, &events);
    crate::history::record_history_from_events(&mut state.history, &events);
    state.revision += 1;
    state.event_sequence += events.len() as u32;
    if !state.fast_events {
        state.events.extend(events.iter().cloned());
    }
    Ok(events)
}

pub fn could_attack_this_turn(
    state: &GameState,
    player_id: PlayerId,
    instance_id: &str,
    db: &CardDb,
) -> bool {
    if state.turn <= 2 {
        return false;
    }
    if instance_id == format!("{}-leader", player_id.as_str()) {
        return can_leader_attack(state, player_id, db);
    }
    let Some(card) = state
        .players
        .get(player_id)
        .board
        .iter()
        .find(|c| c.instance_id == instance_id)
    else {
        return false;
    };
    can_attack(state, player_id, card, db)
}

fn split_order_id(action_id: &str) -> Option<(&str, Vec<&str>, Option<&str>)> {
    let (head, tail) = action_id.rsplit_once(':')?;
    let (indices, split) = match tail.find('|') {
        Some(bar) => (&tail[..bar], Some(&tail[bar + 1..])),
        None => (tail, None),
    };
    Some((head, indices.split(',').collect(), split))
}

fn same_permutation(a: &[&str], b: &[&str]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut sa = a.to_vec();
    let mut sb = b.to_vec();
    sa.sort_unstable();
    sb.sort_unstable();
    sa == sb
}

fn action_id_matches_offered(legal_ids: &[String], requested_id: &str) -> bool {
    if legal_ids.iter().any(|id| id == requested_id) {
        return true;
    }
    let Some((req_head, req_indices, req_split)) = split_order_id(requested_id) else {
        return false;
    };
    if !req_head.contains(":effect:order:") && !req_head.ends_with(":order") {
        return false;
    }
    for cand in legal_ids {
        let Some((cand_head, cand_indices, cand_split)) = split_order_id(cand) else {
            continue;
        };
        if cand_head != req_head || !same_permutation(&cand_indices, &req_indices) {
            continue;
        }
        let split_ok = match (cand_split, req_split) {
            (None, None) => true,
            (Some(_), Some(s)) if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) => {
                let n = req_indices.len();
                s.parse::<usize>().is_ok_and(|v| v == 0 || v == n)
            }
            _ => false,
        };
        if split_ok {
            return true;
        }
    }
    false
}

pub fn apply_action_checked(
    current: &GameState,
    revision: u32,
    action_type: &str,
    action_id: &str,
    db: &CardDb,
) -> Result<(GameState, Vec<Value>), String> {
    apply_action_checked_impl(current, revision, action_type, action_id, true, db)
}

pub fn apply_action_checked_stateless(
    current: &GameState,
    revision: u32,
    action_type: &str,
    action_id: &str,
    db: &CardDb,
) -> Result<(GameState, Vec<Value>), String> {
    apply_action_checked_impl(current, revision, action_type, action_id, false, db)
}

fn apply_action_checked_impl(
    current: &GameState,
    revision: u32,
    action_type: &str,
    action_id: &str,
    check_event_len: bool,
    db: &CardDb,
) -> Result<(GameState, Vec<Value>), String> {
    if current.phase == Phase::Finished {
        return Err("ENGINE_ERROR:GAME_FINISHED:The game has already ended.".to_string());
    }
    if revision != current.revision {
        return Err(
            "ENGINE_ERROR:STALE_ACTION:The action was generated for an older revision.".to_string(),
        );
    }
    let legal = legal_action_ids(current, db, current.active_player);
    if !action_id_matches_offered(&legal, action_id) {
        return Err(
            "ENGINE_ERROR:ILLEGAL_ACTION:The action is not currently legal.".to_string(),
        );
    }
    if !action_type.is_empty() {
        let actual_type = action_type_of_id(action_id);
        if actual_type != action_type {
            return Err(
                "ENGINE_ERROR:ILLEGAL_ACTION:The action is not currently legal.".to_string(),
            );
        }
    }
    let mut next = current.clone();
    let events = apply_action_id(&mut next, db, action_id).map_err(|e| match e {
        EngineError::GameFinished => {
            "ENGINE_ERROR:GAME_FINISHED:The game has already ended.".to_string()
        }
        EngineError::StaleAction => {
            "ENGINE_ERROR:STALE_ACTION:The action was generated for an older revision.".to_string()
        }
        EngineError::IllegalAction(msg) => {
            format!("ENGINE_ERROR:ILLEGAL_ACTION:The action is not currently legal: {msg}")
        }
    })?;
    crate::invariants::assert_transition_invariants_impl(current, &next, check_event_len, db)
        .map_err(|e| e.to_string())?;
    Ok((next, events))
}

pub fn action_type_of_id(action_id: &str) -> &'static str {
    let rest = action_id
        .split_once(':')
        .map(|(_, r)| r)
        .unwrap_or(action_id);
    if rest.starts_with("mulligan:") {
        "mulligan-decision"
    } else if rest.starts_with("play:") {
        "play-card"
    } else if rest.starts_with("attach:") {
        "attach-don"
    } else if rest.starts_with("attack:") {
        "attack"
    } else if rest.starts_with("block:") {
        "block"
    } else if rest.starts_with("counter:") {
        "counter"
    } else if rest.starts_with("counter-event:") {
        "activate-counter-event"
    } else if rest.starts_with("activate:") {
        "activate-main"
    } else if rest.starts_with("effect:") {
        "resolve-effect"
    } else if rest.starts_with("trigger:") {
        "resolve-trigger"
    } else {
        "pass"
    }
}
