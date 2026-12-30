use crate::action_costs::{effect_selects_nothing, payoff_bit, step_is_price_only};
use crate::types::{
    card_zone_str, keyword_index, keyword_str, restriction_index, ActionSemantics, EffectDuration,
    EffectOption, ExtendedActionCost, SemanticDestination,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::mechanic_choices::parse_gift_option;
use open_optcg_engine::mechanic_conditions::{
    battle_participant, condition_matches, resolve_player_or_either, select_cards, SOURCE_BINDING,
};
use open_optcg_engine::mechanic_dsl::{
    AttachDonFrom, AttachDonTarget, CardRestrictionKind, CardSelector, CardZone, CountOrAll,
    EndOfTurnAction, GiveDonFrom, Keyword, MechanicCondition, MechanicContext, MechanicEffect,
    MechanicPendingChoice, MechanicProgram, MoveDestination, OneOrManyZones, PlayerId,
    PlayerRefOrEither, PlayerRefOrOwner, PlayerRestriction, ZonePosition,
};
use open_optcg_engine::model::{GameState, PendingEffect};
use open_optcg_engine::static_eval::{current_power, has_keyword, has_leader_keyword};
use std::collections::BTreeMap;

fn merge_duration(
    left: Option<EffectDuration>,
    right: Option<EffectDuration>,
) -> Option<EffectDuration> {
    let rank = |d: EffectDuration| match d {
        EffectDuration::Battle => 1,
        EffectDuration::Turn => 2,
        EffectDuration::MultiTurn => 3,
        EffectDuration::Permanent => 4,
    };
    match (left, right) {
        (None, r) => r,
        (l, None) => l,
        (Some(l), Some(r)) => Some(if rank(r) > rank(l) { r } else { l }),
    }
}

fn duration_from_turns(expires_after_turns: i64) -> EffectDuration {
    if expires_after_turns <= 0 {
        EffectDuration::Turn
    } else {
        EffectDuration::MultiTurn
    }
}

fn add_kw(acc: &mut ActionSemantics, kw: Keyword) {
    if let Some(i) = keyword_index(keyword_str(kw)) {
        acc.keywords |= 1 << i;
    }
}

fn add_restriction(acc: &mut ActionSemantics, tag: &str) {
    if let Some(i) = restriction_index(tag) {
        acc.restrictions |= 1 << i;
    }
}

fn add_power_delta(acc: &mut ActionSemantics, delta: i64) {
    if delta == 0 {
        return;
    }
    acc.power_delta = Some(acc.power_delta.unwrap_or(0) + delta);
}

fn add_cost_delta(acc: &mut ActionSemantics, delta: i64) {
    if delta == 0 {
        return;
    }
    acc.cost_delta = Some(acc.cost_delta.unwrap_or(0) + delta);
}

fn get_cost_mut(acc: &mut ActionSemantics) -> &mut ExtendedActionCost {
    acc.cost.get_or_insert_with(ExtendedActionCost::default)
}

fn add_cost_returns(acc: &mut ActionSemantics, n: i64) {
    if n > 0 {
        get_cost_mut(acc).returns_don += n;
    }
}
fn add_cost_rests_don(acc: &mut ActionSemantics, n: i64) {
    if n > 0 {
        get_cost_mut(acc).rests_don += n;
    }
}
fn add_cost_trash_hand(acc: &mut ActionSemantics, n: i64) {
    if n > 0 {
        get_cost_mut(acc).trashes_from_hand += n;
    }
}
fn add_cost_rests_cards(acc: &mut ActionSemantics, n: i64) {
    if n > 0 {
        get_cost_mut(acc).rests_cards += n;
    }
}
fn add_cost_bounces_own(acc: &mut ActionSemantics, n: i64) {
    if n > 0 {
        get_cost_mut(acc).bounces_own += n;
    }
}
fn add_cost_life(acc: &mut ActionSemantics, n: i64) {
    if n > 0 {
        get_cost_mut(acc).takes_or_trashes_life += n;
    }
}
fn add_cost_mills(acc: &mut ActionSemantics, n: i64) {
    if n > 0 {
        get_cost_mut(acc).mills_deck += n;
    }
}

fn finalize(mut acc: ActionSemantics) -> Option<ActionSemantics> {
    if acc.power_delta == Some(0) {
        acc.power_delta = None;
    }
    if acc.cost_delta == Some(0) {
        acc.cost_delta = None;
    }
    if acc.cost.as_ref().is_some_and(ExtendedActionCost::is_empty) {
        acc.cost = None;
    }
    if acc.is_empty() {
        None
    } else {
        Some(acc)
    }
}

pub fn visible_token_instance_id(
    state: &GameState,
    viewer: PlayerId,
    instance_id: Option<&str>,
) -> Option<String> {
    let id = instance_id?;
    if id.is_empty() {
        return None;
    }
    if id == "p1-leader" || id == "p2-leader" {
        return Some(id.to_string());
    }
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if p.board.iter().any(|c| c.instance_id == id) {
            return Some(id.to_string());
        }
        if p.stage.as_ref().is_some_and(|s| s.instance_id == id) {
            return Some(id.to_string());
        }
    }
    if state
        .players
        .get(viewer)
        .hand
        .iter()
        .any(|c| c.instance_id == id)
    {
        return Some(id.to_string());
    }
    None
}

pub fn hidden_pick_position(state: &GameState, instance_id: &str) -> Option<(&'static str, Option<&'static str>)> {
    let blind_deck = match &state.pending_effect {
        Some(PendingEffect::MechanicChoice { choice, .. }) => match choice.as_ref() {
            MechanicPendingChoice::Cards { selector, .. } => {
                selector.position.is_some()
                    && match &selector.zone {
                        Some(OneOrManyZones::One(z)) => *z == CardZone::Deck,
                        Some(OneOrManyZones::Many(zs)) => zs.contains(&CardZone::Deck),
                        None => false,
                    }
            }
            _ => false,
        },
        _ => false,
    };
    for owner in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(owner);
        if blind_deck && p.deck.iter().any(|c| c.instance_id == instance_id) {
            let pos = if p.deck.first().is_some_and(|c| c.instance_id == instance_id) {
                Some("top")
            } else if p.deck.last().is_some_and(|c| c.instance_id == instance_id) {
                Some("bottom")
            } else {
                None
            };
            return Some(("deck", pos));
        }
        if p.life
            .iter()
            .any(|c| c.instance_id == instance_id && c.face_up != Some(true))
        {
            let pos = if p.life.first().is_some_and(|c| c.instance_id == instance_id) {
                Some("top")
            } else if p.life.last().is_some_and(|c| c.instance_id == instance_id) {
                Some("bottom")
            } else {
                None
            };
            return Some(("life", pos));
        }
    }
    None
}

pub fn is_hidden_pick_position(state: &GameState, instance_id: &str) -> bool {
    hidden_pick_position(state, instance_id).is_some()
}

fn visible_known_card_number(
    state: &GameState,
    viewer: PlayerId,
    instance_id: Option<&str>,
) -> Option<String> {
    let id = instance_id?;
    if id.is_empty() || is_hidden_pick_position(state, id) {
        return None;
    }
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if id == format!("{}-leader", pid.as_str()) {
            return Some(p.leader_card_number.clone());
        }
        if let Some(c) = p.board.iter().find(|c| c.instance_id == id) {
            return Some(c.card_number.clone());
        }
        if let Some(ref st) = p.stage {
            if st.instance_id == id {
                return Some(st.card_number.clone());
            }
        }
        if let Some(c) = p.trash.iter().find(|c| c.instance_id == id) {
            return Some(c.card_number.clone());
        }
        if let Some(c) = p
            .life
            .iter()
            .find(|c| c.face_up == Some(true) && c.instance_id == id)
        {
            return Some(c.card_number.clone());
        }
        if pid == viewer {
            if let Some(c) = p.hand.iter().find(|c| c.instance_id == id) {
                return Some(c.card_number.clone());
            }
        }
    }
    None
}

