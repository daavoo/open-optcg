use crate::card_db::CardDb;
use crate::mechanic_conditions::{find_card_zone, find_instance_card_number, zone_cards};
use crate::mechanic_dsl::{
    AlreadyLiteral, CardZone, MechanicContext, MechanicEffect, MechanicExecution, MechanicProgram,
    MechanicResult, MechanicSignal, PlayerId, ZonePosition,
};
use crate::model::{forget_once_per_turn_uses, BoardCard, CardInstance, GameState};
use crate::static_eval::{effect_play_barred, effects_negated, trash_play_grants_rush};
use serde_json::{json, Value};

pub const END_OF_TURN_OWED_BINDING: &str = "end-of-turn-owed";
pub const ORDER_OPTION_PREFIX: &str = "order:";
pub const FACE_DOWN_OPTION_PREFIX: &str = "face-down:";

pub fn ko_protectors_key(instance_id: &str) -> String {
    format!("knock-out-protectors:{instance_id}")
}

pub fn zone_str(zone: CardZone) -> &'static str {
    match zone {
        CardZone::Deck => "deck",
        CardZone::Hand => "hand",
        CardZone::Life => "life",
        CardZone::Board => "board",
        CardZone::Trash => "trash",
        CardZone::Stage => "stage",
    }
}

pub fn format_order_option(order: &[usize]) -> String {
    let parts: Vec<String> = order.iter().map(|i| i.to_string()).collect();
    format!("{ORDER_OPTION_PREFIX}{}", parts.join(","))
}

pub fn format_split_order_option(order: &[usize], at_primary: usize) -> String {
    format!("{}|{at_primary}", format_order_option(order))
}

pub fn parse_order_split(option_id: &str, count: usize) -> Option<usize> {
    let sep = option_id.rfind('|')?;
    let payload = &option_id[sep + 1..];
    if payload.is_empty() || !payload.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let at_primary: usize = payload.parse().ok()?;
    if at_primary <= count {
        Some(at_primary)
    } else {
        None
    }
}

pub fn parse_order_option(option_id: &str, count: usize) -> Option<Vec<usize>> {
    if !option_id.starts_with(ORDER_OPTION_PREFIX) {
        return None;
    }
    let body = match option_id.rfind('|') {
        Some(sep) => &option_id[..sep],
        None => option_id,
    };
    let rest = &body[ORDER_OPTION_PREFIX.len()..];
    let parts: Vec<&str> = rest.split(',').collect();
    if parts.len() != count {
        return None;
    }
    let mut order = Vec::with_capacity(count);
    let mut seen = std::collections::HashSet::with_capacity(count);
    for part in parts {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let idx: usize = part.parse().ok()?;
        if idx >= count || !seen.insert(idx) {
            return None;
        }
        order.push(idx);
    }
    Some(order)
}

pub fn face_down_option(index: usize) -> String {
    format!("{FACE_DOWN_OPTION_PREFIX}{index}")
}

pub fn parse_face_down_option(option_id: &str, count: usize) -> Option<usize> {
    let payload = option_id.strip_prefix(FACE_DOWN_OPTION_PREFIX)?;
    if payload.is_empty() || !payload.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let idx: usize = payload.parse().ok()?;
    if idx < count { Some(idx) } else { None }
}

pub fn own_turn_expiry(state: &GameState, execution: &MechanicExecution, after_turns: i64) -> u32 {
    if after_turns == 0 {
        return state.turn;
    }
    let off_turn = state.turn_player_id != execution.context.source_player_id;
    let delta = after_turns - if off_turn { 1 } else { 0 };
    (state.turn as i64 + delta).max(0) as u32
}

pub fn flatten(effect: MechanicEffect, queue: &mut Vec<MechanicEffect>) {
    match effect {
        MechanicEffect::Sequence { effects } => {
            for e in effects.into_iter().rev() {
                queue.insert(0, e);
            }
        }
        other => queue.insert(0, other),
    }
}

pub fn move_source(
    state: &GameState,
    execution: &MechanicExecution,
    source_binding: Option<&str>,
) -> (String, PlayerId) {
    let instance_id = source_binding
        .and_then(|b| execution.bindings.get(b))
        .and_then(|v| v.first());
    if let Some(id) = instance_id {
        for pid in [PlayerId::P1, PlayerId::P2] {
            if *id == format!("{}-leader", pid.as_str()) {
                return (state.players.get(pid).leader_card_number.clone(), pid);
            }
        }
        if let Some((pid, zone)) = find_card_zone(state, id) {
            if let Some(card) = zone_cards(state, pid, zone)
                .into_iter()
                .find(|c| c.instance_id == *id)
            {
                return (card.card_number, pid);
            }
        }
    }
    (
        execution.context.source.card_number.clone(),
        execution.context.source_player_id,
    )
}

