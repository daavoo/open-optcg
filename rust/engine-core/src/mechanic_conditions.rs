use crate::base_power::{stored_base_power, with_base_power_setter};
use crate::card_db::CardDb;
use crate::don::{field_don_count, DON_CARD_NUMBER};
use crate::mechanic_dsl::{
    BattleTargetFilter, CardSelector, CardZone, CmpOp, Keyword, MechanicCondition, MechanicContext,
    MechanicEffect, MechanicExecution, MechanicProgram, OneOrManyZones, PlayerId, PlayerRef,
    PlayerRefOrEither, ZonePosition,
};
use crate::model::{BasePowerSetter, BoardCard, CardInstance, GameState};
use crate::static_eval::{
    board_card_power, card_base_power, cost_of, current_power, effects_negated,
    field_card_has_trigger, has_static_keyword, is_rest_immune,
};
use std::collections::{BTreeMap, HashSet};

pub const SOURCE_BINDING: &str = "source";

pub const REMOVABLE_ZONES: [CardZone; 6] = [
    CardZone::Deck,
    CardZone::Hand,
    CardZone::Life,
    CardZone::Board,
    CardZone::Trash,
    CardZone::Stage,
];

pub fn resolve_player(context: &MechanicContext, player_ref: PlayerRef) -> PlayerId {
    match player_ref {
        PlayerRef::Self_ => context.source_player_id,
        PlayerRef::Opponent => context.source_player_id.opponent(),
    }
}

pub fn resolve_player_or_either(context: &MechanicContext, p: PlayerRefOrEither) -> PlayerId {
    match p {
        PlayerRefOrEither::Self_ => context.source_player_id,
        PlayerRefOrEither::Opponent => context.source_player_id.opponent(),
        PlayerRefOrEither::Either => context.source_player_id,
    }
}

pub fn leader_battled_character_key(turn: u32, player_id: PlayerId) -> String {
    format!("{turn}:{}:leader-battled-character", player_id.as_str())
}

pub fn zone_cards(state: &GameState, player_id: PlayerId, zone: CardZone) -> Vec<CardInstance> {
    let player = state.players.get(player_id);
    match zone {
        CardZone::Deck => player.deck.clone(),
        CardZone::Hand => player.hand.clone(),
        CardZone::Life => player.life.clone(),
        CardZone::Trash => player.trash.clone(),
        CardZone::Board => player
            .board
            .iter()
            .map(|c| CardInstance {
                instance_id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
                face_up: c.face_up,
            })
            .collect(),
        CardZone::Stage => player
            .stage
            .as_ref()
            .map(|s| {
                vec![CardInstance {
                    instance_id: s.instance_id.clone(),
                    card_number: s.card_number.clone(),
                    face_up: s.face_up,
                }]
            })
            .unwrap_or_default(),
    }
}

pub fn find_card_zone(state: &GameState, instance_id: &str) -> Option<(PlayerId, CardZone)> {
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if p.deck.iter().any(|c| c.instance_id == instance_id) {
            return Some((pid, CardZone::Deck));
        }
        if p.hand.iter().any(|c| c.instance_id == instance_id) {
            return Some((pid, CardZone::Hand));
        }
        if p.life.iter().any(|c| c.instance_id == instance_id) {
            return Some((pid, CardZone::Life));
        }
        if p.board.iter().any(|c| c.instance_id == instance_id) {
            return Some((pid, CardZone::Board));
        }
        if p.trash.iter().any(|c| c.instance_id == instance_id) {
            return Some((pid, CardZone::Trash));
        }
        if p.stage.as_ref().is_some_and(|s| s.instance_id == instance_id) {
            return Some((pid, CardZone::Stage));
        }
    }
    None
}

pub fn find_instance_card_number(state: &GameState, instance_id: &str) -> Option<String> {
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if let Some(c) = p.deck.iter().find(|c| c.instance_id == instance_id) {
            return Some(c.card_number.clone());
        }
        if let Some(c) = p.hand.iter().find(|c| c.instance_id == instance_id) {
            return Some(c.card_number.clone());
        }
        if let Some(c) = p.life.iter().find(|c| c.instance_id == instance_id) {
            return Some(c.card_number.clone());
        }
        if let Some(c) = p.board.iter().find(|c| c.instance_id == instance_id) {
            return Some(c.card_number.clone());
        }
        if let Some(c) = p.trash.iter().find(|c| c.instance_id == instance_id) {
            return Some(c.card_number.clone());
        }
        if let Some(ref s) = p.stage {
            if s.instance_id == instance_id {
                return Some(s.card_number.clone());
            }
        }
    }
    None
}

#[derive(Debug, Clone)]
pub struct BattleParticipant {
    pub instance_id: String,
    pub card_number: String,
    pub is_leader: bool,
}

pub fn battle_participant(state: &GameState, player_id: PlayerId) -> Option<BattleParticipant> {
    let attack = state.active_attack.as_ref()?;
    let instance_id = if player_id == attack.attacker_player_id {
        &attack.attacker_instance_id
    } else if player_id == attack.defender_player_id {
        &attack.target_instance_id
    } else {
        return None;
    };
    if instance_id == &format!("{}-leader", player_id.as_str()) {
        return Some(BattleParticipant {
            instance_id: instance_id.clone(),
            card_number: state.players.get(player_id).leader_card_number.clone(),
            is_leader: true,
        });
    }
    let card = state
        .players
        .get(player_id)
        .board
        .iter()
        .find(|c| c.instance_id == *instance_id)?;
    Some(BattleParticipant {
        instance_id: instance_id.clone(),
        card_number: card.card_number.clone(),
        is_leader: false,
    })
}