fn is_keyword_grant_redundant(
    state: &GameState,
    instance_id: &str,
    keyword: Keyword,
    expires_after_turns: i64,
    db: &CardDb,
) -> bool {
    let this_turn_expiry = expires_after_turns <= 0;
    for pid in [PlayerId::P1, PlayerId::P2] {
        let is_own_turn_expiry = this_turn_expiry && pid == state.turn_player_id;
        let p = state.players.get(pid);
        if instance_id == format!("{}-leader", pid.as_str()) {
            if matches!(keyword, Keyword::Rush | Keyword::RushCharacter) {
                return true;
            }
            if has_leader_keyword(state, pid, keyword, db) {
                return true;
            }
            if is_own_turn_expiry {
                if keyword == Keyword::Blocker {
                    return true;
                }
                if p.leader_rested
                    || p.leader_cannot_attack_until_turn
                        .is_some_and(|t| t >= state.turn)
                {
                    return true;
                }
            }
            return false;
        }
        let Some(card) = p.board.iter().find(|c| c.instance_id == instance_id) else {
            continue;
        };
        if has_keyword(state, pid, card, keyword, db) {
            return true;
        }
        let locked_or_rested = is_own_turn_expiry
            && (card.rested
                || card
                    .cannot_attack_until_turn
                    .is_some_and(|t| t >= state.turn));
        if keyword == Keyword::Rush {
            return card.played_turn.unwrap_or(0) < state.turn || locked_or_rested;
        }
        if keyword == Keyword::RushCharacter {
            return card.played_turn.unwrap_or(0) < state.turn
                || has_keyword(state, pid, card, Keyword::Rush, db)
                || locked_or_rested;
        }
        if is_own_turn_expiry && keyword == Keyword::Blocker {
            return true;
        }
        if is_own_turn_expiry {
            if locked_or_rested {
                return true;
            }
            let sick = card.played_turn.unwrap_or(0) >= state.turn
                && !has_keyword(state, pid, card, Keyword::Rush, db)
                && !has_keyword(state, pid, card, Keyword::RushCharacter, db);
            if sick && p.active_don.is_empty() {
                return true;
            }
        }
        return false;
    }
    false
}

fn field_power_of(state: &GameState, instance_id: Option<&str>, db: &CardDb) -> Option<i64> {
    let id = instance_id?;
    for pid in [PlayerId::P1, PlayerId::P2] {
        if id == format!("{}-leader", pid.as_str())
            || state.players.get(pid).board.iter().any(|c| c.instance_id == id)
        {
            return Some(current_power(
                state,
                pid,
                id,
                state.turn_player_id == pid,
                db,
            ));
        }
    }
    None
}

fn given_don_of(state: &GameState, instance_id: Option<&str>) -> i64 {
    let Some(id) = instance_id else { return 0 };
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        if id == format!("{}-leader", pid.as_str()) {
            return p.leader_attached_don.len() as i64;
        }
        if let Some(c) = p.board.iter().find(|c| c.instance_id == id) {
            return c.attached_don.as_ref().map_or(0, Vec::len) as i64;
        }
    }
    0
}

fn relative_side(
    viewer: PlayerId,
    controller: PlayerId,
    reference: PlayerRefOrOwner,
) -> &'static str {
    let resolved = match reference {
        PlayerRefOrOwner::Owner => return "owner",
        PlayerRefOrOwner::Self_ => controller,
        PlayerRefOrOwner::Opponent => controller.opponent(),
    };
    if resolved == viewer {
        "self"
    } else {
        "opponent"
    }
}

fn to_destination(
    viewer: PlayerId,
    controller: PlayerId,
    to: &MoveDestination,
    face_up: Option<bool>,
) -> SemanticDestination {
    let position = match to.position {
        Some(ZonePosition::Top) => Some("top"),
        Some(ZonePosition::Bottom) => Some("bottom"),
        _ => None,
    };
    SemanticDestination {
        zone: card_zone_str(to.zone),
        player: relative_side(viewer, controller, to.player),
        position,
        face_up,
    }
}

fn selector_has_opponent_hand_filter(sel: &CardSelector) -> bool {
    // Any filter field other than player/zone/limit counts as a hand filter.
    sel.include_leader.is_some()
        || sel.include_active_don.is_some()
        || sel.position.is_some()
        || sel.category.is_some()
        || sel.card_type.is_some()
        || sel.name.is_some()
        || sel.type_including.is_some()
        || sel.any_of.is_some()
        || sel.keyword.is_some()
        || sel.can_rest.is_some()
        || sel.exclude_attack_target.is_some()
        || sel.color.is_some()
        || sel.attribute.is_some()
        || sel.min_given_don.is_some()
        || sel.max_cost_from_zone_count.is_some()
        || sel.max_cost_from_field_don.is_some()
        || sel.cost_equals_given_don.is_some()
        || sel.remembered.is_some()
        || sel.min_cost.is_some()
        || sel.max_cost.is_some()
        || sel.min_base_cost.is_some()
        || sel.max_base_cost.is_some()
        || sel.max_power.is_some()
        || sel.min_power.is_some()
        || sel.max_current_power.is_some()
        || sel.min_current_power.is_some()
        || sel.has_trigger.is_some()
        || sel.no_base_effect.is_some()
        || sel.lacks_clause.is_some()
        || sel.has_clause.is_some()
        || sel.exclude_name.is_some()
        || sel.same_name_as_binding.is_some()
        || sel.different_color_from_binding.is_some()
        || sel.rested.is_some()
        || sel.face_up.is_some()
        || sel.exclude_source.is_some()
        || sel.binding.is_some()
        || sel.exclude_binding.is_some()
        || sel.position_count.is_some()
}

fn selector_is_public_to_viewer(
    viewer: PlayerId,
    controller: PlayerId,
    sel: &CardSelector,
    bindings: &BTreeMap<String, Vec<String>>,
) -> bool {
    if sel.binding.as_ref().is_some_and(|b| !bindings.contains_key(b))
        || sel
            .exclude_binding
            .as_ref()
            .is_some_and(|b| !bindings.contains_key(b))
        || sel
            .same_name_as_binding
            .as_ref()
            .is_some_and(|b| !bindings.contains_key(b))
        || sel
            .different_color_from_binding
            .as_ref()
            .is_some_and(|b| !bindings.contains_key(b))
    {
        return false;
    }
    let single = [CardZone::Board];
    let zones: &[CardZone] = match &sel.zone {
        Some(OneOrManyZones::One(z)) => std::slice::from_ref(z),
        Some(OneOrManyZones::Many(zs)) => zs.as_slice(),
        None => &single,
    };
    let player = sel.player.unwrap_or(PlayerRefOrEither::Self_);
    for &z in zones {
        if z == CardZone::Deck {
            return false;
        }
        if z == CardZone::Life && sel.face_up != Some(true) {
            return false;
        }
        if z == CardZone::Hand {
            let checks_opp_hand = match player {
                PlayerRefOrEither::Either => true,
                PlayerRefOrEither::Self_ => controller != viewer,
                PlayerRefOrEither::Opponent => controller.opponent() != viewer,
            };
            if checks_opp_hand && selector_has_opponent_hand_filter(sel) {
                return false;
            }
        }
    }
    true
}