pub fn plays_binding(effect: &MechanicEffect, bind: &str) -> bool {
    match effect {
        MechanicEffect::Play { binding, .. } => binding == bind,
        MechanicEffect::Sequence { effects } => effects.iter().any(|s| plays_binding(s, bind)),
        _ => false,
    }
}

pub fn effect_play_barred_from_hand(state: &GameState, instance_id: &str, db: &CardDb) -> bool {
    let Some((pid, CardZone::Hand)) = find_card_zone(state, instance_id) else {
        return false;
    };
    state
        .players
        .get(pid)
        .hand
        .iter()
        .find(|c| c.instance_id == instance_id)
        .is_some_and(|c| effect_play_barred(state, pid, &c.card_number, db))
}

pub fn effect_playable_candidates(
    state: &GameState,
    candidates: Vec<CardInstance>,
    effect: &MechanicEffect,
    bind: &str,
    db: &CardDb,
) -> Vec<CardInstance> {
    if !plays_binding(effect, bind) {
        return candidates;
    }
    candidates
        .into_iter()
        .filter(|c| !effect_play_barred_from_hand(state, &c.instance_id, db))
        .collect()
}

pub fn choice_candidates(
    state: &GameState,
    already: Option<AlreadyLiteral>,
    effect: Option<&MechanicEffect>,
    candidates: Vec<CardInstance>,
    db: &CardDb,
) -> Vec<CardInstance> {
    let filtered: Vec<CardInstance> = if already == Some(AlreadyLiteral::Negated) {
        candidates
            .into_iter()
            .filter(|c| !effects_negated(state, &c.instance_id, db))
            .collect()
    } else {
        candidates
    };
    let attacked = state.active_attack.as_ref().map(|a| a.target_instance_id.as_str());
    if matches!(effect, Some(MechanicEffect::BattlePower { .. })) {
        if let Some(target_id) = attacked {
            if filtered.iter().any(|c| c.instance_id == target_id) {
                let mut front = Vec::new();
                let mut rest = Vec::new();
                for c in filtered {
                    if c.instance_id == target_id {
                        front.push(c);
                    } else {
                        rest.push(c);
                    }
                }
                front.extend(rest);
                return front;
            }
        }
    }
    filtered
}

pub fn remove_card(state: &mut GameState, instance_id: &str) -> (CardInstance, PlayerId, CardZone) {
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get_mut(pid);
        if let Some(idx) = p.deck.iter().position(|c| c.instance_id == instance_id) {
            return (p.deck.remove(idx), pid, CardZone::Deck);
        }
        if let Some(idx) = p.hand.iter().position(|c| c.instance_id == instance_id) {
            return (p.hand.remove(idx), pid, CardZone::Hand);
        }
        if let Some(idx) = p.life.iter().position(|c| c.instance_id == instance_id) {
            return (p.life.remove(idx), pid, CardZone::Life);
        }
        if let Some(idx) = p.board.iter().position(|c| c.instance_id == instance_id) {
            let bc = p.board.remove(idx);
            if let Some(don) = bc.attached_don {
                p.rested_don.extend(don);
            }
            return (
                CardInstance {
                    instance_id: bc.instance_id,
                    card_number: bc.card_number,
                    face_up: bc.face_up,
                },
                pid,
                CardZone::Board,
            );
        }
        if let Some(idx) = p.trash.iter().position(|c| c.instance_id == instance_id) {
            return (p.trash.remove(idx), pid, CardZone::Trash);
        }
        if p.stage.as_ref().is_some_and(|s| s.instance_id == instance_id) {
            let st = p.stage.take().unwrap();
            return (
                CardInstance {
                    instance_id: st.instance_id,
                    card_number: st.card_number,
                    face_up: st.face_up,
                },
                pid,
                CardZone::Stage,
            );
        }
    }
    panic!("MISSING_MECHANIC_CARD: {instance_id}");
}

pub fn insert_card(
    state: &mut GameState,
    player_id: PlayerId,
    zone: CardZone,
    card: CardInstance,
    position: ZonePosition,
    rested: bool,
) {
    let turn = state.turn;
    let p = state.players.get_mut(player_id);
    match zone {
        CardZone::Deck => {
            if position == ZonePosition::Top {
                p.deck.insert(0, card);
            } else {
                p.deck.push(card);
            }
        }
        CardZone::Hand => {
            if position == ZonePosition::Top {
                p.hand.insert(0, card);
            } else {
                p.hand.push(card);
            }
        }
        CardZone::Life => {
            if position == ZonePosition::Top {
                p.life.insert(0, card);
            } else {
                p.life.push(card);
            }
        }
        CardZone::Trash => {
            if position == ZonePosition::Top {
                p.trash.insert(0, card);
            } else {
                p.trash.push(card);
            }
        }
        CardZone::Stage => {
            p.stage = Some(crate::model::StageCard {
                instance_id: card.instance_id,
                card_number: card.card_number,
                face_up: card.face_up,
                rested,
            });
        }
        CardZone::Board => {
            let bc = BoardCard {
                instance_id: card.instance_id,
                card_number: card.card_number,
                face_up: card.face_up,
                rested,
                played_turn: Some(turn),
                attached_don: Some(Vec::new()),
                power_modifiers: Some(Vec::new()),
                cost_modifiers: None,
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
            };
            if position == ZonePosition::Top {
                p.board.insert(0, bc);
            } else {
                p.board.push(bc);
            }
        }
    }
}

