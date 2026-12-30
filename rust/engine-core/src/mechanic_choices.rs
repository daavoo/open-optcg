use crate::card_db::CardDb;
use crate::don::{active_don_owner, field_don_count};
use crate::mechanic_conditions::{
    current_power_of_board_card, find_card_zone, resolve_player, resolve_player_or_either,
    select_cards,
};
use crate::mechanic_dsl::{
    MechanicEffect, MechanicInvocation, MechanicPendingChoice, MechanicResult, MechanicSignal,
    MoveDestination, PlayerId, PlayerRefOrEither,
};
use crate::mechanic_exec::continue_execution;
use crate::mechanic_exec::helpers::{
    choice_candidates, effect_playable_candidates, face_down_option, flatten,
    format_order_option, format_split_order_option, parse_face_down_option, parse_order_option,
    parse_order_split, play_onto_board,
};
use crate::model::CardInstance;
use crate::static_eval::cost_of;
use serde_json::json;
use std::collections::HashSet;

pub fn order_reaction_options(reactions: &[MechanicInvocation]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for r in reactions {
        if seen.insert(r.context.source.card_number.as_str()) {
            out.push(format!("reaction:{}", r.context.source.instance_id));
        }
    }
    out
}

pub fn pick_ordered_reaction(
    reactions: &[MechanicInvocation],
    option_id: &str,
) -> (MechanicInvocation, Vec<MechanicInvocation>) {
    if !order_reaction_options(reactions).iter().any(|o| o == option_id) {
        panic!("INVALID_MECHANIC_OPTION: {option_id}");
    }
    let inst_id = option_id.strip_prefix("reaction:").unwrap();
    let idx = reactions
        .iter()
        .position(|r| r.context.source.instance_id == inst_id)
        .unwrap();
    let chosen = reactions[idx].clone();
    let rest = reactions
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != idx)
        .map(|(_, r)| r.clone())
        .collect();
    (chosen, rest)
}

fn gift_owner(
    state: &crate::model::GameState,
    player_id: PlayerId,
    either_owner: Option<bool>,
    recipient: &str,
) -> PlayerId {
    let opp = player_id.opponent();
    if either_owner.unwrap_or(false)
        && (recipient == format!("{}-leader", opp.as_str())
            || state
                .players
                .get(opp)
                .board
                .iter()
                .any(|c| c.instance_id == recipient))
    {
        opp
    } else {
        player_id
    }
}

fn gift_ceiling(
    state: &crate::model::GameState,
    player_id: PlayerId,
    either_owner: Option<bool>,
    from: Option<&str>,
    count: i64,
    recipient: &str,
) -> usize {
    let owner_id = gift_owner(state, player_id, either_owner, recipient);
    let p = state.players.get(owner_id);
    let held = match from {
        Some("cost-area") => p.active_don.len() + p.rested_don.len(),
        Some("active") => p.active_don.len(),
        _ => p.rested_don.len(),
    };
    (count.max(0) as usize).min(held)
}

pub fn parse_gift_option(
    state: &crate::model::GameState,
    player_id: PlayerId,
    eligible_instance_ids: &[String],
    either_owner: Option<bool>,
    from: Option<&str>,
    count: i64,
    option_id: &str,
) -> Option<(String, usize)> {
    if eligible_instance_ids.iter().any(|id| id == option_id) {
        let c = gift_ceiling(state, player_id, either_owner, from, count, option_id);
        return Some((option_id.to_string(), c));
    }
    let rest = option_id.strip_prefix("give:")?;
    let (recipient, num_str) = rest.rsplit_once(':')?;
    if num_str.is_empty() || !num_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: usize = num_str.parse().ok()?;
    let ceil = gift_ceiling(state, player_id, either_owner, from, count, recipient);
    if !eligible_instance_ids.iter().any(|id| id == recipient) || n < 1 || n >= ceil {
        return None;
    }
    Some((recipient.to_string(), n))
}