fn condition_is_public_to_viewer(
    state: &GameState,
    viewer: PlayerId,
    context: &MechanicContext,
    cond: &MechanicCondition,
    bindings: &BTreeMap<String, Vec<String>>,
) -> bool {
    match cond {
        MechanicCondition::AnyOf { conditions } | MechanicCondition::AllOf { conditions } => {
            conditions
                .iter()
                .all(|c| condition_is_public_to_viewer(state, viewer, context, c, bindings))
        }
        MechanicCondition::DeckTopCost { player, .. } => {
            let owner = resolve_player_or_either(context, *player);
            let top = state.players.get(owner).deck.first();
            let known = if owner == viewer {
                &state.players.get(viewer).known_own_deck_top
            } else {
                &state.players.get(viewer).known_opponent_deck_top
            };
            matches!((top, known), (Some(t), Some(k)) if t.instance_id == k.instance_id)
        }
        MechanicCondition::SelectorCount {
            player, selector, ..
        }
        | MechanicCondition::SelectorCostTotal {
            player, selector, ..
        } => {
            let mut full = selector.clone();
            full.player = Some(*player);
            selector_is_public_to_viewer(viewer, context.source_player_id, &full, bindings)
        }
        _ => true,
    }
}

fn record_target_from_binding(
    acc: &mut ActionSemantics,
    state: &GameState,
    viewer: PlayerId,
    binding: &str,
    bindings: &BTreeMap<String, Vec<String>>,
) -> Option<String> {
    let first = bindings.get(binding).and_then(|v| v.first()).map(String::as_str);
    let visible = visible_token_instance_id(state, viewer, first);
    if let Some(ref vis) = visible {
        if binding != SOURCE_BINDING && acc.target_instance_id.is_none() {
            acc.target_instance_id = Some(vis.clone());
        }
    }
    visible
}