pub fn battle_target_matches(
    filter: Option<&BattleTargetFilter>,
    participant: &BattleParticipant,
    db: &CardDb,
) -> bool {
    let Some(f) = filter else { return true };
    if let Some(is_leader) = f.is_leader {
        if is_leader != participant.is_leader {
            return false;
        }
    }
    if let Some(ref t) = f.card_type {
        if !db.has_card_type(&participant.card_number, t) {
            return false;
        }
    }
    if let Some(ref text) = f.type_including {
        if !db.has_card_type_including(&participant.card_number, text) {
            return false;
        }
    }
    if let Some(ref types) = f.any_of_types {
        if !types.iter().any(|t| db.has_card_type(&participant.card_number, t)) {
            return false;
        }
    }
    if let Some(ref name) = f.name {
        if !db.has_card_name(&participant.card_number, name) {
            return false;
        }
    }
    if let Some(ref any_of) = f.any_of {
        if !any_of.iter().any(|sub| battle_target_matches(Some(sub), participant, db)) {
            return false;
        }
    }
    true
}

pub fn board_card_attributes<'a>(
    state: &GameState,
    card: &'a BoardCard,
    db: &'a CardDb,
) -> Vec<&'a str> {
    let mut attrs = db.card_attributes(db.require(&card.card_number));
    if let Some(ref granted) = card.granted_attributes {
        if granted.expires_at_turn >= state.turn {
            for a in &granted.attributes {
                attrs.push(a.as_str());
            }
        }
    }
    attrs
}

pub fn don_power_applies(state: &GameState, player_id: PlayerId) -> bool {
    state.turn_player_id == player_id
}

pub fn is_rested(state: &GameState, player_id: PlayerId, card: &CardInstance) -> bool {
    if card.instance_id == format!("{}-leader", player_id.as_str()) {
        return state.players.get(player_id).leader_rested;
    }
    let player = state.players.get(player_id);
    if let Some(bc) = player.board.iter().find(|c| c.instance_id == card.instance_id) {
        return bc.rested;
    }
    if let Some(ref s) = player.stage {
        if s.instance_id == card.instance_id {
            return s.rested;
        }
    }
    false
}

fn defending_counter_power(state: &GameState, player_id: PlayerId, instance_id: &str) -> i64 {
    match state.active_attack {
        Some(ref attack)
            if player_id == attack.defender_player_id
                && instance_id == attack.target_instance_id =>
        {
            attack.counter_power
        }
        _ => 0,
    }
}

fn remembered_target_of(state: &GameState, context: &MechanicContext) -> Option<String> {
    let source = state
        .players
        .get(context.source_player_id)
        .board
        .iter()
        .find(|c| c.instance_id == context.source.instance_id)?;
    let noted = source.remembered_target.as_ref()?;
    if noted.turn == state.turn {
        Some(noted.instance_id.clone())
    } else {
        None
    }
}

pub fn given_don_of_binding(
    state: &GameState,
    execution: &MechanicExecution,
    binding: &str,
) -> i64 {
    let Some(instance_id) = execution.bindings.get(binding).and_then(|v| v.first()) else {
        return 0;
    };
    for pid in [PlayerId::P1, PlayerId::P2] {
        if let Some(card) = state
            .players
            .get(pid)
            .board
            .iter()
            .find(|c| c.instance_id == *instance_id)
        {
            return card.attached_don.as_ref().map_or(0, Vec::len) as i64;
        }
    }
    0
}

pub fn printed_cost_of_binding(
    state: &GameState,
    execution: &MechanicExecution,
    binding: &str,
    db: &CardDb,
) -> i64 {
    let Some(instance_id) = execution.bindings.get(binding).and_then(|v| v.first()) else {
        return 0;
    };
    let Some(cn) = find_instance_card_number(state, instance_id) else {
        return 0;
    };
    db.require(&cn).cost.unwrap_or(0)
}

pub fn stage_play(
    state: &GameState,
    instance_id: &str,
    context: &MechanicContext,
    db: &CardDb,
) -> bool {
    let Some((pid, zone)) = find_card_zone(state, instance_id) else {
        return instance_id == context.source.instance_id
            && db
                .get(&context.source.card_number)
                .is_some_and(|d| d.category == crate::static_dsl::CardCategory::Stage);
    };
    zone_cards(state, pid, zone)
        .iter()
        .find(|c| c.instance_id == instance_id)
        .is_some_and(|c| db.require(&c.card_number).category == crate::static_dsl::CardCategory::Stage)
}

pub fn event_play(state: &GameState, instance_id: &str, db: &CardDb) -> bool {
    let Some((pid, zone)) = find_card_zone(state, instance_id) else {
        return false;
    };
    zone_cards(state, pid, zone)
        .iter()
        .find(|c| c.instance_id == instance_id)
        .is_some_and(|c| db.require(&c.card_number).category == crate::static_dsl::CardCategory::Event)
}

fn board_card_has_keyword(
    state: &GameState,
    player_id: PlayerId,
    board: &BoardCard,
    keyword: Keyword,
    db: &CardDb,
) -> bool {
    if keyword == Keyword::Blocker
        && board
            .blocker_disabled_until_turn
            .is_some_and(|t| t >= state.turn)
    {
        return false;
    }
    let granted = match keyword {
        Keyword::Blocker => board.blocker_until_turn.is_some_and(|t| t >= state.turn),
        Keyword::Rush => board.rush_until_turn.is_some_and(|t| t >= state.turn),
        Keyword::RushCharacter => board
            .rush_character_until_turn
            .is_some_and(|t| t >= state.turn),
        Keyword::Unblockable => board.unblockable_until_turn.is_some_and(|t| t >= state.turn),
        Keyword::DoubleAttack | Keyword::Banish => {
            board.double_attack_until_turn.is_some_and(|t| t >= state.turn)
        }
    };
    if granted {
        return true;
    }
    let inst = CardInstance {
        instance_id: board.instance_id.clone(),
        card_number: board.card_number.clone(),
        face_up: board.face_up,
    };
    has_static_keyword(state, player_id, &inst, Some(board), keyword, db, false)
}