pub fn get_mechanic_choice_options(
    state: &crate::model::GameState,
    pending: &MechanicPendingChoice,
    db: &CardDb,
) -> Vec<String> {
    match pending {
        MechanicPendingChoice::Optional { .. } => vec!["apply".to_string(), "skip".to_string()],
        MechanicPendingChoice::Choice { branches, .. } => {
            branches.iter().map(|b| b.id.clone()).collect()
        }
        MechanicPendingChoice::AreaReplacement { player_id, .. } => state
            .players
            .get(*player_id)
            .board
            .iter()
            .map(|c| c.instance_id.clone())
            .collect(),
        MechanicPendingChoice::OrderToBottom {
            instance_ids,
            alternate,
            ..
        } => {
            let order: Vec<usize> = (0..instance_ids.len()).collect();
            if alternate.is_none() {
                vec![format_order_option(&order)]
            } else {
                vec![
                    format_split_order_option(&order, 0),
                    format_split_order_option(&order, order.len()),
                ]
            }
        }
        MechanicPendingChoice::RestOpponentCards {
            target_player_id,
            eligible_instance_ids,
            ..
        } => {
            let mut out = eligible_instance_ids.clone();
            if !state.players.get(*target_player_id).active_don.is_empty() {
                out.push("don".to_string());
            }
            out.push("skip".to_string());
            out
        }
        MechanicPendingChoice::GiveRestedDon {
            player_id,
            eligible_instance_ids,
            count,
            from,
            either_owner,
            ..
        } => {
            let mut out = eligible_instance_ids.clone();
            for recipient in eligible_instance_ids {
                let ceil = gift_ceiling(
                    state,
                    *player_id,
                    *either_owner,
                    from.as_deref(),
                    *count,
                    recipient,
                );
                if ceil > 1 {
                    for c in (1..ceil).rev() {
                        out.push(format!("give:{recipient}:{c}"));
                    }
                }
            }
            out.push("skip".to_string());
            out
        }
        MechanicPendingChoice::BlindHandPick { instance_ids, .. } => {
            (0..instance_ids.len()).map(face_down_option).collect()
        }
        MechanicPendingChoice::OrderReactions { reactions, .. } => order_reaction_options(reactions),
        MechanicPendingChoice::ReturnDonChoice {
            execution,
            player,
            min,
            ..
        } => {
            let avail = field_don_count(state, resolve_player(&execution.context, *player)) as i64;
            (*min..=avail).map(|c| format!("return:{c}")).collect()
        }
        MechanicPendingChoice::Cards {
            execution,
            selector,
            bind,
            min,
            max,
            selected,
            max_total_cost,
            max_total_power,
            distinct_names,
            exhaustive,
            already,
            effect,
            ..
        } => {
            let already_lit = already
                .as_deref()
                .map(|_| crate::mechanic_dsl::AlreadyLiteral::Negated);
            let raw = select_cards(state, &execution.context, selector, &execution.bindings, db);
            let playable = effect_playable_candidates(state, raw, effect, bind, db);
            let eligible = choice_candidates(state, already_lit, Some(effect), playable, db);

            let mut options: Vec<String> = eligible
                .iter()
                .map(|c| c.instance_id.clone())
                .filter(|id| !selected.iter().any(|s| s == id))
                .collect();

            let first_don = options
                .iter()
                .find(|id| active_don_owner(state, id).is_some())
                .cloned();
            options.retain(|id| {
                first_don.as_deref() == Some(id.as_str()) || active_don_owner(state, id).is_none()
            });

            if distinct_names.unwrap_or(false)
                || max_total_cost.is_some()
                || max_total_power.is_some()
            {
                let selected_cards: Vec<&CardInstance> = eligible
                    .iter()
                    .filter(|c| selected.iter().any(|s| s == &c.instance_id))
                    .collect();
                let cost_player_of = |card: &CardInstance| -> PlayerId {
                    if selector.player == Some(PlayerRefOrEither::Either) {
                        find_card_zone(state, &card.instance_id)
                            .map_or(execution.context.source_player_id, |(p, _)| p)
                    } else {
                        resolve_player_or_either(
                            &execution.context,
                            selector.player.unwrap_or(PlayerRefOrEither::Self_),
                        )
                    }
                };
                if distinct_names.unwrap_or(false) {
                    let chosen_names: HashSet<&str> = selected_cards
                        .iter()
                        .map(|c| db.require(&c.card_number).name.as_str())
                        .collect();
                    options.retain(|id| {
                        eligible
                            .iter()
                            .find(|c| c.instance_id == *id)
                            .is_some_and(|c| !chosen_names.contains(db.require(&c.card_number).name.as_str()))
                    });
                }
                if let Some(mtc) = max_total_cost {
                    let used: i64 = selected_cards
                        .iter()
                        .map(|c| {
                            let pid = cost_player_of(c);
                            let bc = state.players.get(pid).board.iter().find(|b| b.instance_id == c.instance_id);
                            cost_of(state, pid, c, bc, db)
                        })
                        .sum();
                    let rem = mtc - used;
                    options.retain(|id| {
                        eligible.iter().find(|c| c.instance_id == *id).is_some_and(|c| {
                            let pid = cost_player_of(c);
                            let bc = state.players.get(pid).board.iter().find(|b| b.instance_id == c.instance_id);
                            cost_of(state, pid, c, bc, db) <= rem
                        })
                    });
                }
                if let Some(mtp) = max_total_power {
                    let used: i64 = selected_cards
                        .iter()
                        .map(|c| {
                            let pid = cost_player_of(c);
                            current_power_of_board_card(state, pid, &c.instance_id, db)
                        })
                        .sum();
                    let rem = mtp - used;
                    options.retain(|id| {
                        eligible.iter().find(|c| c.instance_id == *id).is_some_and(|c| {
                            let pid = cost_player_of(c);
                            current_power_of_board_card(state, pid, &c.instance_id, db) <= rem
                        })
                    });
                }
            }
            let may_stop = !exhaustive.unwrap_or(false)
                || options.is_empty()
                || *max <= selected.len() as i64;
            if may_stop && (selected.len() as i64) >= *min {
                options.push("done".to_string());
            }
            options
        }
    }
}