fn record_self_payment_step(
    acc: &mut ActionSemantics,
    context: &MechanicContext,
    step: &MechanicEffect,
    db: &CardDb,
) -> bool {
    if let MechanicEffect::ReturnDon { player, count, .. } = step {
        if *player == PlayerRefOrEither::Self_ {
            add_cost_returns(acc, *count);
            return true;
        }
    }
    if let MechanicEffect::RestDon { player, count } = step {
        if *player == PlayerRefOrEither::Self_ {
            add_cost_rests_don(acc, *count);
            return true;
        }
    }
    if let MechanicEffect::TrashTop { player, count, .. } = step {
        if *player == PlayerRefOrEither::Self_ {
            add_cost_mills(acc, *count);
            return true;
        }
    }
    if !step_is_price_only(context, step, db) {
        return false;
    }
    match step {
        MechanicEffect::Rest { .. } => {
            add_cost_rests_cards(acc, 1);
            true
        }
        MechanicEffect::Move { to, .. } => {
            if matches!(to.zone, CardZone::Hand | CardZone::Trash | CardZone::Deck) {
                add_cost_bounces_own(acc, 1);
            }
            true
        }
        MechanicEffect::Choose {
            selector,
            min,
            effect,
            ..
        } => {
            let count = (*min).max(1);
            let zone = match &selector.zone {
                Some(OneOrManyZones::One(z)) => Some(*z),
                Some(OneOrManyZones::Many(zs)) => zs.first().copied(),
                None => None,
            };
            if zone == Some(CardZone::Hand) && matches!(effect.as_ref(), MechanicEffect::Move { .. })
            {
                add_cost_trash_hand(acc, count);
                return true;
            }
            if zone == Some(CardZone::Life) {
                add_cost_life(acc, count);
                return true;
            }
            if matches!(effect.as_ref(), MechanicEffect::Rest { .. }) {
                add_cost_rests_cards(acc, count);
                return true;
            }
            if matches!(effect.as_ref(), MechanicEffect::Move { .. }) {
                add_cost_bounces_own(acc, count);
                return true;
            }
            true
        }
        MechanicEffect::Select {
            selector,
            count,
            effect,
            ..
        } => {
            let n = match count {
                CountOrAll::Count(c) => *c,
                CountOrAll::All(_) => 1,
            };
            let zone = match &selector.zone {
                Some(OneOrManyZones::One(z)) => Some(*z),
                Some(OneOrManyZones::Many(zs)) => zs.first().copied(),
                None => None,
            };
            if zone == Some(CardZone::Hand) && matches!(effect.as_ref(), MechanicEffect::Move { .. })
            {
                add_cost_trash_hand(acc, n);
                return true;
            }
            if zone == Some(CardZone::Life) {
                add_cost_life(acc, n);
                return true;
            }
            if matches!(effect.as_ref(), MechanicEffect::Rest { .. }) {
                add_cost_rests_cards(acc, n);
                return true;
            }
            if matches!(effect.as_ref(), MechanicEffect::Move { .. }) {
                add_cost_bounces_own(acc, n);
                return true;
            }
            true
        }
        _ => true,
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_effect_semantics(
    acc: &mut ActionSemantics,
    state: &GameState,
    viewer: PlayerId,
    context: &MechanicContext,
    effect: &MechanicEffect,
    bindings: &BTreeMap<String, Vec<String>>,
    db: &CardDb,
    depth: usize,
) {
    if depth > 16 {
        return;
    }
    let controller = context.source_player_id;
    let is_self = |p: PlayerRefOrEither| resolve_player_or_either(context, p) == viewer;

    match effect {
        MechanicEffect::Sequence { effects } => {
            for (idx, step) in effects.iter().enumerate() {
                let has_later = idx + 1 < effects.len();
                if has_later && record_self_payment_step(acc, context, step, db) {
                    continue;
                }
                if idx == 0 && has_later {
                    if let MechanicEffect::Choose {
                        selector,
                        bind,
                        min,
                        effect: inner,
                        ..
                    } = step
                    {
                        if selector.player == Some(PlayerRefOrEither::Self_)
                            && matches!(selector.zone, Some(OneOrManyZones::One(CardZone::Hand)))
                        {
                            if let MechanicEffect::Move { binding, to, .. } = inner.as_ref() {
                                if binding == bind && to.zone == CardZone::Trash {
                                    add_cost_trash_hand(acc, (*min).max(1));
                                    continue;
                                }
                            }
                        }
                    }
                }
                collect_effect_semantics(
                    acc,
                    state,
                    viewer,
                    context,
                    step,
                    bindings,
                    db,
                    depth + 1,
                );
            }
        }
        MechanicEffect::If {
            condition,
            then,
            else_branch,
        } => {
            if condition_is_public_to_viewer(state, viewer, context, condition, bindings) {
                let taken = if condition_matches(state, context, condition, bindings, db) {
                    Some(then.as_ref())
                } else {
                    else_branch.as_deref()
                };
                if let Some(t) = taken {
                    collect_effect_semantics(
                        acc,
                        state,
                        viewer,
                        context,
                        t,
                        bindings,
                        db,
                        depth + 1,
                    );
                }
                return;
            }
            collect_effect_semantics(acc, state, viewer, context, then, bindings, db, depth + 1);
            if let Some(eb) = else_branch {
                collect_effect_semantics(
                    acc,
                    state,
                    viewer,
                    context,
                    eb,
                    bindings,
                    db,
                    depth + 1,
                );
            }
        }
        MechanicEffect::Optional { effect: inner, .. } => {
            collect_effect_semantics(acc, state, viewer, context, inner, bindings, db, depth + 1);
        }
        MechanicEffect::Choice { branches, .. } => {
            let was_inert = acc.inert;
            let mut saw_branch = false;
            let mut any_live = false;
            for b in branches {
                let Some(ref be) = b.effect else { continue };
                saw_branch = true;
                acc.inert = false;
                collect_effect_semantics(acc, state, viewer, context, be, bindings, db, depth + 1);
                if !acc.inert {
                    any_live = true;
                }
            }
            acc.inert = if was_inert {
                true
            } else {
                saw_branch && !any_live
            };
        }
        MechanicEffect::Choose {
            selector,
            bind,
            min,
            effect: inner,
            ..
        } => {
            let mut owned;
            let next_bindings = if !bindings.contains_key(bind)
                && selector_is_public_to_viewer(viewer, controller, selector, bindings)
            {
                let cands = select_cards(state, context, selector, bindings, db);
                if cands.len() == 1 {
                    owned = bindings.clone();
                    owned.insert(bind.clone(), vec![cands[0].instance_id.clone()]);
                    &owned
                } else {
                    bindings
                }
            } else {
                bindings
            };
            if selector.player == Some(PlayerRefOrEither::Self_)
                && matches!(selector.zone, Some(OneOrManyZones::One(CardZone::Hand)))
            {
                if let MechanicEffect::Sequence { effects: steps } = inner.as_ref() {
                    if steps.len() > 1 {
                        if let MechanicEffect::Move { binding, to, .. } = &steps[0] {
                            if binding == bind && to.zone == CardZone::Trash {
                                add_cost_trash_hand(acc, (*min).max(1));
                                for step in &steps[1..] {
                                    collect_effect_semantics(
                                        acc,
                                        state,
                                        viewer,
                                        context,
                                        step,
                                        next_bindings,
                                        db,
                                        depth + 1,
                                    );
                                }
                                return;
                            }
                        }
                    }
                }
            }
            collect_effect_semantics(
                acc,
                state,
                viewer,
                context,
                inner,
                next_bindings,
                db,
                depth + 1,
            );
        }
        MechanicEffect::Select {
            selector,
            bind,
            effect: inner,
            ..
        } => {
            let mut owned;
            let next_bindings = if !bindings.contains_key(bind)
                && selector_is_public_to_viewer(viewer, controller, selector, bindings)
            {
                let cands = select_cards(state, context, selector, bindings, db);
                if cands.len() == 1 {
                    owned = bindings.clone();
                    owned.insert(bind.clone(), vec![cands[0].instance_id.clone()]);
                    &owned
                } else {
                    bindings
                }
            } else {
                bindings
            };
            collect_effect_semantics(
                acc,
                state,
                viewer,
                context,
                inner,
                next_bindings,
                db,
                depth + 1,
            );
        }
        MechanicEffect::BindBattleTarget {
            player,
            bind,
            effect: inner,
        } => {
            let pid = resolve_player_or_either(context, *player);
            let mut owned;
            let next_bindings = if let Some(part) = battle_participant(state, pid) {
                owned = bindings.clone();
                owned.insert(bind.clone(), vec![part.instance_id]);
                &owned
            } else {
                bindings
            };
            collect_effect_semantics(
                acc,
                state,
                viewer,
                context,
                inner,
                next_bindings,
                db,
                depth + 1,
            );
        }
        MechanicEffect::PickFromHand { effect: inner, .. } => {
            collect_effect_semantics(acc, state, viewer, context, inner, bindings, db, depth + 1);
        }
        MechanicEffect::ReturnDonChoice {
            player,
            min,
            effect: inner,
            ..
        } => {
            let n = (*min).max(1);
            if *player == PlayerRefOrEither::Self_ {
                add_cost_returns(acc, n);
            } else {
                acc.denies_opponent_don += n;
            }
            collect_effect_semantics(acc, state, viewer, context, inner, bindings, db, depth + 1);
        }
        MechanicEffect::LookAt { .. }
        | MechanicEffect::Reveal { .. }
        | MechanicEffect::RevealDeckTop { .. } => {
            acc.payoffs |= payoff_bit("search");
        }
        MechanicEffect::OrderToBottom { to, .. } => {
            acc.payoffs |= payoff_bit("search");
            if acc.destination.is_none() {
                acc.destination = Some(to_destination(viewer, controller, to, None));
            }
        }
        MechanicEffect::ShuffleDeck { .. }
        | MechanicEffect::RememberTarget { .. }
        | MechanicEffect::SpendOncePerTurn { .. } => {}
        MechanicEffect::Draw { .. } => {
            acc.payoffs |= payoff_bit("draw");
        }
        MechanicEffect::Play {
            binding, rested, ..
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("play");
            if rested.unwrap_or(false) {
                acc.plays_rested = true;
            }
        }
        MechanicEffect::KnockOut { binding, .. } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("knock-out");
        }
        MechanicEffect::Rest { binding } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("rest");
        }
        MechanicEffect::RestOpponentCards {
            count, don_only, ..
        } => {
            acc.payoffs |= payoff_bit("rest");
            if don_only.unwrap_or(false) {
                acc.denies_opponent_don += *count;
            }
        }
        MechanicEffect::Update {
            binding, rested, ..
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= match rested {
                Some(false) => payoff_bit("set-active"),
                Some(true) => payoff_bit("rest"),
                None => payoff_bit("other"),
            };
        }
        MechanicEffect::Move {
            binding,
            to,
            face_up,
            ..
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= match to.zone {
                CardZone::Hand => payoff_bit("to-hand"),
                CardZone::Life => payoff_bit("to-life"),
                CardZone::Deck => payoff_bit("to-deck"),
                CardZone::Trash => payoff_bit("trash"),
                _ => payoff_bit("other"),
            };
            if acc.destination.is_none() {
                acc.destination = Some(to_destination(viewer, controller, to, *face_up));
            }
        }
        MechanicEffect::DeckTopToLifeAtEndOfTurn { player, .. } => {
            acc.payoffs |= payoff_bit("to-life");
            if acc.destination.is_none() {
                acc.destination = Some(SemanticDestination {
                    zone: "life",
                    player: if is_self(*player) { "self" } else { "opponent" },
                    position: Some("top"),
                    face_up: None,
                });
            }
        }
        MechanicEffect::TrashTop { .. } | MechanicEffect::TrashHandDownTo { .. } => {
            acc.payoffs |= payoff_bit("trash");
        }
        MechanicEffect::TrashLifeDownTo { player, size } => {
            acc.payoffs |= payoff_bit("trash");
            if !is_self(*player) {
                let opp_life =
                    state.players.get(resolve_player_or_either(context, *player)).life.len() as i64;
                acc.deals_life_damage += (opp_life - *size).max(1);
            }
        }
        MechanicEffect::ModifyPower {
            binding,
            amount,
            expires_after_turns,
            per_given_don_of,
            per_cards,
            per_cost_of,
            ..
        } => {
            let target = record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("power");
            let mut amt = *amount;
            if let Some(ref pgd) = per_given_don_of {
                let ref_id = bindings.get(pgd).and_then(|v| v.first()).map(String::as_str);
                amt *= given_don_of(state, ref_id);
            } else if let Some(ref pc) = per_cards {
                let count = bindings.get(&pc.binding).map_or(1, Vec::len) as i64;
                let each = pc.each.max(1);
                amt = *amount * (count / each);
            } else if let Some(ref pco) = per_cost_of {
                let ref_id = bindings.get(pco).and_then(|v| v.first()).map(String::as_str);
                let num = visible_known_card_number(state, viewer, ref_id);
                let printed = num
                    .as_deref()
                    .and_then(|n| db.get(n))
                    .and_then(|d| d.cost)
                    .unwrap_or(0);
                amt *= printed;
            }
            add_power_delta(acc, amt);
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
            if target.is_none() && binding == SOURCE_BINDING && acc.target_instance_id.is_none() {
                acc.target_instance_id =
                    visible_token_instance_id(state, viewer, Some(&context.source.instance_id));
            }
        }
        MechanicEffect::BattlePower {
            player,
            binding,
            amount,
            per_card,
            ..
        } => {
            acc.payoffs |= payoff_bit("power");
            let bound = binding
                .as_ref()
                .and_then(|b| bindings.get(b))
                .and_then(|v| v.first())
                .map(String::as_str);
            let part = battle_participant(state, resolve_player_or_either(context, *player));
            let target_id = bound.or_else(|| part.as_ref().map(|p| p.instance_id.as_str()));
            if let Some(tid) = target_id {
                if acc.target_instance_id.is_none() {
                    acc.target_instance_id = visible_token_instance_id(state, viewer, Some(tid));
                }
            }
            let mult = per_card
                .as_ref()
                .map_or(1, |b| bindings.get(b).map_or(1, Vec::len) as i64);
            add_power_delta(acc, *amount * mult);
            acc.duration = merge_duration(acc.duration, Some(EffectDuration::Battle));
        }
        MechanicEffect::SetLeaderBasePower {
            player,
            value,
            expires_after_turns,
            ..
        } => {
            acc.payoffs |= payoff_bit("power");
            acc.sets_base_power = true;
            let pid = resolve_player_or_either(context, *player);
            let leader_id = format!("{}-leader", pid.as_str());
            if acc.target_instance_id.is_none() {
                acc.target_instance_id = Some(leader_id.clone());
            }
            let cur = field_power_of(state, Some(&leader_id), db);
            add_power_delta(acc, cur.map_or(*value, |c| *value - c));
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
        }
        MechanicEffect::SetBasePower {
            binding,
            value,
            expires_after_turns,
            ..
        } => {
            let target = record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("power");
            acc.sets_base_power = true;
            let cur = field_power_of(state, target.as_deref(), db);
            add_power_delta(acc, cur.map_or(*value, |c| *value - c));
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
        }
        MechanicEffect::CopyPower {
            from,
            to,
            base,
            expires_after_turns,
        } => {
            let from_id = bindings.get(from).and_then(|v| v.first()).map(String::as_str);
            let to_id = record_target_from_binding(acc, state, viewer, to, bindings);
            acc.payoffs |= payoff_bit("power");
            if base.unwrap_or(false) {
                acc.sets_base_power = true;
            }
            if let (Some(fp), Some(tp)) = (
                field_power_of(state, from_id, db),
                field_power_of(state, to_id.as_deref(), db),
            ) {
                add_power_delta(acc, fp - tp);
            }
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
        }
        MechanicEffect::SwapBasePower { first, .. } => {
            record_target_from_binding(acc, state, viewer, first, bindings);
            acc.payoffs |= payoff_bit("power");
            acc.sets_base_power = true;
            acc.duration = merge_duration(acc.duration, Some(EffectDuration::Turn));
        }
        MechanicEffect::ModifyCost {
            binding,
            amount,
            expires_after_turns,
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("cost");
            add_cost_delta(acc, *amount);
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
        }
        MechanicEffect::DiscountNextPlay { amount, .. } => {
            acc.payoffs |= payoff_bit("cost");
            add_cost_delta(acc, -*amount);
            acc.duration = merge_duration(acc.duration, Some(EffectDuration::Turn));
        }
        MechanicEffect::GrantKeyword {
            binding,
            keyword,
            expires_after_turns,
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("keyword");
            add_kw(acc, *keyword);
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
            if let Some(bound) = bindings.get(binding) {
                if bound.is_empty()
                    || bound
                        .iter()
                        .all(|id| is_keyword_grant_redundant(state, id, *keyword, *expires_after_turns, db))
                {
                    acc.inert = true;
                }
            }
        }
        MechanicEffect::GrantAttackActive {
            binding,
            expires_after_turns,
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("keyword");
            acc.grants_attack_active = true;
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
            if let Some(bound) = bindings.get(binding) {
                if bound.is_empty() {
                    acc.inert = true;
                }
            }
        }
        MechanicEffect::GrantAttribute {
            binding,
            expires_after_turns,
            ..
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("keyword");
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
        }
        MechanicEffect::AddDon {
            player,
            count,
            rested,
            ..
        } => {
            acc.payoffs |= payoff_bit("don");
            if is_self(*player) {
                let (a, r) = acc.ramps.unwrap_or((0, 0));
                if *rested {
                    acc.ramps = Some((a, r + *count));
                } else {
                    acc.ramps = Some((a + *count, r));
                }
            }
        }
        MechanicEffect::ActivateDon { player, count }
        | MechanicEffect::ActivateDonAtEndOfTurn { player, count, .. } => {
            acc.payoffs |= payoff_bit("don");
            if is_self(*player) {
                let (a, r) = acc.ramps.unwrap_or((0, 0));
                acc.ramps = Some((a + *count, r));
            }
        }
        MechanicEffect::AddDonAtEndOfTurn { player, count } => {
            acc.payoffs |= payoff_bit("don");
            if is_self(*player) {
                let (a, r) = acc.ramps.unwrap_or((0, 0));
                acc.ramps = Some((a, r + *count));
            }
        }
        MechanicEffect::EqualizeDonAtEndOfTurn { .. } => {
            acc.payoffs |= payoff_bit("don");
        }
        MechanicEffect::AttachDon {
            player,
            target,
            count,
            from,
            ..
        } => {
            acc.payoffs |= payoff_bit("don");
            match target {
                AttachDonTarget::Leader(_) => {
                    if acc.target_instance_id.is_none() {
                        acc.target_instance_id = Some(format!(
                            "{}-leader",
                            resolve_player_or_either(context, *player).as_str()
                        ));
                    }
                }
                AttachDonTarget::Bound { binding, .. } => {
                    record_target_from_binding(acc, state, viewer, binding, bindings);
                }
            }
            if is_self(*player) {
                let (gc, ga) = acc.don_gift.unwrap_or((0, false));
                acc.don_gift = Some((gc + *count, ga || *from == AttachDonFrom::Active));
                if *from == AttachDonFrom::CostArea {
                    acc.denies_opponent_don += *count;
                }
            }
        }
        MechanicEffect::GiveRestedDon {
            player,
            count,
            from,
            ..
        } => {
            acc.payoffs |= payoff_bit("don");
            if is_self(*player) {
                let (gc, ga) = acc.don_gift.unwrap_or((0, false));
                acc.don_gift = Some((gc + *count, ga || *from == Some(GiveDonFrom::Active)));
            }
        }
        MechanicEffect::HoldDonFromRefresh { player, count }
        | MechanicEffect::RestDonAtNextMain { player, count } => {
            if !is_self(*player) {
                acc.payoffs |= payoff_bit("restrict");
                acc.denies_opponent_don += *count;
            } else {
                add_cost_rests_don(acc, *count);
            }
        }
        MechanicEffect::ReturnDon { player, count, .. }
        | MechanicEffect::ReturnGivenDon { player, count, .. } => {
            if !is_self(*player) {
                acc.payoffs |= payoff_bit("restrict");
                acc.denies_opponent_don += *count;
            } else {
                add_cost_returns(acc, *count);
            }
        }
        MechanicEffect::RestDon { player, count } => {
            if !is_self(*player) {
                acc.payoffs |= payoff_bit("restrict");
                acc.denies_opponent_don += *count;
            } else {
                add_cost_rests_don(acc, *count);
            }
        }
        MechanicEffect::Restrict {
            binding,
            restriction,
            expires_after_turns,
            ..
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("restrict");
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
            match restriction {
                CardRestrictionKind::CannotAttack | CardRestrictionKind::AttackTaxed => {
                    add_restriction(acc, "cannot-attack")
                }
                CardRestrictionKind::CannotRest => add_restriction(acc, "cannot-rest"),
                CardRestrictionKind::CannotRefresh => add_restriction(acc, "cannot-refresh"),
                CardRestrictionKind::CannotBlock => add_restriction(acc, "cannot-block"),
                _ => add_restriction(acc, "ko-immune"),
            }
        }
        MechanicEffect::RestrictPlayer {
            restriction,
            expires_after_turns,
            ..
        } => {
            acc.payoffs |= payoff_bit("restrict");
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
            match restriction {
                PlayerRestriction::OnPlayNegated => add_restriction(acc, "negate"),
                PlayerRestriction::LeaderCannotAttackCharacters
                | PlayerRestriction::CannotAttackLeaders => {
                    add_restriction(acc, "cannot-attack")
                }
                _ => add_restriction(acc, "player-lock"),
            }
        }
        MechanicEffect::Negate {
            binding,
            expires_after_turns,
            ..
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("restrict");
            add_restriction(acc, "negate");
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
        }
        MechanicEffect::DisableBlockers { .. } => {
            acc.payoffs |= payoff_bit("restrict");
            add_restriction(acc, "cannot-block");
            acc.duration = merge_duration(acc.duration, Some(EffectDuration::Battle));
        }
        MechanicEffect::InstallReplacement {
            expires_after_turns,
            ..
        } => {
            acc.payoffs |= payoff_bit("other");
            add_restriction(acc, "ko-immune");
            acc.duration = merge_duration(acc.duration, Some(duration_from_turns(*expires_after_turns)));
        }
        MechanicEffect::DealDamage { player, .. } => {
            acc.payoffs |= payoff_bit("other");
            if !is_self(*player) {
                acc.deals_life_damage += 1;
            } else {
                add_cost_life(acc, 1);
            }
        }
        MechanicEffect::RedirectAttack { binding } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            acc.payoffs |= payoff_bit("other");
            acc.redirects_attack = true;
            acc.duration = merge_duration(acc.duration, Some(EffectDuration::Battle));
        }
        MechanicEffect::ExtraTurn { .. } => {
            acc.payoffs |= payoff_bit("other");
            acc.extra_turn = true;
        }
        MechanicEffect::AtEndOfTurn {
            binding, action, ..
        } => {
            record_target_from_binding(acc, state, viewer, binding, bindings);
            if *action == EndOfTurnAction::SetActive {
                acc.payoffs |= payoff_bit("set-active");
            } else {
                acc.payoffs |= payoff_bit("to-deck");
            }
        }
        MechanicEffect::AtEndOfTurnEffect { effect: inner, .. } => {
            collect_effect_semantics(acc, state, viewer, context, inner, bindings, db, depth + 1);
        }
        MechanicEffect::ActivateEvent {
            binding, main_only, ..
        } => {
            let tid = bindings
                .get(binding)
                .and_then(|v| v.first())
                .map(String::as_str);
            let num = visible_known_card_number(state, viewer, tid);
            acc.payoffs |= payoff_bit("other");
            if let Some(cn) = num {
                let sub = if state.phase == open_optcg_engine::model::Phase::Counter
                    && !main_only.unwrap_or(false)
                {
                    db.counter_event.get(&cn).and_then(|p| p.program.as_ref())
                } else {
                    db.event_main.get(&cn).map(|p| &p.program)
                };
                if let Some(p) = sub {
                    collect_effect_semantics(
                        acc,
                        state,
                        viewer,
                        context,
                        &p.effect,
                        bindings,
                        db,
                        depth + 1,
                    );
                }
            }
        }
        MechanicEffect::ActivateTrigger { binding } => {
            let tid = bindings
                .get(binding)
                .and_then(|v| v.first())
                .map(String::as_str);
            let num = visible_known_card_number(state, viewer, tid);
            acc.payoffs |= payoff_bit("other");
            if let Some(cn) = num {
                if let Some(sub) = db.trigger.get(&cn) {
                    collect_effect_semantics(
                        acc,
                        state,
                        viewer,
                        context,
                        &sub.effect,
                        bindings,
                        db,
                        depth + 1,
                    );
                }
            }
        }
    }
}