fn selector_zones(selector: &CardSelector) -> Vec<CardZone> {
    match &selector.zone {
        Some(OneOrManyZones::One(z)) => vec![*z],
        Some(OneOrManyZones::Many(zs)) => zs.clone(),
        None => Vec::new(),
    }
}

pub fn select_cards(
    state: &GameState,
    context: &MechanicContext,
    selector: &CardSelector,
    bindings: &BTreeMap<String, Vec<String>>,
    db: &CardDb,
) -> Vec<CardInstance> {
    if selector.player == Some(PlayerRefOrEither::Either) {
        let mut unlimited = selector.clone();
        unlimited.limit = None;
        unlimited.player = Some(PlayerRefOrEither::Self_);
        let mut both = select_cards(state, context, &unlimited, bindings, db);
        unlimited.player = Some(PlayerRefOrEither::Opponent);
        both.extend(select_cards(state, context, &unlimited, bindings, db));
        if let Some(limit) = selector.limit {
            both.truncate(limit.max(0) as usize);
        }
        return both;
    }
    let player_id = resolve_player_or_either(
        context,
        selector.player.unwrap_or(PlayerRefOrEither::Self_),
    );
    let zones = selector_zones(selector);
    let mut zone_of: BTreeMap<String, CardZone> = BTreeMap::new();
    let mut cards: Vec<CardInstance> = Vec::new();
    for &z in &zones {
        for c in zone_cards(state, player_id, z) {
            zone_of.insert(c.instance_id.clone(), z);
            cards.push(c);
        }
    }
    if context.via_trigger.unwrap_or(false) && zones.contains(&CardZone::Trash) {
        cards.retain(|c| c.instance_id != context.source.instance_id);
    }
    if selector.include_leader.unwrap_or(false) {
        cards.insert(
            0,
            CardInstance {
                instance_id: format!("{}-leader", player_id.as_str()),
                card_number: state.players.get(player_id).leader_card_number.clone(),
                face_up: None,
            },
        );
    }
    if let Some(ref b) = selector.binding {
        let bound: HashSet<&str> = bindings
            .get(b)
            .into_iter()
            .flat_map(|v| v.iter().map(String::as_str))
            .collect();
        cards.retain(|c| bound.contains(c.instance_id.as_str()));
    }
    if let Some(ref eb) = selector.exclude_binding {
        let chosen: HashSet<&str> = bindings
            .get(eb)
            .into_iter()
            .flat_map(|v| v.iter().map(String::as_str))
            .collect();
        cards.retain(|c| !chosen.contains(c.instance_id.as_str()));
    }
    if let Some(pos) = selector.position {
        let count = selector.position_count.unwrap_or(1).max(0) as usize;
        match pos {
            ZonePosition::Top => cards.truncate(count),
            ZonePosition::Bottom => {
                let start = cards.len().saturating_sub(count);
                cards = cards.split_off(start);
            }
            ZonePosition::Edge => {
                if cards.len() > 1 {
                    let first = cards[0].clone();
                    let last = cards.last().unwrap().clone();
                    cards = vec![first, last];
                }
            }
        }
    }

    let player_state = state.players.get(player_id);
    let mut matches: Vec<CardInstance> = cards
        .into_iter()
        .filter(|card| {
            let def = db.require(&card.card_number);
            let is_leader = card.instance_id == format!("{}-leader", player_id.as_str());
            let board_card = if zone_of.get(&card.instance_id) == Some(&CardZone::Board) {
                player_state
                    .board
                    .iter()
                    .find(|bc| bc.instance_id == card.instance_id)
            } else {
                None
            };
            let has_trigger = || match board_card {
                Some(bc) => field_card_has_trigger(state, &bc.instance_id, def, db),
                None => def.rules.has_trigger,
            };
            // A negated field card is treated as having none of its printed
            // effects (Bandai Q&A EB03-001#1: no [When Attacking]).
            let printed_clauses = || -> &[String] {
                match board_card {
                    Some(bc) if effects_negated(state, &bc.instance_id, db) => &[],
                    _ => &def.rules.clauses,
                }
            };
            let is_stage = zone_of.get(&card.instance_id) == Some(&CardZone::Stage);
            let has_rested_field = board_card.is_some() || is_stage;
            let attributes: Vec<&str> = match board_card {
                Some(bc) => board_card_attributes(state, bc, db),
                None => db.card_attributes(def),
            };
            let rested = is_rested(state, player_id, card);
            let eval_power = || {
                if has_rested_field || is_leader {
                    current_power(
                        state,
                        player_id,
                        &card.instance_id,
                        don_power_applies(state, player_id),
                        db,
                    ) + defending_counter_power(state, player_id, &card.instance_id)
                } else {
                    def.power.unwrap_or(0)
                }
            };
            let base_power = || match board_card {
                Some(bc) => card_base_power(state, player_id, card, Some(bc), db),
                None if is_leader => Some(
                    stored_base_power(player_state.leader_base_powers.as_deref(), state.turn)
                        .unwrap_or_else(|| def.power.unwrap_or(0)),
                ),
                None => def.power,
            };
            let eff_cost = || cost_of(state, player_id, card, board_card, db);

            // canBeTargeted
            if let Some(ref cat) = selector.category {
                if CardDb::category_str(def.category) != cat.as_str() {
                    return false;
                }
            }
            if let Some(ref t) = selector.card_type {
                if !db.has_card_type(&card.card_number, t) {
                    return false;
                }
            }
            if let Some(max_c) = selector.max_cost {
                if def.category != crate::static_dsl::CardCategory::Leader && eff_cost() > max_c {
                    return false;
                }
            }
            if let Some(min_c) = selector.min_cost {
                if def.category != crate::static_dsl::CardCategory::Leader && eff_cost() < min_c {
                    return false;
                }
            }
            if let Some(max_p) = selector.max_power {
                if base_power().is_none_or(|p| p > max_p) {
                    return false;
                }
            }
            if let Some(min_p) = selector.min_power {
                if base_power().is_none_or(|p| p < min_p) {
                    return false;
                }
            }
            if let Some(max_cp) = selector.max_current_power {
                if eval_power() > max_cp {
                    return false;
                }
            }
            if let Some(min_cp) = selector.min_current_power {
                if eval_power() < min_cp {
                    return false;
                }
            }
            if let Some(req_rested) = selector.rested {
                if rested != req_rested {
                    return false;
                }
            }
            if let Some(req_face_up) = selector.face_up {
                if card.face_up.unwrap_or(false) != req_face_up {
                    return false;
                }
            }
            if selector.exclude_source.unwrap_or(false)
                && card.instance_id == context.source.instance_id
            {
                return false;
            }
            if let Some(ref ti) = selector.type_including {
                if !db.has_card_type_including(&card.card_number, ti) {
                    return false;
                }
            }
            if let Some(min_bc) = selector.min_base_cost {
                if def.cost.unwrap_or(0) < min_bc {
                    return false;
                }
            }
            if let Some(max_bc) = selector.max_base_cost {
                if def.cost.unwrap_or(0) > max_bc {
                    return false;
                }
            }
            if let Some(ht) = selector.has_trigger {
                if has_trigger() != ht {
                    return false;
                }
            }
            if let Some(nbe) = selector.no_base_effect {
                let no_base = !(def.rules.has_printed_effect || def.rules.has_trigger);
                if no_base != nbe {
                    return false;
                }
            }
            if let Some(ref lc) = selector.lacks_clause {
                if printed_clauses().iter().any(|c| c == lc) {
                    return false;
                }
            }
            if let Some(ref hc) = selector.has_clause {
                if !printed_clauses().iter().any(|c| c == hc) {
                    return false;
                }
            }
            if let Some(ref en) = selector.exclude_name {
                if def.name == *en {
                    return false;
                }
            }
            if let Some(ref dfcb) = selector.different_color_from_binding {
                let ok = bindings
                    .get(dfcb)
                    .into_iter()
                    .flat_map(|v| v.iter())
                    .all(|inst_id| {
                        let Some(named) = find_instance_card_number(state, inst_id) else {
                            return true;
                        };
                        let theirs = &db.require(&named).colors;
                        !def.colors.iter().any(|c| theirs.contains(c))
                    });
                if !ok {
                    return false;
                }
            }
            if let Some(ref snab) = selector.same_name_as_binding {
                let ok = bindings
                    .get(snab)
                    .into_iter()
                    .flat_map(|v| v.iter())
                    .any(|inst_id| {
                        let Some(named) = find_instance_card_number(state, inst_id) else {
                            return false;
                        };
                        db.card_names(&named)
                            .iter()
                            .any(|n| db.has_card_name(&card.card_number, n))
                    });
                if !ok {
                    return false;
                }
            }
            if let Some(ref name) = selector.name {
                if !db.has_card_name(&card.card_number, name) {
                    return false;
                }
            }
            if let Some(ref any_of) = selector.any_of {
                let matched_any = any_of.iter().any(|clause| {
                    if let Some(z) = clause.zone {
                        if zone_of.get(&card.instance_id) != Some(&z) {
                            return false;
                        }
                    }
                    if let Some(ref name) = clause.name {
                        if !db.has_card_name(&card.card_number, name) {
                            return false;
                        }
                    }
                    if let Some(ref t) = clause.card_type {
                        if !db.has_card_type(&card.card_number, t) {
                            return false;
                        }
                    }
                    if let Some(ref ti) = clause.type_including {
                        if !db.has_card_type_including(&card.card_number, ti) {
                            return false;
                        }
                    }
                    if let Some(ref cat) = clause.category {
                        if CardDb::category_str(def.category) != cat.as_str() {
                            return false;
                        }
                    }
                    if let Some(ref color) = clause.color {
                        if !def.colors.contains(color) {
                            return false;
                        }
                    }
                    if let Some(ref attr) = clause.attribute {
                        if !attributes.contains(&attr.as_str()) {
                            return false;
                        }
                    }
                    if let Some(ht) = clause.has_trigger {
                        if has_trigger() != ht {
                            return false;
                        }
                    }
                    if let Some(mp) = clause.max_power {
                        if base_power().unwrap_or(0) > mp {
                            return false;
                        }
                    }
                    if let Some(mc) = clause.min_cost {
                        if eff_cost() < mc {
                            return false;
                        }
                    }
                    true
                });
                if !matched_any {
                    return false;
                }
            }
            if selector.can_rest == Some(true) {
                let locked = board_card
                    .and_then(|bc| bc.cannot_rest_until_turn)
                    .is_some_and(|t| t >= state.turn);
                if locked || rested {
                    return false;
                }
                if selector.player == Some(PlayerRefOrEither::Opponent)
                    && board_card.is_some_and(|bc| is_rest_immune(state, player_id, bc, db))
                {
                    return false;
                }
            }
            if let Some(kw) = selector.keyword {
                let has_kw = board_card
                    .is_some_and(|bc| board_card_has_keyword(state, player_id, bc, kw, db));
                if !has_kw {
                    return false;
                }
            }
            if selector.exclude_attack_target == Some(true)
                && state
                    .active_attack
                    .as_ref()
                    .is_some_and(|a| a.target_instance_id == card.instance_id)
            {
                return false;
            }
            if let Some(ref color) = selector.color {
                if !def.colors.contains(color) {
                    return false;
                }
            }
            if let Some(ref attr) = selector.attribute {
                if !attributes.contains(&attr.as_str()) {
                    return false;
                }
            }
            if let Some(min_gd) = selector.min_given_don {
                let gd = if is_leader {
                    player_state.leader_attached_don.len() as i64
                } else {
                    board_card.and_then(|bc| bc.attached_don.as_ref()).map_or(0, Vec::len) as i64
                };
                if gd < min_gd {
                    return false;
                }
            }
            if let Some(ref mcz) = selector.max_cost_from_zone_count {
                let max_cost: usize = match mcz.player {
                    PlayerRefOrEither::Either => {
                        zone_cards(state, resolve_player(context, PlayerRef::Self_), mcz.zone).len()
                            + zone_cards(state, resolve_player(context, PlayerRef::Opponent), mcz.zone).len()
                    }
                    other => zone_cards(state, resolve_player_or_either(context, other), mcz.zone).len(),
                };
                if eff_cost() > max_cost as i64 {
                    return false;
                }
            }
            if let Some(mcfd) = selector.max_cost_from_field_don {
                let max_cost = field_don_count(state, resolve_player_or_either(context, mcfd)) as i64;
                if eff_cost() > max_cost {
                    return false;
                }
            }
            if selector.remembered == Some(true)
                && remembered_target_of(state, context).as_deref() != Some(card.instance_id.as_str())
            {
                return false;
            }
            if selector.cost_equals_given_don == Some(true) {
                let gd = board_card
                    .and_then(|bc| bc.attached_don.as_ref())
                    .map_or(0, Vec::len) as i64;
                if eff_cost() != gd {
                    return false;
                }
            }
            true
        })
        .collect();

    if selector.include_active_don == Some(true) {
        let bound: Option<HashSet<&str>> = selector.binding.as_ref().map(|b| {
            bindings
                .get(b)
                .into_iter()
                .flat_map(|v| v.iter().map(String::as_str))
                .collect()
        });
        let excluded: HashSet<&str> = selector
            .exclude_binding
            .as_ref()
            .and_then(|eb| bindings.get(eb))
            .into_iter()
            .flat_map(|v| v.iter().map(String::as_str))
            .collect();
        for don_id in &player_state.active_don {
            if bound.as_ref().is_none_or(|b| b.contains(don_id.as_str()))
                && !excluded.contains(don_id.as_str())
            {
                matches.push(CardInstance {
                    instance_id: don_id.clone(),
                    card_number: DON_CARD_NUMBER.to_string(),
                    face_up: None,
                });
            }
        }
    }
    if let Some(limit) = selector.limit {
        matches.truncate(limit.max(0) as usize);
    }
    matches
}