pub fn ordered_zone_position_of(state: &GameState, instance_id: &str) -> Option<&'static str> {
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if let Some(idx) = p.deck.iter().position(|c| c.instance_id == instance_id) {
            return Some(if idx == 0 { "top" } else { "bottom" });
        }
        if let Some(idx) = p.life.iter().position(|c| c.instance_id == instance_id) {
            return Some(if idx == 0 { "top" } else { "bottom" });
        }
    }
    None
}

pub fn play_source_category(context: &MechanicContext, db: &CardDb) -> Option<String> {
    if context.via_trigger.unwrap_or(false) {
        return None;
    }
    db.get(&context.source.card_number)
        .map(|d| CardDb::category_str(d.category).to_string())
}

pub fn new_board_card(instance_id: String, card_number: String, rested: bool, played_turn: u32, rush_until_turn: Option<u32>) -> BoardCard {
    BoardCard {
        instance_id,
        card_number,
        face_up: None,
        rested,
        played_turn: Some(played_turn),
        attached_don: Some(Vec::new()),
        power_modifiers: Some(Vec::new()),
        cost_modifiers: None,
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
        rush_until_turn,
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
    }
}

pub fn play_onto_board(
    state: &mut GameState,
    player_id: PlayerId,
    instance_id: &str,
    rested: bool,
    context: &MechanicContext,
    db: &CardDb,
) -> (Vec<Value>, Vec<MechanicSignal>) {
    let located = find_card_zone(state, instance_id);
    if located.is_none() && instance_id == context.source.instance_id {
        forget_once_per_turn_uses(state, &context.source.instance_id);
        let turn = state.turn;
        state.players.get_mut(player_id).board.push(new_board_card(
            context.source.instance_id.clone(),
            context.source.card_number.clone(),
            rested,
            turn,
            None,
        ));
        return (
            vec![json!({
                "type": "card-played",
                "playerId": player_id.as_str(),
                "cardInstanceId": context.source.instance_id,
                "cardNumber": context.source.card_number,
            })],
            vec![MechanicSignal::CardPlayed {
                card: context.source.clone(),
                player_id,
                by_source_category: play_source_category(context, db),
            }],
        );
    }
    let (card, owner_id, from) = remove_card(state, instance_id);
    if owner_id != player_id {
        panic!("INVALID_PLAY_OWNER: {instance_id}");
    }
    forget_once_per_turn_uses(state, &card.instance_id);
    let rush = if from == CardZone::Trash && trash_play_grants_rush(state, player_id, &card.card_number, db) {
        Some(state.turn)
    } else {
        None
    };
    let turn = state.turn;
    state.players.get_mut(player_id).board.push(new_board_card(
        card.instance_id.clone(),
        card.card_number.clone(),
        rested,
        turn,
        rush,
    ));
    let moved_card = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: None,
    };
    let mut events = Vec::new();
    if from != CardZone::Hand {
        events.push(json!({
            "type": "card-moved",
            "playerId": player_id.as_str(),
            "cardInstanceId": card.instance_id,
            "cardNumber": card.card_number,
            "from": zone_str(from),
            "to": "board",
            "sourceCardNumber": context.source.card_number,
        }));
    }
    events.push(json!({
        "type": "card-played",
        "playerId": player_id.as_str(),
        "cardInstanceId": card.instance_id,
        "cardNumber": card.card_number,
    }));
    let signals = vec![
        MechanicSignal::CardMoved {
            card: moved_card.clone(),
            card_snapshot: None,
            owner_id,
            from,
            to: CardZone::Board,
            source_card_number: None,
            source_player_id: None,
            by_leader_attack: false,
            ko: false,
        },
        MechanicSignal::CardPlayed {
            card: moved_card,
            player_id,
            by_source_category: play_source_category(context, db),
        },
    ];
    (events, signals)
}

pub fn card_number_of_id(state: &GameState, instance_id: &str) -> Option<String> {
    find_instance_card_number(state, instance_id)
}

pub struct ExecStepContext<'a> {
    pub state: &'a mut GameState,
    pub execution: MechanicExecution,
    pub events: Vec<Value>,
    pub signals: Vec<MechanicSignal>,
    pub db: &'a CardDb,
}

impl<'a> ExecStepContext<'a> {
    pub fn execute_nested(
        &mut self,
        context: MechanicContext,
        program: &MechanicProgram,
    ) -> MechanicResult {
        super::execute_mechanic_program(self.state, context, program, self.db, std::collections::BTreeMap::new())
    }
}