pub fn play_card_semantics(
    post_play_state: &GameState,
    viewer: PlayerId,
    instance: &open_optcg_engine::model::CardInstance,
    live_programs: &[MechanicProgram],
    inert: bool,
    db: &CardDb,
) -> Option<ActionSemantics> {
    let mut acc = ActionSemantics::default();
    if inert {
        acc.inert = true;
        return finalize(acc);
    }
    let ctx = MechanicContext::from_card(viewer, instance.clone());
    let mut bindings = BTreeMap::new();
    bindings.insert(SOURCE_BINDING.to_string(), vec![instance.instance_id.clone()]);
    for p in live_programs {
        collect_effect_semantics(
            &mut acc,
            post_play_state,
            viewer,
            &ctx,
            &p.effect,
            &bindings,
            db,
            0,
        );
    }
    finalize(acc)
}

#[allow(clippy::too_many_arguments)]
pub fn activation_semantics(
    state: &GameState,
    viewer: PlayerId,
    source: &open_optcg_engine::model::CardInstance,
    program: Option<&MechanicProgram>,
    inert: bool,
    cost: Option<ExtendedActionCost>,
    ramps: Option<(i64, i64)>,
    don_gift: Option<(i64, bool)>,
    target_instance_id: Option<&str>,
    db: &CardDb,
) -> Option<ActionSemantics> {
    let mut acc = ActionSemantics {
        source_instance_id: visible_token_instance_id(state, viewer, Some(&source.instance_id)),
        target_instance_id: visible_token_instance_id(state, viewer, target_instance_id),
        inert,
        ..Default::default()
    };
    if let Some(c) = cost {
        add_cost_returns(&mut acc, c.returns_don);
        add_cost_rests_don(&mut acc, c.rests_don);
        add_cost_trash_hand(&mut acc, c.trashes_from_hand);
        add_cost_rests_cards(&mut acc, c.rests_cards);
        add_cost_bounces_own(&mut acc, c.bounces_own);
        add_cost_life(&mut acc, c.takes_or_trashes_life);
        add_cost_mills(&mut acc, c.mills_deck);
    }
    if let Some(p) = program {
        let ctx = MechanicContext::from_card(viewer, source.clone());
        let mut bindings = BTreeMap::new();
        bindings.insert(SOURCE_BINDING.to_string(), vec![source.instance_id.clone()]);
        collect_effect_semantics(&mut acc, state, viewer, &ctx, &p.effect, &bindings, db, 0);
    }
    if let Some((ra, rr)) = ramps {
        let (ca, cr) = acc.ramps.unwrap_or((0, 0));
        acc.ramps = Some((ca.max(ra), cr.max(rr)));
        acc.payoffs |= payoff_bit("don");
    }
    if let Some((gc, ga)) = don_gift {
        let (cg, cga) = acc.don_gift.unwrap_or((0, false));
        acc.don_gift = Some((cg.max(gc), cga || ga));
        acc.payoffs |= payoff_bit("don");
    }
    finalize(acc)
}

