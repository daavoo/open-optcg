use crate::mechanic_conditions::{
    event_play, find_card_zone, resolve_player_or_either, stage_play, zone_cards,
};
use crate::mechanic_dsl::{
    CardZone, ChoiceBranch, MechanicEffect, MechanicPendingChoice, MechanicSignal, PlayerId,
    PlayerRefOrEither, PlayerRefOrOwner, ZonePosition,
};
use crate::mechanic_exec::helpers::{
    effect_play_barred_from_hand, insert_card, ko_protectors_key, move_source,
    ordered_zone_position_of, play_onto_board, play_source_category, remove_card, zone_str,
    ExecStepContext,
};
use crate::model::{forget_once_per_turn_uses, CardInstance, StageCard};
use crate::removal::knock_out;
use crate::replacement_eligibility::{
    board_card_names, eligible_replacements, replacement_cost_effect, replacement_covered_targets,
};
use crate::static_eval::{
    characters_arrive_rested, face_up_life_banks_to_deck, is_removal_immune,
};
use serde_json::json;
use std::collections::HashSet;

fn board_owner_of(state: &crate::model::GameState, instance_id: &str) -> Option<PlayerId> {
    [PlayerId::P1, PlayerId::P2]
        .into_iter()
        .find(|&p| state.players.get(p).board.iter().any(|c| c.instance_id == instance_id))
}

fn then_rest_move(
    execution: &mut crate::mechanic_dsl::MechanicExecution,
    effect_now: MechanicEffect,
    orig: &MechanicEffect,
    rest_bind: String,
    rest: Vec<String>,
    rest_excluded: Option<Vec<String>>,
) -> MechanicEffect {
    if rest.is_empty() {
        return effect_now;
    }
    execution.bindings.insert(rest_bind.clone(), rest);
    if let MechanicEffect::Move {
        to,
        face_up,
        rested,
        skip_replacements,
        source_binding,
        ..
    } = orig
    {
        MechanicEffect::Sequence {
            effects: vec![
                effect_now,
                MechanicEffect::Move {
                    binding: rest_bind,
                    to: to.clone(),
                    face_up: *face_up,
                    rested: *rested,
                    skip_replacements: *skip_replacements,
                    exclude_protectors: rest_excluded,
                    source_binding: source_binding.clone(),
                },
            ],
        }
    } else {
        effect_now
    }
}

fn then_rest_ko(
    execution: &mut crate::mechanic_dsl::MechanicExecution,
    effect_now: MechanicEffect,
    rest_bind: String,
    rest: Vec<String>,
    rest_excluded: Option<Vec<String>>,
) -> MechanicEffect {
    if rest.is_empty() {
        return effect_now;
    }
    execution.bindings.insert(rest_bind.clone(), rest);
    MechanicEffect::Sequence {
        effects: vec![
            effect_now,
            MechanicEffect::KnockOut {
                binding: rest_bind,
                skip_replacements: None,
                exclude_protectors: rest_excluded,
                remainder: Some(true),
            },
        ],
    }
}