pub fn base_card_power(state: &GameState, instance_id: &str, db: &CardDb) -> Option<i64> {
    for pid in [PlayerId::P1, PlayerId::P2] {
        if instance_id == format!("{}-leader", pid.as_str()) {
            let player = state.players.get(pid);
            return Some(
                stored_base_power(player.leader_base_powers.as_deref(), state.turn)
                    .unwrap_or_else(|| db.require(&player.leader_card_number).power.unwrap_or(0)),
            );
        }
    }
    for pid in [PlayerId::P1, PlayerId::P2] {
        if let Some(card) = state
            .players
            .get(pid)
            .board
            .iter()
            .find(|c| c.instance_id == instance_id)
        {
            return Some(
                stored_base_power(card.base_power_overrides.as_deref(), state.turn)
                    .unwrap_or_else(|| db.require(&card.card_number).power.unwrap_or(0)),
            );
        }
    }
    None
}

pub fn add_base_power_setter(
    state: &mut GameState,
    instance_id: &str,
    setter: BasePowerSetter,
    db: &CardDb,
) -> Option<(PlayerId, Option<i64>)> {
    let val = setter.value;
    let turn = state.turn;
    let mut found_owner: Option<PlayerId> = None;
    let mut is_leader = false;
    let mut card_cn = String::new();
    for pid in [PlayerId::P1, PlayerId::P2] {
        if instance_id == format!("{}-leader", pid.as_str()) {
            let p = state.players.get_mut(pid);
            p.leader_base_powers = Some(with_base_power_setter(
                p.leader_base_powers.as_deref(),
                setter.clone(),
                turn,
            ));
            found_owner = Some(pid);
            is_leader = true;
            card_cn = p.leader_card_number.clone();
            break;
        }
    }
    if found_owner.is_none() {
        for pid in [PlayerId::P1, PlayerId::P2] {
            let p = state.players.get_mut(pid);
            if let Some(card) = p.board.iter_mut().find(|c| c.instance_id == instance_id) {
                card.base_power_overrides = Some(with_base_power_setter(
                    card.base_power_overrides.as_deref(),
                    setter,
                    turn,
                ));
                found_owner = Some(pid);
                card_cn = card.card_number.clone();
                break;
            }
        }
    }
    let owner = found_owner?;
    let applied = if is_leader {
        let p = state.players.get(owner);
        stored_base_power(p.leader_base_powers.as_deref(), state.turn)
            .unwrap_or_else(|| db.require(&card_cn).power.unwrap_or(0))
    } else {
        let bc = state
            .players
            .get(owner)
            .board
            .iter()
            .find(|c| c.instance_id == instance_id)?;
        let inst = CardInstance {
            instance_id: bc.instance_id.clone(),
            card_number: bc.card_number.clone(),
            face_up: bc.face_up,
        };
        card_base_power(state, owner, &inst, Some(bc), db).unwrap_or(0)
    };
    let outranked = if applied > val { Some(applied) } else { None };
    Some((owner, outranked))
}