pub fn counter_semantics(
    state: &GameState,
    viewer: PlayerId,
    counter_power: i64,
    explicit_target: Option<&str>,
) -> Option<ActionSemantics> {
    let attacked = state.active_attack.as_ref().map(|a| a.target_instance_id.as_str());
    let target = explicit_target.or(attacked);
    let protects = explicit_target.is_none() || target == attacked;
    let mut acc = ActionSemantics {
        target_instance_id: visible_token_instance_id(state, viewer, target),
        counter_protects_target: if protects { 1 } else { -1 },
        payoffs: payoff_bit("power"),
        duration: Some(EffectDuration::Battle),
        inert: !protects,
        ..Default::default()
    };
    add_power_delta(&mut acc, counter_power);
    finalize(acc)
}

pub fn counter_event_semantics(
    state: &GameState,
    viewer: PlayerId,
    event_card: &open_optcg_engine::model::CardInstance,
    forecast_power: Option<i64>,
    db: &CardDb,
) -> Option<ActionSemantics> {
    let attacked = state.active_attack.as_ref().map(|a| a.target_instance_id.as_str());
    let mut acc = ActionSemantics {
        source_instance_id: visible_token_instance_id(state, viewer, Some(&event_card.instance_id)),
        target_instance_id: visible_token_instance_id(state, viewer, attacked),
        counter_protects_target: 1,
        duration: Some(EffectDuration::Battle),
        ..Default::default()
    };
    if let Some(fp) = forecast_power {
        if fp > 0 {
            acc.payoffs |= payoff_bit("power");
            add_power_delta(&mut acc, fp);
        }
    }
    if let Some(entry) = db.counter_event.get(&event_card.card_number) {
        if let Some(dm) = entry.don_minus {
            add_cost_returns(&mut acc, dm);
        }
        if let Some(th) = entry.trash_from_hand {
            add_cost_trash_hand(&mut acc, th);
        }
        if let Some(ref prog) = entry.program {
            let before_power = acc.power_delta;
            let ctx = MechanicContext::from_card(viewer, event_card.clone());
            let mut bindings = BTreeMap::new();
            bindings.insert(SOURCE_BINDING.to_string(), vec![event_card.instance_id.clone()]);
            collect_effect_semantics(&mut acc, state, viewer, &ctx, &prog.effect, &bindings, db, 0);
            if forecast_power.is_some() {
                acc.power_delta = before_power;
            }
        }
    }
    finalize(acc)
}