pub fn take_forced_choices(
    state: &crate::model::GameState,
    pending: &mut MechanicPendingChoice,
    db: &CardDb,
) {
    let MechanicPendingChoice::Cards {
        exhaustive, max, ..
    } = pending
    else {
        return;
    };
    if !exhaustive.unwrap_or(false) {
        return;
    }
    let max_val = *max;
    loop {
        let cur_len = match pending {
            MechanicPendingChoice::Cards { selected, .. } => selected.len() as i64,
            _ => unreachable!(),
        };
        if cur_len >= max_val {
            return;
        }
        let options: Vec<String> = get_mechanic_choice_options(state, pending, db)
            .into_iter()
            .filter(|o| o != "done")
            .collect();
        if options.is_empty() {
            return;
        }
        if options.len() == 1 {
            if let MechanicPendingChoice::Cards { selected, .. } = pending {
                selected.push(options[0].clone());
            }
            continue;
        }
        if cur_len + options.len() as i64 > max_val {
            return;
        }
        let mut probe = pending.clone();
        for opt in &options {
            if let MechanicPendingChoice::Cards { selected, .. } = &mut probe {
                selected.push(opt.clone());
            }
            let left: Vec<String> = get_mechanic_choice_options(state, &probe, db)
                .into_iter()
                .filter(|o| o != "done")
                .collect();
            let probe_selected = match &probe {
                MechanicPendingChoice::Cards { selected, .. } => selected,
                _ => unreachable!(),
            };
            let crowded_out = options
                .iter()
                .any(|other| !probe_selected.contains(other) && !left.contains(other));
            if crowded_out {
                return;
            }
        }
        if let MechanicPendingChoice::Cards { selected, .. } = pending {
            selected.extend(options);
        }
        return;
    }
}