pub fn set_base_card_power(
    state: &mut GameState,
    instance_id: &str,
    value: i64,
    battle_scoped: bool,
    db: &CardDb,
) -> Option<(PlayerId, Option<i64>)> {
    let setter = BasePowerSetter {
        value,
        expires_at_turn: state.turn,
        battle_scoped: if battle_scoped { Some(true) } else { None },
    };
    add_base_power_setter(state, instance_id, setter, db)
}

pub fn current_power_of_board_card(
    state: &GameState,
    player_id: PlayerId,
    instance_id: &str,
    db: &CardDb,
) -> i64 {
    state
        .players
        .get(player_id)
        .board
        .iter()
        .find(|c| c.instance_id == instance_id)
        .map_or(0, |c| board_card_power(state, player_id, c, true, db))
}

fn cmp_op(op: CmpOp, lhs: i64, rhs: i64) -> bool {
    match op {
        CmpOp::Eq => lhs == rhs,
        CmpOp::Lte => lhs <= rhs,
        CmpOp::Gte => lhs >= rhs,
        CmpOp::Lt => lhs < rhs,
        CmpOp::Gt => lhs > rhs,
    }
}

pub fn condition_matches(
    state: &GameState,
    context: &MechanicContext,
    condition: &MechanicCondition,
    bindings: &BTreeMap<String, Vec<String>>,
    db: &CardDb,
) -> bool {
    match condition {
        MechanicCondition::CombinedLife { operator, value } => {
            let total = (state.players.p1.life.len() + state.players.p2.life.len()) as i64;
            if *operator == CmpOp::Lte {
                total <= *value
            } else {
                total >= *value
            }
        }
        MechanicCondition::LifeVersus { player, operator } => {
            let pid = resolve_player_or_either(context, *player);
            let mine = state.players.get(pid).life.len() as i64;
            let theirs = state.players.get(pid.opponent()).life.len() as i64;
            cmp_op(*operator, mine, theirs)
        }
        MechanicCondition::AllOf { conditions } => conditions
            .iter()
            .all(|inner| condition_matches(state, context, inner, bindings, db)),
        MechanicCondition::AnyOf { conditions } => conditions
            .iter()
            .any(|inner| condition_matches(state, context, inner, bindings, db)),
        MechanicCondition::HandCountVersus { player, operator, by } => {
            let pid = resolve_player_or_either(context, *player);
            let mine = state.players.get(pid).hand.len() as i64;
            let theirs = state.players.get(pid.opponent()).hand.len() as i64;
            let by = by.unwrap_or(1);
            if *operator == CmpOp::Lt {
                mine + by <= theirs
            } else {
                mine >= theirs + by
            }
        }
        MechanicCondition::CharacterCountVersus { player, operator, by } => {
            let pid = resolve_player_or_either(context, *player);
            let chars = |p: PlayerId| {
                state
                    .players
                    .get(p)
                    .board
                    .iter()
                    .filter(|c| db.require(&c.card_number).category == crate::static_dsl::CardCategory::Character)
                    .count() as i64
            };
            let mine = chars(pid);
            let theirs = chars(pid.opponent());
            let by = by.unwrap_or(1);
            if *operator == CmpOp::Lt {
                mine + by <= theirs
            } else {
                mine >= theirs + by
            }
        }
        MechanicCondition::TurnPlayer { player } => {
            state.turn_player_id == resolve_player_or_either(context, *player)
        }
        MechanicCondition::LeaderBattledCharacter { player } => {
            let pid = resolve_player_or_either(context, *player);
            let key = leader_battled_character_key(state.turn, pid);
            state.once_per_turn.iter().any(|k| k == &key)
        }
        MechanicCondition::SourcePlayedThisTurn {} => state
            .players
            .get(context.source_player_id)
            .board
            .iter()
            .find(|c| c.instance_id == context.source.instance_id)
            .is_some_and(|c| c.played_turn == Some(state.turn)),
        MechanicCondition::EventActivatedThisTurn { player, min_base_cost } => {
            let pid = resolve_player_or_either(context, *player);
            let Some(ref stamp) = state.events_activated_on_turn else {
                return false;
            };
            if stamp.turn != state.turn {
                return false;
            }
            let val = match pid {
                PlayerId::P1 => stamp.p1,
                PlayerId::P2 => stamp.p2,
            }
            .unwrap_or(-1);
            val >= *min_base_cost
        }
        MechanicCondition::CharacterKoedThisTurn { player } => {
            let pid = resolve_player_or_either(context, *player);
            state.character_koed_on_turn.as_ref().is_some_and(|c| {
                let recorded = match pid {
                    PlayerId::P1 => c.p1,
                    PlayerId::P2 => c.p2,
                };
                recorded == Some(state.turn as i64)
            })
        }
        MechanicCondition::SourceCost { operator, value } => {
            let pid = context.source_player_id;
            let Some(card) = state
                .players
                .get(pid)
                .board
                .iter()
                .find(|c| c.instance_id == context.source.instance_id)
            else {
                return false;
            };
            let inst = CardInstance {
                instance_id: card.instance_id.clone(),
                card_number: card.card_number.clone(),
                face_up: card.face_up,
            };
            let c = cost_of(state, pid, &inst, Some(card), db);
            if *operator == CmpOp::Lte {
                c <= *value
            } else {
                c >= *value
            }
        }
        MechanicCondition::SourceAttachedDon { operator, value } => {
            let pid = context.source_player_id;
            let attached = if context.source.instance_id == format!("{}-leader", pid.as_str()) {
                state.players.get(pid).leader_attached_don.len() as i64
            } else {
                state
                    .players
                    .get(pid)
                    .board
                    .iter()
                    .find(|c| c.instance_id == context.source.instance_id)
                    .and_then(|c| c.attached_don.as_ref())
                    .map(Vec::len)
                    .or_else(|| {
                        context
                            .source_snapshot
                            .as_ref()
                            .map(crate::mechanic_dsl::SourceSnapshot::attached_don_len)
                    })
                    .unwrap_or(0) as i64
            };
            if *operator == CmpOp::Lte {
                attached <= *value
            } else {
                attached >= *value
            }
        }
        MechanicCondition::EveryCharacterMatches { player, selector } => {
            let pid = resolve_player_or_either(context, *player);
            let chars: Vec<&BoardCard> = state
                .players
                .get(pid)
                .board
                .iter()
                .filter(|c| db.require(&c.card_number).category == crate::static_dsl::CardCategory::Character)
                .collect();
            if chars.is_empty() {
                return false;
            }
            let mut sel = selector.clone();
            sel.player = Some(*player);
            sel.zone = Some(OneOrManyZones::One(CardZone::Board));
            let matched: HashSet<String> = select_cards(state, context, &sel, bindings, db)
                .into_iter()
                .map(|c| c.instance_id)
                .collect();
            chars.iter().all(|c| matched.contains(&c.instance_id))
        }
        MechanicCondition::BattleTarget { filter } => {
            let Some(ref attack) = state.active_attack else {
                return false;
            };
            battle_participant(state, attack.defender_player_id)
                .is_some_and(|t| battle_target_matches(Some(filter), &t, db))
        }
        MechanicCondition::BattleAttacker { filter, attribute } => {
            let Some(ref attack) = state.active_attack else {
                return false;
            };
            let Some(attacker) = battle_participant(state, attack.attacker_player_id) else {
                return false;
            };
            if !battle_target_matches(Some(filter), &attacker, db) {
                return false;
            }
            let Some(ref attr) = attribute else {
                return true;
            };
            let board = state
                .players
                .get(attack.attacker_player_id)
                .board
                .iter()
                .find(|c| c.instance_id == attacker.instance_id);
            let attrs = match board {
                Some(bc) => board_card_attributes(state, bc, db),
                None => db.card_attributes(db.require(&attacker.card_number)),
            };
            attrs.contains(&attr.as_str())
        }
        MechanicCondition::DeckTopCost { player, value, operator } => {
            let pid = resolve_player_or_either(context, *player);
            let Some(top) = state.players.get(pid).deck.first() else {
                return false;
            };
            let Some(cost) = db.require(&top.card_number).cost else {
                return false;
            };
            match operator.unwrap_or(CmpOp::Eq) {
                CmpOp::Lte => cost <= *value,
                CmpOp::Gte => cost >= *value,
                _ => cost == *value,
            }
        }
        MechanicCondition::SelectorCostTotal { player, selector, operator, value } => {
            let sides: Vec<PlayerRefOrEither> = if *player == PlayerRefOrEither::Either {
                vec![PlayerRefOrEither::Self_, PlayerRefOrEither::Opponent]
            } else {
                vec![*player]
            };
            let total: i64 = sides
                .into_iter()
                .map(|p| {
                    let pid = resolve_player_or_either(context, p);
                    let mut sel = selector.clone();
                    sel.player = Some(p);
                    select_cards(state, context, &sel, bindings, db)
                        .into_iter()
                        .map(|c| {
                            let bc = state
                                .players
                                .get(pid)
                                .board
                                .iter()
                                .find(|bc| bc.instance_id == c.instance_id);
                            cost_of(state, pid, &c, bc, db)
                        })
                        .sum::<i64>()
                })
                .sum();
            if *operator == CmpOp::Lte {
                total <= *value
            } else {
                total >= *value
            }
        }
        MechanicCondition::SelectorCount { player, selector, operator, value, distinct_names } => {
            let sides: Vec<PlayerRefOrEither> = if *player == PlayerRefOrEither::Either {
                vec![PlayerRefOrEither::Self_, PlayerRefOrEither::Opponent]
            } else {
                vec![*player]
            };
            let mut matched = Vec::new();
            for p in sides {
                let mut sel = selector.clone();
                sel.player = Some(p);
                matched.extend(select_cards(state, context, &sel, bindings, db));
            }
            let total = if distinct_names.unwrap_or(false) {
                matched
                    .iter()
                    .map(|c| db.require(&c.card_number).name.as_str())
                    .collect::<HashSet<_>>()
                    .len() as i64
            } else {
                matched.len() as i64
            };
            match operator {
                CmpOp::Eq => total == *value,
                CmpOp::Lte => total <= *value,
                _ => total >= *value,
            }
        }
        MechanicCondition::SourceCurrentPower { operator, value } => {
            let owner = [PlayerId::P1, PlayerId::P2].into_iter().find(|&pid| {
                state
                    .players
                    .get(pid)
                    .board
                    .iter()
                    .any(|c| c.instance_id == context.source.instance_id)
            });
            let power = owner.map_or(0, |pid| {
                current_power_of_board_card(state, pid, &context.source.instance_id, db)
            });
            if *operator == CmpOp::Lte {
                power <= *value
            } else {
                power >= *value
            }
        }
        MechanicCondition::LeaderTypeIncluding { player, text } => {
            let pid = resolve_player_or_either(context, *player);
            db.has_card_type_including(&state.players.get(pid).leader_card_number, text)
        }
        MechanicCondition::RestedCards { player, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let owner = state.players.get(pid);
            let rested = (if owner.leader_rested { 1 } else { 0 })
                + owner.board.iter().filter(|c| c.rested).count()
                + (if owner.stage.as_ref().is_some_and(|s| s.rested) { 1 } else { 0 })
                + owner.rested_don.len();
            let rested = rested as i64;
            if *operator == CmpOp::Lte {
                rested <= *value
            } else {
                rested >= *value
            }
        }
        MechanicCondition::ActiveDon { player, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let active = state.players.get(pid).active_don.len() as i64;
            if *operator == CmpOp::Lte {
                active <= *value
            } else {
                active >= *value
            }
        }
        MechanicCondition::RestedDon { player, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let rested = state.players.get(pid).rested_don.len() as i64;
            if *operator == CmpOp::Lte {
                rested <= *value
            } else {
                rested >= *value
            }
        }
        MechanicCondition::DonDeck { player, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let count = state.players.get(pid).don_deck.len() as i64;
            if *operator == CmpOp::Lte {
                count <= *value
            } else {
                count >= *value
            }
        }
        MechanicCondition::LeaderPower { player, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let power = current_power(
                state,
                pid,
                &format!("{}-leader", pid.as_str()),
                don_power_applies(state, pid),
                db,
            );
            if *operator == CmpOp::Lte {
                power <= *value
            } else {
                power >= *value
            }
        }
        MechanicCondition::LeaderHasType { player, card_type } => {
            let pid = resolve_player_or_either(context, *player);
            db.has_card_type(&state.players.get(pid).leader_card_number, card_type)
        }
        MechanicCondition::LeaderHasName { player, name } => {
            let pid = resolve_player_or_either(context, *player);
            db.has_card_name(&state.players.get(pid).leader_card_number, name)
        }
        MechanicCondition::LeaderHasAttribute { player, attribute } => {
            let pid = resolve_player_or_either(context, *player);
            let leader = db.require(&state.players.get(pid).leader_card_number);
            db.card_attributes(leader).contains(&attribute.as_str())
        }
        MechanicCondition::LeaderHasColor { player, color } => {
            let pid = resolve_player_or_either(context, *player);
            db.require(&state.players.get(pid).leader_card_number)
                .colors
                .contains(color)
        }
        MechanicCondition::LeaderMulticolored { player } => {
            let pid = resolve_player_or_either(context, *player);
            db.require(&state.players.get(pid).leader_card_number)
                .colors
                .len()
                > 1
        }
        MechanicCondition::GivenDon { player, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let owner = state.players.get(pid);
            let given = (owner.leader_attached_don.len()
                + owner
                    .board
                    .iter()
                    .map(|c| c.attached_don.as_ref().map_or(0, Vec::len))
                    .sum::<usize>()) as i64;
            if *operator == CmpOp::Lte {
                given <= *value
            } else {
                given >= *value
            }
        }
        MechanicCondition::FieldDon { player, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let don = field_don_count(state, pid) as i64;
            if *operator == CmpOp::Lte {
                don <= *value
            } else {
                don >= *value
            }
        }
        MechanicCondition::FieldDonVersus { player, operator, by } => {
            let pid = resolve_player_or_either(context, *player);
            let own = field_don_count(state, pid) as i64;
            let other = field_don_count(state, pid.opponent()) as i64;
            let by = by.unwrap_or(1);
            match operator {
                CmpOp::Lte => own <= other,
                CmpOp::Lt => own + by <= other,
                CmpOp::Gt => own >= other + by,
                _ => own >= other,
            }
        }
        MechanicCondition::ZoneCount { player, zone, operator, value } => {
            let pid = resolve_player_or_either(context, *player);
            let count = zone_cards(state, pid, *zone).len() as i64;
            match operator {
                CmpOp::Eq => count == *value,
                CmpOp::Lte => count <= *value,
                _ => count >= *value,
            }
        }
    }
}