pub fn block_semantics(state: &GameState, viewer: PlayerId) -> Option<ActionSemantics> {
    let attacker = state
        .active_attack
        .as_ref()
        .map(|a| a.attacker_instance_id.as_str());
    let acc = ActionSemantics {
        target_instance_id: visible_token_instance_id(state, viewer, attacker),
        redirects_attack: true,
        duration: Some(EffectDuration::Battle),
        ..Default::default()
    };
    finalize(acc)
}

pub fn trigger_semantics(
    state: &GameState,
    viewer: PlayerId,
    card: &open_optcg_engine::model::CardInstance,
    option_id: &str,
    target_instance_id: Option<&str>,
    selects_nothing: bool,
    db: &CardDb,
) -> Option<ActionSemantics> {
    let mut acc = ActionSemantics::default();
    if option_id == "skip" {
        acc.payoffs |= payoff_bit("to-hand");
        acc.destination = Some(SemanticDestination {
            zone: "hand",
            player: "self",
            position: None,
            face_up: None,
        });
        return finalize(acc);
    }
    acc.target_instance_id = visible_token_instance_id(state, viewer, target_instance_id);
    acc.inert = selects_nothing;
    if let Some(prog) = db.trigger.get(&card.card_number) {
        let mut ctx = MechanicContext::from_card(viewer, card.clone());
        ctx.via_trigger = Some(true);
        let mut bindings = BTreeMap::new();
        bindings.insert(SOURCE_BINDING.to_string(), vec![card.instance_id.clone()]);
        collect_effect_semantics(&mut acc, state, viewer, &ctx, &prog.effect, &bindings, db, 0);
    }
    finalize(acc)
}

fn threatened_target_from_replacement_choice(
    state: &GameState,
    viewer: PlayerId,
    option_id: &str,
    branches: &[open_optcg_engine::mechanic_dsl::MechanicChoiceBranch],
    bindings: &BTreeMap<String, Vec<String>>,
) -> Option<String> {
    if let Some(protector_id) = option_id.strip_prefix("replace:") {
        let suffix = format!("-replace-{protector_id}-threatened");
        for (k, ids) in bindings {
            if k.ends_with(&suffix) {
                if let Some(vis) = visible_token_instance_id(state, viewer, ids.first().map(String::as_str)) {
                    return Some(vis);
                }
            }
        }
    }
    for b in branches {
        if b.id.starts_with("replace:") {
            continue;
        }
        let mut parts = b.id.split(':');
        let _ = parts.next();
        if let Some(p1) = parts.next() {
            if let Some(vis) = visible_token_instance_id(state, viewer, Some(p1)) {
                return Some(vis);
            }
        }
    }
    for (k, ids) in bindings {
        if k.ends_with("-threatened") {
            if let Some(vis) = visible_token_instance_id(state, viewer, ids.first().map(String::as_str)) {
                return Some(vis);
            }
        }
    }
    None
}

pub(crate) fn parse_order_option(option_id: &str, count: usize) -> Option<Vec<usize>> {
    let raw = option_id.strip_prefix("order:")?;
    let list_part = raw.split('|').next()?;
    if list_part.is_empty() {
        return if count == 0 { Some(Vec::new()) } else { None };
    }
    let out: Vec<usize> = list_part
        .split(',')
        .map(|s| s.parse::<usize>().ok())
        .collect::<Option<Vec<_>>>()?;
    if out.len() != count {
        return None;
    }
    Some(out)
}

pub(crate) fn parse_order_split(option_id: &str, count: usize) -> Option<usize> {
    let raw = option_id.strip_prefix("order:")?;
    let split_part = raw.split('|').nth(1)?;
    let n = split_part.parse::<usize>().ok()?;
    if n <= count {
        Some(n)
    } else {
        None
    }
}