pub fn resolve_mechanic_choice(
    state: &mut crate::model::GameState,
    pending: MechanicPendingChoice,
    option_id: &str,
    db: &CardDb,
) -> MechanicResult {
    match pending {
        MechanicPendingChoice::OrderReactions { .. } => {
            panic!("ORDER_REACTIONS_RESOLVED_BY_QUEUE");
        }
        MechanicPendingChoice::Optional {
            mut execution,
            effect,
            ..
        } => {
            if option_id != "apply" && option_id != "skip" {
                panic!("INVALID_MECHANIC_OPTION: {option_id}");
            }
            if option_id == "apply" {
                flatten(*effect, &mut execution.queue);
            }
            continue_execution(state, *execution, db)
        }
        MechanicPendingChoice::ReturnDonChoice {
            mut execution,
            player,
            min,
            effect,
        } => {
            let count_str = option_id
                .strip_prefix("return:")
                .unwrap_or_else(|| panic!("INVALID_MECHANIC_OPTION: {option_id}"));
            let count: i64 = count_str
                .parse()
                .unwrap_or_else(|_| panic!("INVALID_MECHANIC_OPTION: {option_id}"));
            let avail = field_don_count(state, resolve_player(&execution.context, player)) as i64;
            if count < min || count > avail {
                panic!("INVALID_MECHANIC_OPTION: {option_id}");
            }
            let pref = match player {
                crate::mechanic_dsl::PlayerRef::Self_ => PlayerRefOrEither::Self_,
                crate::mechanic_dsl::PlayerRef::Opponent => PlayerRefOrEither::Opponent,
            };
            flatten(
                MechanicEffect::Sequence {
                    effects: vec![
                        MechanicEffect::ReturnDon {
                            player: pref,
                            count,
                            from: None,
                        },
                        *effect,
                    ],
                },
                &mut execution.queue,
            );
            continue_execution(state, *execution, db)
        }
        MechanicPendingChoice::Choice {
            mut execution,
            branches,
            chooser_player_id,
        } => {
            let branch = branches
                .into_iter()
                .find(|b| b.id == option_id)
                .unwrap_or_else(|| panic!("INVALID_MECHANIC_OPTION: {option_id}"));
            if let (Some(protector_id), Some(chooser_pid)) =
                (option_id.strip_prefix("replace:"), chooser_player_id)
            {
                let prot_cn = if protector_id == format!("{}-leader", chooser_pid.as_str()) {
                    Some(state.players.get(chooser_pid).leader_card_number.clone())
                } else {
                    state
                        .players
                        .get(chooser_pid)
                        .board
                        .iter()
                        .find(|c| c.instance_id == protector_id)
                        .map(|c| c.card_number.clone())
                };
                if let Some(cn) = prot_cn {
                    if db.replacement.get(&cn).is_some_and(|e| e.once_per_turn) {
                        state.once_per_turn.push(format!(
                            "{}:{}:{protector_id}:replacement",
                            state.turn,
                            chooser_pid.as_str()
                        ));
                    }
                }
            }
            if let Some(eff) = branch.effect {
                flatten(eff, &mut execution.queue);
            }
            continue_execution(state, *execution, db)
        }
        MechanicPendingChoice::AreaReplacement {
            execution,
            player_id,
            card,
            rested,
            own_trigger,
        } => {
            let trashed = {
                let p = state.players.get_mut(player_id);
                let idx = p
                    .board
                    .iter()
                    .position(|c| c.instance_id == option_id)
                    .unwrap_or_else(|| panic!("INVALID_MECHANIC_OPTION: {option_id}"));
                let t = p.board.remove(idx);
                if let Some(ref don) = t.attached_don {
                    p.rested_don.extend(don.iter().cloned());
                }
                p.trash.push(CardInstance {
                    instance_id: t.instance_id.clone(),
                    card_number: t.card_number.clone(),
                    face_up: None,
                });
                if own_trigger.unwrap_or(false) {
                    if let Some(wi) = p.trash.iter().position(|c| c.instance_id == card.instance_id) {
                        p.trash.remove(wi);
                    }
                }
                t
            };
            let (place_evs, place_sigs) =
                play_onto_board(state, player_id, &card.instance_id, rested, &execution.context, db);
            let mut continued = continue_execution(state, *execution, db);
            let mut events = vec![json!({
                "type": "character-trashed",
                "playerId": player_id.as_str(),
                "cardInstanceId": trashed.instance_id,
                "cardNumber": trashed.card_number,
                "reason": "character-area-limit",
            })];
            events.extend(place_evs);
            events.append(&mut continued.events);
            let mut signals = place_sigs;
            signals.append(&mut continued.signals);
            MechanicResult {
                pending: continued.pending,
                events,
                signals,
            }
        }
        MechanicPendingChoice::BlindHandPick {
            mut execution,
            bind,
            instance_ids,
            effect,
            ..
        } => {
            let idx = parse_face_down_option(option_id, instance_ids.len())
                .unwrap_or_else(|| panic!("INVALID_MECHANIC_OPTION: {option_id}"));
            execution.bindings.insert(bind, vec![instance_ids[idx].clone()]);
            flatten(*effect, &mut execution.queue);
            continue_execution(state, *execution, db)
        }
        MechanicPendingChoice::OrderToBottom {
            mut execution,
            binding,
            to,
            alternate,
            instance_ids,
            ..
        } => {
            let order = parse_order_option(option_id, instance_ids.len())
                .unwrap_or_else(|| panic!("INVALID_MECHANIC_OPTION: {option_id}"));
            let ordered: Vec<String> = order.into_iter().map(|i| instance_ids[i].clone()).collect();
            let at_primary = if alternate.is_some() {
                parse_order_split(option_id, ordered.len()).unwrap_or(ordered.len())
            } else {
                ordered.len()
            };
            if at_primary != 0 && at_primary != ordered.len() {
                panic!("INVALID_MECHANIC_OPTION: {option_id}");
            }
            execution
                .bindings
                .insert(binding.clone(), ordered[..at_primary].to_vec());
            if let Some(alt_dest) = alternate {
                if at_primary < ordered.len() {
                    let rest_bind = format!("{binding}-alternate");
                    execution
                        .bindings
                        .insert(rest_bind.clone(), ordered[at_primary..].to_vec());
                    execution.queue.insert(
                        0,
                        MechanicEffect::Move {
                            binding: rest_bind,
                            to: alt_dest,
                            face_up: None,
                            rested: None,
                            skip_replacements: None,
                            exclude_protectors: None,
                            source_binding: None,
                        },
                    );
                }
            }
            if at_primary > 0 {
                let dest: MoveDestination = to;
                execution.queue.insert(
                    0,
                    MechanicEffect::Move {
                        binding,
                        to: dest,
                        face_up: None,
                        rested: None,
                        skip_replacements: None,
                        exclude_protectors: None,
                        source_binding: None,
                    },
                );
            }
            continue_execution(state, *execution, db)
        }
        MechanicPendingChoice::RestOpponentCards {
            execution,
            target_player_id,
            mut eligible_instance_ids,
            remaining,
        } => {
            let mut events = Vec::new();
            let mut signals = Vec::new();
            if option_id == "don" {
                let p = state.players.get_mut(target_player_id);
                if p.active_don.is_empty() {
                    panic!("INVALID_MECHANIC_OPTION: don");
                }
                let d = p.active_don.remove(0);
                p.rested_don.push(d);
            } else if option_id != "skip" {
                if !eligible_instance_ids.iter().any(|id| id == option_id) {
                    panic!("INVALID_MECHANIC_OPTION: {option_id}");
                }
                let src_cn = execution.context.source.card_number.clone();
                let src_pid = execution.context.source_player_id;
                let src_is_char = db
                    .get(&src_cn)
                    .is_some_and(|d| d.category == crate::static_dsl::CardCategory::Character);
                let (cn, iid) = {
                    let card = state
                        .players
                        .get_mut(target_player_id)
                        .board
                        .iter_mut()
                        .find(|c| c.instance_id == option_id)
                        .unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {option_id}"));
                    card.rested = true;
                    (card.card_number.clone(), card.instance_id.clone())
                };
                events.push(json!({
                    "type": "character-rested",
                    "playerId": target_player_id.as_str(),
                    "cardInstanceId": iid,
                    "cardNumber": cn,
                    "sourceCardNumber": src_cn,
                }));
                signals.push(MechanicSignal::CardRested {
                    card: CardInstance {
                        instance_id: iid,
                        card_number: cn,
                        face_up: None,
                    },
                    owner_id: target_player_id,
                    source_player_id: src_pid,
                    source_is_character: src_is_char,
                });
                eligible_instance_ids.retain(|id| id != option_id);
            }
            let has_active_don = !state.players.get(target_player_id).active_don.is_empty();
            if option_id != "skip" && remaining > 1 && (!eligible_instance_ids.is_empty() || has_active_don) {
                return MechanicResult {
                    pending: Some(MechanicPendingChoice::RestOpponentCards {
                        execution,
                        target_player_id,
                        eligible_instance_ids,
                        remaining: remaining - 1,
                    }),
                    events,
                    signals,
                };
            }
            let mut continued = continue_execution(state, *execution, db);
            events.append(&mut continued.events);
            signals.append(&mut continued.signals);
            MechanicResult {
                pending: continued.pending,
                events,
                signals,
            }
        }
        MechanicPendingChoice::GiveRestedDon {
            execution,
            player_id,
            eligible_instance_ids,
            count,
            from,
            either_owner,
            ..
        } => {
            let mut events = Vec::new();
            if option_id != "skip" {
                let (recipient, gift_count) = parse_gift_option(
                    state,
                    player_id,
                    &eligible_instance_ids,
                    either_owner,
                    from.as_deref(),
                    count,
                    option_id,
                )
                .unwrap_or_else(|| panic!("INVALID_MECHANIC_OPTION: {option_id}"));
                let owner_id = gift_owner(state, player_id, either_owner, &recipient);
                let src_pid = execution.context.source_player_id;
                let p = state.players.get_mut(owner_id);
                let mut moved = Vec::new();
                match from.as_deref() {
                    Some("cost-area") => {
                        let rested_first = either_owner.unwrap_or(false) && owner_id == src_pid;
                        if rested_first {
                            let tr = gift_count.min(p.rested_don.len());
                            moved.extend(p.rested_don.drain(0..tr));
                            let rem = gift_count - moved.len();
                            let ta = rem.min(p.active_don.len());
                            moved.extend(p.active_don.drain(0..ta));
                        } else {
                            let ta = gift_count.min(p.active_don.len());
                            moved.extend(p.active_don.drain(0..ta));
                            let rem = gift_count - moved.len();
                            let tr = rem.min(p.rested_don.len());
                            moved.extend(p.rested_don.drain(0..tr));
                        }
                    }
                    Some("active") => {
                        let ta = gift_count.min(p.active_don.len());
                        moved.extend(p.active_don.drain(0..ta));
                    }
                    _ => {
                        let tr = gift_count.min(p.rested_don.len());
                        moved.extend(p.rested_don.drain(0..tr));
                    }
                }
                let n = moved.len();
                if recipient == format!("{}-leader", owner_id.as_str()) {
                    p.leader_attached_don.extend(moved);
                } else {
                    let target = p
                        .board
                        .iter_mut()
                        .find(|c| c.instance_id == recipient)
                        .unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {recipient}"));
                    target.attached_don.get_or_insert_with(Vec::new).extend(moved);
                }
                events.push(json!({
                    "type": "don-attached",
                    "playerId": owner_id.as_str(),
                    "targetInstanceId": recipient,
                    "count": n,
                }));
            }
            let mut continued = continue_execution(state, *execution, db);
            events.append(&mut continued.events);
            MechanicResult {
                pending: continued.pending,
                events,
                signals: continued.signals,
            }
        }
        mut cards_choice @ MechanicPendingChoice::Cards { .. } => {
            let options = get_mechanic_choice_options(state, &cards_choice, db);
            if !options.iter().any(|o| o == option_id) {
                panic!("INVALID_MECHANIC_OPTION: {option_id}");
            }
            if option_id != "done" {
                if let MechanicPendingChoice::Cards { selected, .. } = &mut cards_choice {
                    selected.push(option_id.to_string());
                }
            }
            take_forced_choices(state, &mut cards_choice, db);
            let (sel_len, max_val) = match &cards_choice {
                MechanicPendingChoice::Cards { selected, max, .. } => (selected.len() as i64, *max),
                _ => unreachable!(),
            };
            if option_id != "done"
                && sel_len < max_val
                && get_mechanic_choice_options(state, &cards_choice, db)
                    .iter()
                    .any(|o| o != "done")
            {
                return MechanicResult {
                    pending: Some(cards_choice),
                    events: Vec::new(),
                    signals: Vec::new(),
                };
            }
            if let MechanicPendingChoice::Cards {
                mut execution,
                bind,
                selected,
                effect,
                ..
            } = cards_choice
            {
                execution.bindings.insert(bind, selected);
                flatten(*effect, &mut execution.queue);
                continue_execution(state, *execution, db)
            } else {
                unreachable!()
            }
        }
    }
}