pub fn handle_zones(
    effect: MechanicEffect,
    ctx: &mut ExecStepContext<'_>,
) -> Option<MechanicPendingChoice> {
    match effect {
        MechanicEffect::Play {
            binding,
            rested,
            player,
        } => {
            let instance_ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let pid = resolve_player_or_either(
                &ctx.execution.context,
                player.unwrap_or(PlayerRefOrEither::Self_),
            );
            let barred = {
                let p = ctx.state.players.get(pid);
                p.cannot_play_characters_until_turn
                    .is_some_and(|t| t >= ctx.state.turn)
                    && instance_ids.iter().all(|id| {
                        if stage_play(ctx.state, id, &ctx.execution.context, ctx.db) {
                            return false;
                        }
                        let cost = find_card_zone(ctx.state, id)
                            .and_then(|(lp, lz)| {
                                zone_cards(ctx.state, lp, lz)
                                    .into_iter()
                                    .find(|c| c.instance_id == *id)
                            })
                            .and_then(|c| ctx.db.require(&c.card_number).cost)
                            .unwrap_or(0);
                        cost >= p.cannot_play_characters_min_cost.unwrap_or(0)
                    })
            };
            if barred {
                return None;
            }
            for id in instance_ids {
                if effect_play_barred_from_hand(ctx.state, &id, ctx.db) {
                    continue;
                }
                if event_play(ctx.state, &id, ctx.db) {
                    continue;
                }
                if stage_play(ctx.state, &id, &ctx.execution.context, ctx.db) {
                    let located = find_card_zone(ctx.state, &id);
                    let card = match located {
                        Some(_) => remove_card(ctx.state, &id).0,
                        None => CardInstance {
                            instance_id: ctx.execution.context.source.instance_id.clone(),
                            card_number: ctx.execution.context.source.card_number.clone(),
                            face_up: None,
                        },
                    };
                    forget_once_per_turn_uses(ctx.state, &card.instance_id);
                    let p = ctx.state.players.get_mut(pid);
                    if let Some(prev) = p.stage.take() {
                        p.trash.push(CardInstance {
                            instance_id: prev.instance_id,
                            card_number: prev.card_number,
                            face_up: None,
                        });
                    }
                    p.stage = Some(StageCard {
                        instance_id: card.instance_id.clone(),
                        card_number: card.card_number.clone(),
                        face_up: None,
                        rested: rested.unwrap_or(false),
                    });
                    if let Some((_, from_zone)) = located {
                        if from_zone != CardZone::Hand {
                            ctx.events.push(json!({
                                "type": "card-moved",
                                "playerId": pid.as_str(),
                                "cardInstanceId": card.instance_id,
                                "cardNumber": card.card_number,
                                "from": zone_str(from_zone),
                                "to": "stage",
                                "sourceCardNumber": ctx.execution.context.source.card_number,
                            }));
                        }
                    }
                    ctx.events.push(json!({
                        "type": "stage-played",
                        "playerId": pid.as_str(),
                        "cardInstanceId": card.instance_id,
                        "cardNumber": card.card_number,
                    }));
                    ctx.signals.push(MechanicSignal::CardPlayed {
                        card,
                        player_id: pid,
                        by_source_category: play_source_category(&ctx.execution.context, ctx.db),
                    });
                    continue;
                }
                if ctx.state.players.get(pid).board.len() >= 5 {
                    let located = find_card_zone(ctx.state, &id);
                    let own_trigger =
                        located.is_none() && id == ctx.execution.context.source.instance_id;
                    if located.is_none() && !own_trigger {
                        break;
                    }
                    let card_number = match located {
                        Some((lp, lz)) => zone_cards(ctx.state, lp, lz)
                            .into_iter()
                            .find(|c| c.instance_id == id)
                            .unwrap()
                            .card_number,
                        None => ctx.execution.context.source.card_number.clone(),
                    };
                    return Some(MechanicPendingChoice::AreaReplacement {
                        execution: Box::new(ctx.execution.clone()),
                        player_id: pid,
                        card: CardInstance {
                            instance_id: id,
                            card_number,
                            face_up: None,
                        },
                        rested: rested.unwrap_or(false),
                        own_trigger: if own_trigger { Some(true) } else { None },
                    });
                }
                let arrive_rested =
                    rested.unwrap_or(false) || characters_arrive_rested(ctx.state, pid, ctx.db);
                let (evs, sigs) =
                    play_onto_board(ctx.state, pid, &id, arrive_rested, &ctx.execution.context, ctx.db);
                ctx.events.extend(evs);
                ctx.signals.extend(sigs);
            }
            None
        }
        MechanicEffect::Move {
            ref binding,
            ref to,
            face_up,
            rested,
            skip_replacements,
            ref exclude_protectors,
            ref source_binding,
        } => {
            let instance_ids = ctx.execution.bindings.get(binding).cloned().unwrap_or_default();
            let (mover_cn, mover_pid) =
                move_source(ctx.state, &ctx.execution, source_binding.as_deref());
            if to.zone == CardZone::Hand {
                let mover_id = ctx.execution.context.source_player_id;
                let barred = ctx
                    .state
                    .players
                    .get(mover_id)
                    .cannot_life_to_hand_until_turn
                    .is_some_and(|t| t >= ctx.state.turn);
                if barred
                    && instance_ids.iter().any(|id| {
                        ctx.state
                            .players
                            .get(mover_id)
                            .life
                            .iter()
                            .any(|c| c.instance_id == *id)
                    })
                {
                    return None;
                }
            }
            for (index, id) in instance_ids.iter().enumerate() {
                if *id == ctx.execution.context.source.instance_id
                    && find_card_zone(ctx.state, id).is_none()
                {
                    let pid = match to.player {
                        PlayerRefOrOwner::Owner | PlayerRefOrOwner::Self_ => {
                            ctx.execution.context.source_player_id
                        }
                        PlayerRefOrOwner::Opponent => {
                            ctx.execution.context.source_player_id.opponent()
                        }
                    };
                    let card = CardInstance {
                        instance_id: id.clone(),
                        card_number: ctx.execution.context.source.card_number.clone(),
                        face_up,
                    };
                    let cn = card.card_number.clone();
                    insert_card(
                        ctx.state,
                        pid,
                        to.zone,
                        card,
                        to.position.unwrap_or(ZonePosition::Bottom),
                        false,
                    );
                    ctx.events.push(json!({
                        "type": "card-moved",
                        "playerId": pid.as_str(),
                        "cardInstanceId": id,
                        "cardNumber": cn,
                        "from": "life",
                        "to": zone_str(to.zone),
                    }));
                    continue;
                }
                if !skip_replacements.unwrap_or(false) {
                    if let Some(board_owner) = board_owner_of(ctx.state, id) {
                        let threatened = ctx
                            .state
                            .players
                            .get(board_owner)
                            .board
                            .iter()
                            .find(|c| c.instance_id == *id)
                            .cloned();
                        if let Some(ref th) = threatened {
                            if is_removal_immune(
                                ctx.state,
                                board_owner,
                                th,
                                ctx.execution.context.source_player_id,
                                Some(&ctx.execution.context.source.card_number),
                                ctx.db,
                                "off-field",
                                Some(&ctx.execution.context.source.instance_id),
                            ) {
                                continue;
                            }
                            let excluded = exclude_protectors.as_deref().unwrap_or(&[]);
                            let eligible: Vec<_> = eligible_replacements(
                                ctx.state,
                                ctx.execution.context.source_player_id,
                                board_owner,
                                th,
                                ctx.db,
                                "effect",
                                "off-field",
                            )
                            .into_iter()
                            .filter(|el| !excluded.iter().any(|ex| ex == &el.protector.instance_id))
                            .collect();
                            if !eligible.is_empty() {
                                let remaining: Vec<String> = instance_ids[index + 1..].to_vec();
                                let move_bind = format!("{binding}-move-{id}");
                                ctx.execution.bindings.insert(move_bind.clone(), vec![id.clone()]);
                                let mut all_declined: Vec<String> = vec![id.clone()];
                                let mut seen: HashSet<String> = HashSet::new();
                                seen.insert(id.clone());
                                for el in &eligible {
                                    for cid in replacement_covered_targets(
                                        ctx.state,
                                        ctx.execution.context.source_player_id,
                                        board_owner,
                                        el,
                                        &remaining,
                                        ctx.db,
                                        "off-field",
                                    ) {
                                        if seen.insert(cid.clone()) {
                                            all_declined.push(cid);
                                        }
                                    }
                                }
                                let declined_names = board_card_names(ctx.state, board_owner, &all_declined, ctx.db);
                                let mut rest_excluded: Vec<String> = excluded.to_vec();
                                for el in &eligible {
                                    rest_excluded.push(el.protector.instance_id.clone());
                                }
                                let mut branches = Vec::new();
                                branches.push(crate::mechanic_dsl::MechanicChoiceBranch {
                                    id: format!("remove:{id}"),
                                    label: format!("Remove {declined_names} from the field"),
                                    effect: Some(then_rest_move(
                                        &mut ctx.execution,
                                        MechanicEffect::Move {
                                            binding: move_bind,
                                            to: to.clone(),
                                            face_up,
                                            rested,
                                            skip_replacements: Some(true),
                                            exclude_protectors: None,
                                            source_binding: source_binding.clone(),
                                        },
                                        &effect,
                                        format!("{binding}-after-replacement"),
                                        remaining.clone(),
                                        Some(rest_excluded),
                                    )),
                                });
                                for el in &eligible {
                                    let bind = format!("{binding}-replace-{}", el.protector.instance_id);
                                    ctx.execution.bindings.insert(bind.clone(), vec![el.protector.instance_id.clone()]);
                                    let covered = replacement_covered_targets(
                                        ctx.state,
                                        ctx.execution.context.source_player_id,
                                        board_owner,
                                        el,
                                        &remaining,
                                        ctx.db,
                                        "off-field",
                                    );
                                    let mut threatened_all = vec![id.clone()];
                                    threatened_all.extend(covered.iter().cloned());
                                    ctx.execution
                                        .bindings
                                        .insert(format!("{bind}-threatened"), threatened_all.clone());
                                    let saved_names = board_card_names(ctx.state, board_owner, &threatened_all, ctx.db);
                                    let uncov: Vec<String> = remaining
                                        .iter()
                                        .filter(|r| !covered.contains(r))
                                        .cloned()
                                        .collect();
                                    let cost_eff = replacement_cost_effect(
                                        el,
                                        board_owner == ctx.execution.context.source_player_id,
                                        &bind,
                                    );
                                    branches.push(crate::mechanic_dsl::MechanicChoiceBranch {
                                        id: format!("replace:{}", el.protector.instance_id),
                                        label: format!("{} to save {saved_names}", el.entry.label),
                                        effect: Some(then_rest_move(
                                            &mut ctx.execution,
                                            cost_eff,
                                            &effect,
                                            format!("{bind}-after-replacement"),
                                            uncov,
                                            None,
                                        )),
                                    });
                                }
                                let _unused: Vec<ChoiceBranch> = Vec::new();
                                return Some(MechanicPendingChoice::Choice {
                                    execution: Box::new(ctx.execution.clone()),
                                    branches,
                                    chooser_player_id: Some(board_owner),
                                });
                            }
                        }
                    }
                }
                let origin_pos = ordered_zone_position_of(ctx.state, id);
                let card_snapshot = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find_map(|p| crate::card_mechanics::source_snapshot_for(ctx.state, p, id));
                if ctx.execution.context.source_snapshot.is_some()
                    && ctx.execution.context.source.instance_id == *id
                {
                    ctx.execution.context.source_snapshot = card_snapshot.clone();
                }
                let (card, owner_id, from) = remove_card(ctx.state, id);
                let banked = from == CardZone::Life
                    && to.zone == CardZone::Hand
                    && card.face_up == Some(true)
                    && face_up_life_banks_to_deck(ctx.state, owner_id, ctx.db);
                let to_zone = if banked { CardZone::Deck } else { to.zone };
                let to_pos = if banked {
                    Some(ZonePosition::Bottom)
                } else {
                    to.position
                };
                let dest_pid = if banked {
                    owner_id
                } else {
                    match to.player {
                        PlayerRefOrOwner::Owner => owner_id,
                        PlayerRefOrOwner::Self_ => ctx.execution.context.source_player_id,
                        PlayerRefOrOwner::Opponent => {
                            ctx.execution.context.source_player_id.opponent()
                        }
                    }
                };
                let new_face_up = if face_up == Some(true)
                    || (face_up.is_none()
                        && from == CardZone::Life
                        && to.zone == CardZone::Life
                        && card.face_up == Some(true))
                {
                    Some(true)
                } else {
                    None
                };
                let moved = CardInstance {
                    instance_id: card.instance_id.clone(),
                    card_number: card.card_number.clone(),
                    face_up: new_face_up,
                };
                insert_card(
                    ctx.state,
                    dest_pid,
                    to_zone,
                    moved.clone(),
                    to_pos.unwrap_or(ZonePosition::Bottom),
                    rested.unwrap_or(false),
                );
                if from == CardZone::Hand && to_zone == CardZone::Trash {
                    let c = ctx
                        .state
                        .hand_trashed_by_effect_on_turn
                        .get_or_insert(crate::model::TurnPlayerCounter { p1: None, p2: None });
                    match owner_id {
                        PlayerId::P1 => c.p1 = Some(ctx.state.turn as i64),
                        PlayerId::P2 => c.p2 = Some(ctx.state.turn as i64),
                    }
                }
                let was_hidden = matches!(from, CardZone::Deck | CardZone::Hand | CardZone::Life);
                let redact = was_hidden
                    && (to_zone == CardZone::Deck
                        || (to_zone == CardZone::Life && face_up != Some(true)));
                let mut ev = json!({
                    "type": "card-moved",
                    "playerId": dest_pid.as_str(),
                    "cardInstanceId": if redact { serde_json::Value::Null } else { json!(card.instance_id) },
                    "cardNumber": if redact { serde_json::Value::Null } else { json!(card.card_number) },
                    "from": zone_str(from),
                    "to": zone_str(to_zone),
                    "sourceCardNumber": mover_cn,
                });
                if !redact && to_zone == CardZone::Hand {
                    ev["identityVisibleTo"] = json!(dest_pid.as_str());
                }
                if to_zone == CardZone::Life || to_zone == CardZone::Deck {
                    ev["position"] = json!(if to_pos == Some(ZonePosition::Top) { "top" } else { "bottom" });
                } else if matches!(from, CardZone::Life | CardZone::Deck) {
                    if let Some(op) = origin_pos {
                        ev["position"] = json!(op);
                    }
                }
                if let Some(fu) = face_up {
                    ev["faceUp"] = json!(fu);
                }
                ctx.events.push(ev);
                if from == CardZone::Deck
                    && to_zone == CardZone::Hand
                    && ctx
                        .db
                        .require(&ctx.execution.context.source.card_number)
                        .rules
                        .search_reveal_public
                {
                    ctx.events.push(json!({
                        "type": "card-revealed",
                        "playerId": dest_pid.as_str(),
                        "cardNumber": card.card_number,
                        "sourceCardNumber": ctx.execution.context.source.card_number,
                    }));
                }
                ctx.signals.push(MechanicSignal::CardMoved {
                    card: CardInstance {
                        instance_id: card.instance_id,
                        card_number: card.card_number,
                        face_up: None,
                    },
                    card_snapshot,
                    owner_id,
                    from,
                    to: to_zone,
                    source_card_number: Some(mover_cn.clone()),
                    source_player_id: Some(mover_pid),
                    by_leader_attack: false,
                    ko: false,
                });
            }
            None
        }
        MechanicEffect::KnockOut {
            binding,
            skip_replacements,
            exclude_protectors,
            remainder,
        } => {
            let instance_ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            if !remainder.unwrap_or(false) && !skip_replacements.unwrap_or(false) {
                for id in &instance_ids {
                    let protectors = board_owner_of(ctx.state, id)
                        .and_then(|owner_id| {
                            ctx.state
                                .players
                                .get(owner_id)
                                .board
                                .iter()
                                .find(|c| c.instance_id == *id)
                                .map(|th| {
                                    eligible_replacements(
                                        ctx.state,
                                        ctx.execution.context.source_player_id,
                                        owner_id,
                                        th,
                                        ctx.db,
                                        "effect",
                                        "ko",
                                    )
                                    .into_iter()
                                    .map(|el| el.protector.instance_id)
                                    .collect::<Vec<_>>()
                                })
                        })
                        .unwrap_or_default();
                    ctx.execution.bindings.insert(ko_protectors_key(id), protectors);
                }
            }
            let ko_order: Vec<String> = if skip_replacements.unwrap_or(false) || instance_ids.len() < 2 {
                instance_ids
            } else {
                let mut offered = Vec::new();
                let mut rest = Vec::new();
                for id in instance_ids {
                    let has_el = board_owner_of(ctx.state, &id).is_some_and(|owner_id| {
                        ctx.state
                            .players
                            .get(owner_id)
                            .board
                            .iter()
                            .find(|c| c.instance_id == id)
                            .is_some_and(|th| {
                                !eligible_replacements(
                                    ctx.state,
                                    ctx.execution.context.source_player_id,
                                    owner_id,
                                    th,
                                    ctx.db,
                                    "effect",
                                    "ko",
                                )
                                .is_empty()
                            })
                    });
                    if has_el {
                        offered.push(id);
                    } else {
                        rest.push(id);
                    }
                }
                offered.extend(rest);
                offered
            };
            let excluded = exclude_protectors.as_deref().unwrap_or(&[]);
            for (index, id) in ko_order.iter().enumerate() {
                if let Some(owner_id) = board_owner_of(ctx.state, id) {
                    let th = ctx
                        .state
                        .players
                        .get(owner_id)
                        .board
                        .iter()
                        .find(|c| c.instance_id == *id)
                        .cloned();
                    if let Some(ref card) = th {
                        if is_removal_immune(
                            ctx.state,
                            owner_id,
                            card,
                            ctx.execution.context.source_player_id,
                            Some(&ctx.execution.context.source.card_number),
                            ctx.db,
                            "ko",
                            Some(&ctx.execution.context.source.instance_id),
                        ) {
                            continue;
                        }
                        let protectors_before = ctx.execution.bindings.get(&ko_protectors_key(id));
                        let eligible: Vec<_> = if skip_replacements.unwrap_or(false) {
                            Vec::new()
                        } else {
                            eligible_replacements(
                                ctx.state,
                                ctx.execution.context.source_player_id,
                                owner_id,
                                card,
                                ctx.db,
                                "effect",
                                "ko",
                            )
                            .into_iter()
                            .filter(|el| {
                                protectors_before
                                    .is_none_or(|pb| pb.iter().any(|p| p == &el.protector.instance_id))
                                    && !excluded.iter().any(|ex| ex == &el.protector.instance_id)
                            })
                            .collect()
                        };
                        if !eligible.is_empty() {
                            let remaining: Vec<String> = ko_order[index + 1..].to_vec();
                            let ko_bind = format!("{binding}-ko-{id}");
                            ctx.execution.bindings.insert(ko_bind.clone(), vec![id.clone()]);
                            let mut all_declined: Vec<String> = vec![id.clone()];
                            let mut seen = HashSet::new();
                            seen.insert(id.clone());
                            for el in &eligible {
                                for cid in replacement_covered_targets(
                                    ctx.state,
                                    ctx.execution.context.source_player_id,
                                    owner_id,
                                    el,
                                    &remaining,
                                    ctx.db,
                                    "ko",
                                ) {
                                    if seen.insert(cid.clone()) {
                                        all_declined.push(cid);
                                    }
                                }
                            }
                            let declined_names = board_card_names(ctx.state, owner_id, &all_declined, ctx.db);
                            let prevented = eligible.iter().any(|el| el.entry.mandatory.unwrap_or(false));
                            let mut branches = Vec::new();
                            if !prevented {
                                let mut rest_excl: Vec<String> = excluded.to_vec();
                                for el in &eligible {
                                    rest_excl.push(el.protector.instance_id.clone());
                                }
                                branches.push(crate::mechanic_dsl::MechanicChoiceBranch {
                                    id: format!("ko:{id}"),
                                    label: format!("K.O. {declined_names}"),
                                    effect: Some(then_rest_ko(
                                        &mut ctx.execution,
                                        MechanicEffect::KnockOut {
                                            binding: ko_bind,
                                            skip_replacements: Some(true),
                                            exclude_protectors: None,
                                            remainder: None,
                                        },
                                        format!("{binding}-after-replacement"),
                                        remaining.clone(),
                                        Some(rest_excl),
                                    )),
                                });
                            }
                            for el in &eligible {
                                let bind = format!("{binding}-replace-{}", el.protector.instance_id);
                                ctx.execution.bindings.insert(bind.clone(), vec![el.protector.instance_id.clone()]);
                                let covered = replacement_covered_targets(
                                    ctx.state,
                                    ctx.execution.context.source_player_id,
                                    owner_id,
                                    el,
                                    &remaining,
                                    ctx.db,
                                    "ko",
                                );
                                let mut threatened_all = vec![id.clone()];
                                threatened_all.extend(covered.iter().cloned());
                                ctx.execution
                                    .bindings
                                    .insert(format!("{bind}-threatened"), threatened_all.clone());
                                let saved_names = board_card_names(ctx.state, owner_id, &threatened_all, ctx.db);
                                let uncov: Vec<String> = remaining
                                    .iter()
                                    .filter(|r| !covered.contains(r))
                                    .cloned()
                                    .collect();
                                let cost_eff = replacement_cost_effect(
                                    el,
                                    owner_id == ctx.execution.context.source_player_id,
                                    &bind,
                                );
                                branches.push(crate::mechanic_dsl::MechanicChoiceBranch {
                                    id: format!("replace:{}", el.protector.instance_id),
                                    label: format!("{} to save {saved_names}", el.entry.label),
                                    effect: Some(then_rest_ko(
                                        &mut ctx.execution,
                                        cost_eff,
                                        format!("{bind}-after-replacement"),
                                        uncov,
                                        None,
                                    )),
                                });
                            }
                            return Some(MechanicPendingChoice::Choice {
                                execution: Box::new(ctx.execution.clone()),
                                branches,
                                chooser_player_id: Some(owner_id),
                            });
                        }
                    }
                    let src_cn = ctx.execution.context.source.card_number.clone();
                    let (removed_card, evs) = knock_out(ctx.state, owner_id, id, &src_cn)
                        .unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {id}"));
                    ctx.events.extend(evs);
                    let card_snapshot = Some(crate::mechanic_dsl::SourceSnapshot::Board(Box::new(removed_card.clone())));
                    ctx.signals.push(MechanicSignal::CardMoved {
                        card: CardInstance {
                            instance_id: removed_card.instance_id,
                            card_number: removed_card.card_number,
                            face_up: None,
                        },
                        card_snapshot,
                        owner_id,
                        from: CardZone::Board,
                        to: CardZone::Trash,
                        source_card_number: Some(src_cn),
                        source_player_id: Some(ctx.execution.context.source_player_id),
                        by_leader_attack: false,
                        ko: true,
                    });
                    continue;
                }
                let stage_owner = [PlayerId::P1, PlayerId::P2].into_iter().find(|&p| {
                    ctx.state
                        .players
                        .get(p)
                        .stage
                        .as_ref()
                        .is_some_and(|s| s.instance_id == *id)
                });
                let Some(so) = stage_owner else {
                    if remainder.unwrap_or(false) {
                        continue;
                    }
                    panic!("INVALID_KO_SOURCE_ZONE: {id}");
                };
                let stage = ctx.state.players.get_mut(so).stage.take().unwrap();
                let inst = CardInstance {
                    instance_id: stage.instance_id.clone(),
                    card_number: stage.card_number.clone(),
                    face_up: None,
                };
                ctx.state.players.get_mut(so).trash.push(inst.clone());
                ctx.events.push(json!({
                    "type": "character-ko",
                    "playerId": so.as_str(),
                    "cardInstanceId": inst.instance_id,
                    "cardNumber": inst.card_number,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                }));
                let card_snapshot = Some(crate::mechanic_dsl::SourceSnapshot::Stage(Box::new(stage)));
                ctx.signals.push(MechanicSignal::CardMoved {
                    card: inst,
                    card_snapshot,
                    owner_id: so,
                    from: CardZone::Board,
                    to: CardZone::Trash,
                    source_card_number: None,
                    source_player_id: None,
                    by_leader_attack: false,
                    ko: true,
                });
            }
            None
        }
        _ => unreachable!("non-zone effect routed to handle_zones"),
    }
}