pub fn pending_option_semantics(
    state: &GameState,
    viewer: PlayerId,
    pending: &PendingEffect,
    option_id: &str,
    option: &EffectOption,
    db: &CardDb,
) -> Option<ActionSemantics> {
    let source_id = match pending {
        PendingEffect::ReturnDon { source_instance_id, .. }
        | PendingEffect::MechanicChoice { source_instance_id, .. }
        | PendingEffect::CharacterAreaReplacement { source_instance_id, .. }
        | PendingEffect::ReplacementChoice { source_instance_id, .. }
        | PendingEffect::BattleKoReplacement { source_instance_id, .. }
        | PendingEffect::DamageReplacement { source_instance_id, .. } => source_instance_id.as_str(),
    };
    let mut acc = ActionSemantics {
        source_instance_id: visible_token_instance_id(state, viewer, Some(source_id)),
        ..Default::default()
    };

    if let PendingEffect::MechanicChoice { choice, .. } = pending {
        match choice.as_ref() {
            MechanicPendingChoice::Choice {
                execution,
                branches,
                ..
            } => {
                let ctx = &execution.context;
                let bindings = execution.bindings.clone();
                let is_repl = branches.iter().any(|b| b.id.starts_with("replace:"));
                if is_repl {
                    acc.replacement_polarity = if option_id.starts_with("replace:") { 1 } else { -1 };
                    acc.target_instance_id = threatened_target_from_replacement_choice(
                        state, viewer, option_id, branches, &bindings,
                    );
                }
                if let Some(be) = branches
                    .iter()
                    .find(|b| b.id == option_id)
                    .and_then(|b| b.effect.as_ref())
                {
                    collect_effect_semantics(&mut acc, state, viewer, ctx, be, &bindings, db, 0);
                    if !is_repl && effect_selects_nothing(state, ctx, be, &bindings, db, None) {
                        acc.inert = true;
                    }
                } else {
                    acc.inert = true;
                }
                return finalize(acc);
            }
            MechanicPendingChoice::Optional {
                execution, effect, ..
            } => {
                if option_id == "skip" {
                    return None;
                }
                let ctx = &execution.context;
                let bindings = execution.bindings.clone();
                collect_effect_semantics(&mut acc, state, viewer, ctx, effect, &bindings, db, 0);
                if effect_selects_nothing(state, ctx, effect, &bindings, db, None) {
                    acc.inert = true;
                }
                return finalize(acc);
            }
            MechanicPendingChoice::Cards {
                execution,
                bind,
                selected,
                effect,
                ..
            } => {
                let ctx = &execution.context;
                let mut bindings = execution.bindings.clone();
                if option_id == "done" || option.kind_str() == "skip" {
                    if !selected.is_empty() {
                        bindings.insert(bind.clone(), selected.clone());
                        acc.target_instance_id = visible_token_instance_id(
                            state,
                            viewer,
                            selected.first().map(String::as_str),
                        );
                        collect_effect_semantics(
                            &mut acc, state, viewer, ctx, effect, &bindings, db, 0,
                        );
                        return finalize(acc);
                    }
                    return None;
                }
                let picked_id = match option {
                    EffectOption::Card { instance_id, .. } => instance_id.as_str(),
                    _ => option_id,
                };
                let mut sel_next = selected.clone();
                sel_next.push(picked_id.to_string());
                bindings.insert(bind.clone(), sel_next);
                acc.target_instance_id = visible_token_instance_id(state, viewer, Some(picked_id));
                collect_effect_semantics(&mut acc, state, viewer, ctx, effect, &bindings, db, 0);
                return finalize(acc);
            }
            MechanicPendingChoice::AreaReplacement { card, rested, .. } => {
                acc.payoffs |= payoff_bit("trash") | payoff_bit("play");
                acc.destination = Some(SemanticDestination {
                    zone: "trash",
                    player: "self",
                    position: None,
                    face_up: None,
                });
                acc.incoming_card_number = Some(card.card_number.clone());
                acc.plays_rested = *rested;
                return finalize(acc);
            }
            MechanicPendingChoice::OrderToBottom {
                execution,
                instance_ids,
                to,
                alternate,
                ..
            } => {
                acc.payoffs |= payoff_bit("search");
                let count = instance_ids.len();
                let order = parse_order_option(option_id, count).unwrap_or_default();
                let split = if alternate.is_some() {
                    parse_order_split(option_id, count).unwrap_or(count)
                } else {
                    count
                };
                let active_dest = if split == 0 {
                    alternate.as_ref().unwrap_or(to)
                } else {
                    to
                };
                acc.destination = Some(to_destination(
                    viewer,
                    execution.context.source_player_id,
                    active_dest,
                    None,
                ));
                let first_id = order
                    .first()
                    .and_then(|&i| instance_ids.get(i))
                    .map(String::as_str);
                acc.incoming_card_number = visible_known_card_number(state, viewer, first_id);
                return finalize(acc);
            }
            MechanicPendingChoice::GiveRestedDon {
                player_id,
                eligible_instance_ids,
                count,
                from,
                either_owner,
                ..
            } => {
                if option_id == "skip" {
                    return None;
                }
                let parsed = parse_gift_option(
                    state,
                    *player_id,
                    eligible_instance_ids,
                    *either_owner,
                    from.as_deref(),
                    *count,
                    option_id,
                );
                acc.payoffs |= payoff_bit("don");
                let (recipient, gift_count) = match parsed {
                    Some((r, c)) => (r, c as i64),
                    None => (option_id.to_string(), *count),
                };
                acc.don_gift = Some((gift_count, from.as_deref() == Some("active")));
                acc.target_instance_id = visible_token_instance_id(state, viewer, Some(&recipient));
                return finalize(acc);
            }
            MechanicPendingChoice::RestOpponentCards { .. } => {
                if option_id == "skip" {
                    return None;
                }
                acc.payoffs |= payoff_bit("rest");
                if option_id == "don" {
                    acc.denies_opponent_don = 1;
                } else {
                    acc.target_instance_id = visible_token_instance_id(state, viewer, Some(option_id));
                }
                return finalize(acc);
            }
            MechanicPendingChoice::ReturnDonChoice {
                execution,
                player,
                min,
                effect,
                ..
            } => {
                let n = match option {
                    EffectOption::DonReturnCount { count } => *count,
                    _ => *min,
                };
                let ctx = &execution.context;
                let pr = match player {
                    open_optcg_engine::mechanic_dsl::PlayerRef::Self_ => PlayerRefOrEither::Self_,
                    open_optcg_engine::mechanic_dsl::PlayerRef::Opponent => PlayerRefOrEither::Opponent,
                };
                if resolve_player_or_either(ctx, pr) == viewer {
                    add_cost_returns(&mut acc, n);
                } else {
                    acc.denies_opponent_don += n;
                }
                collect_effect_semantics(
                    &mut acc,
                    state,
                    viewer,
                    ctx,
                    effect,
                    &execution.bindings,
                    db,
                    0,
                );
                return finalize(acc);
            }
            MechanicPendingChoice::BlindHandPick {
                execution, effect, ..
            } => {
                collect_effect_semantics(
                    &mut acc,
                    state,
                    viewer,
                    &execution.context,
                    effect,
                    &execution.bindings,
                    db,
                    0,
                );
                return finalize(acc);
            }
            MechanicPendingChoice::OrderReactions { reactions, .. } => {
                let rid = option_id.strip_prefix("reaction:").unwrap_or(option_id);
                if let Some(r) = reactions.iter().find(|r| r.context.source.instance_id == rid) {
                    acc.target_instance_id =
                        visible_token_instance_id(state, viewer, Some(&r.context.source.instance_id));
                    let mut owned;
                    let bindings = match &r.bindings {
                        Some(b) => b,
                        None => {
                            owned = BTreeMap::new();
                            owned.insert(
                                SOURCE_BINDING.to_string(),
                                vec![r.context.source.instance_id.clone()],
                            );
                            &owned
                        }
                    };
                    collect_effect_semantics(
                        &mut acc,
                        state,
                        viewer,
                        &r.context,
                        &r.program.effect,
                        bindings,
                        db,
                        0,
                    );
                }
                return finalize(acc);
            }
        }
    }

    if option.kind_str() == "skip" || option_id == "skip" {
        return match pending {
            PendingEffect::DamageReplacement { player_id, .. } => {
                acc.replacement_polarity = -1;
                acc.deals_life_damage = 1;
                acc.target_instance_id = Some(format!("{}-leader", player_id.as_str()));
                finalize(acc)
            }
            PendingEffect::BattleKoReplacement {
                target_instance_id, ..
            }
            | PendingEffect::ReplacementChoice {
                target_instance_id, ..
            } => {
                acc.replacement_polarity = -1;
                acc.target_instance_id =
                    visible_token_instance_id(state, viewer, Some(target_instance_id));
                finalize(acc)
            }
            _ => None,
        };
    }

    match pending {
        PendingEffect::ReturnDon { .. } => add_cost_returns(&mut acc, 1),
        PendingEffect::CharacterAreaReplacement { card, rested, .. } => {
            acc.payoffs |= payoff_bit("trash") | payoff_bit("play");
            acc.destination = Some(SemanticDestination {
                zone: "trash",
                player: "self",
                position: None,
                face_up: None,
            });
            acc.incoming_card_number = Some(card.card_number.clone());
            acc.plays_rested = *rested;
        }
        PendingEffect::ReplacementChoice {
            target_instance_id, ..
        }
        | PendingEffect::BattleKoReplacement {
            target_instance_id, ..
        } => {
            acc.replacement_polarity = 1;
            acc.target_instance_id =
                visible_token_instance_id(state, viewer, Some(target_instance_id));
        }
        PendingEffect::DamageReplacement { player_id, .. } => {
            acc.replacement_polarity = 1;
            add_cost_bounces_own(&mut acc, 1);
            acc.target_instance_id = Some(format!("{}-leader", player_id.as_str()));
        }
        PendingEffect::MechanicChoice { .. } => unreachable!(),
    }
    finalize(acc)
}