pub fn bare_gate_condition(program: &MechanicProgram) -> Option<&MechanicCondition> {
    match &program.effect {
        MechanicEffect::If { condition, .. } => Some(condition),
        _ => None,
    }
}

pub fn step_is_price_only(context: &MechanicContext, effect: &MechanicEffect, db: &CardDb) -> bool {
    match effect {
        MechanicEffect::ReturnDon { player, .. } | MechanicEffect::RestDon { player, .. } => {
            *player == PlayerRefOrEither::Self_
        }
        MechanicEffect::AttachDon { player, from, .. } => {
            *player == PlayerRefOrEither::Self_ && *from == crate::mechanic_dsl::AttachDonFrom::Active
        }
        MechanicEffect::GiveRestedDon { player, from, .. } => {
            *player == PlayerRefOrEither::Self_ && *from == Some(crate::mechanic_dsl::GiveDonFrom::Active)
        }
        MechanicEffect::Rest { binding } => {
            binding == SOURCE_BINDING && !db.when_rested.contains_key(&context.source.card_number)
        }
        MechanicEffect::Move { binding, to, .. } => {
            binding == SOURCE_BINDING
                && matches!(to.player, crate::mechanic_dsl::PlayerRefOrOwner::Self_ | crate::mechanic_dsl::PlayerRefOrOwner::Owner)
                && matches!(to.zone, CardZone::Trash | CardZone::Hand | CardZone::Deck)
        }
        _ => false,
    }
}
