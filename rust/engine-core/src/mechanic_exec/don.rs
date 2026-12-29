use crate::don::{field_don_count, return_don_to_deck};
use crate::mechanic_conditions::{board_card_attributes, resolve_player_or_either};
use crate::mechanic_dsl::{
    AttachDonFrom, AttachDonTarget, DonRecipient, GiveDonFrom, MechanicEffect,
    MechanicPendingChoice, MechanicSignal, PlayerId, PlayerRef, PlayerRefOrEither, ReturnDonFrom,
};
use crate::mechanic_exec::helpers::ExecStepContext;
use crate::model::{EndOfTurnDonActivation, EndOfTurnDonEqualize, EndOfTurnLifeFromDeck, PlayDiscount};
use serde_json::json;

pub fn handle_don(
    effect: MechanicEffect,
    ctx: &mut ExecStepContext<'_>,
) -> Option<MechanicPendingChoice> {
    match effect {
        MechanicEffect::AttachDon {
            player,
            from,
            count,
            target,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let want = count.max(0) as usize;
            let leader_id = format!("{}-leader", pid.as_str());
            let mut given_pool: Vec<String> = Vec::new();
            let mut given_origin: std::collections::HashMap<String, String> = std::collections::HashMap::new();
            if from == AttachDonFrom::Given {
                let excluded = match &target {
                    AttachDonTarget::Leader(_) => leader_id.clone(),
                    AttachDonTarget::Bound { binding, each } => {
                        if each.unwrap_or(false) {
                            panic!("ATTACH_DON_GIVEN_EACH_UNSUPPORTED");
                        }
                        ctx.execution
                            .bindings
                            .get(binding)
                            .and_then(|v| v.first())
                            .cloned()
                            .unwrap_or_default()
                    }
                };
                let target_ok = excluded == leader_id
                    || ctx
                        .state
                        .players
                        .get(pid)
                        .board
                        .iter()
                        .any(|c| c.instance_id == excluded);
                if !target_ok {
                    return None;
                }
                let p = ctx.state.players.get_mut(pid);
                let mut remaining = want;
                for card in &mut p.board {
                    if remaining == 0 {
                        break;
                    }
                    if card.instance_id == excluded {
                        continue;
                    }
                    if let Some(ref mut ad) = card.attached_don {
                        let take = remaining.min(ad.len());
                        let moved: Vec<String> = ad.drain(0..take).collect();
                        for d in &moved {
                            given_origin.insert(d.clone(), card.instance_id.clone());
                        }
                        remaining -= moved.len();
                        given_pool.extend(moved);
                    }
                }
                if remaining > 0 && excluded != leader_id {
                    let take = remaining.min(p.leader_attached_don.len());
                    let moved: Vec<String> = p.leader_attached_don.drain(0..take).collect();
                    for d in &moved {
                        given_origin.insert(d.clone(), leader_id.clone());
                    }
                    given_pool.extend(moved);
                }
            }

            let mut came_from: std::collections::HashMap<String, String> = std::collections::HashMap::new();
            let take_don = |state: &mut crate::model::GameState, n: usize, given_pool: &mut Vec<String>, came_from: &mut std::collections::HashMap<String, String>| -> Vec<String> {
                let mut taken = Vec::new();
                let p = state.players.get_mut(pid);
                match from {
                    AttachDonFrom::Given => {
                        let take = n.min(given_pool.len());
                        for d in given_pool.drain(0..take) {
                            if let Some(orig) = given_origin.get(&d) {
                                came_from.insert(d.clone(), orig.clone());
                            }
                            taken.push(d);
                        }
                    }
                    AttachDonFrom::Active => {
                        let take = n.min(p.active_don.len());
                        for d in p.active_don.drain(0..take) {
                            came_from.insert(d.clone(), "active".to_string());
                            taken.push(d);
                        }
                    }
                    AttachDonFrom::Rested => {
                        let take = n.min(p.rested_don.len());
                        for d in p.rested_don.drain(0..take) {
                            came_from.insert(d.clone(), "rested".to_string());
                            taken.push(d);
                        }
                    }
                    AttachDonFrom::CostArea => {
                        let take_a = n.min(p.active_don.len());
                        for d in p.active_don.drain(0..take_a) {
                            came_from.insert(d.clone(), "active".to_string());
                            taken.push(d);
                        }
                        let rem = n - taken.len();
                        let take_r = rem.min(p.rested_don.len());
                        for d in p.rested_don.drain(0..take_r) {
                            came_from.insert(d.clone(), "rested".to_string());
                            taken.push(d);
                        }
                    }
                }
                taken
            };
            let put_back = |state: &mut crate::model::GameState, cards: Vec<String>, came_from: &std::collections::HashMap<String, String>| {
                let p = state.players.get_mut(pid);
                for d in cards.into_iter().rev() {
                    match came_from.get(&d).map(String::as_str) {
                        Some("active") => p.active_don.insert(0, d),
                        Some("rested") => p.rested_don.insert(0, d),
                        Some(orig) if orig == leader_id => p.leader_attached_don.insert(0, d),
                        Some(orig) => {
                            if let Some(card) = p.board.iter_mut().find(|c| c.instance_id == orig) {
                                card.attached_don.get_or_insert_with(Vec::new).insert(0, d);
                            } else {
                                p.rested_don.insert(0, d);
                            }
                        }
                        None => match from {
                            AttachDonFrom::Rested => p.rested_don.insert(0, d),
                            _ => p.active_don.insert(0, d),
                        },
                    }
                }
            };

            let moved = take_don(ctx.state, want, &mut given_pool, &mut came_from);
            match target {
                AttachDonTarget::Leader(_) => {
                    let n = moved.len();
                    ctx.state.players.get_mut(pid).leader_attached_don.extend(moved);
                    ctx.events.push(json!({
                        "type": "don-attached",
                        "playerId": pid.as_str(),
                        "targetInstanceId": leader_id,
                        "count": n,
                    }));
                }
                AttachDonTarget::Bound { binding, each: Some(true) } => {
                    put_back(ctx.state, moved, &came_from);
                    let targets = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
                    for target_id in targets {
                        let exists = target_id == leader_id
                            || ctx
                                .state
                                .players
                                .get(pid)
                                .board
                                .iter()
                                .any(|c| c.instance_id == target_id);
                        if !exists {
                            continue;
                        }
                        let share = take_don(ctx.state, want, &mut given_pool, &mut came_from);
                        if share.is_empty() {
                            break;
                        }
                        let n = share.len();
                        if target_id == leader_id {
                            ctx.state.players.get_mut(pid).leader_attached_don.extend(share);
                        } else if let Some(c) = ctx
                            .state
                            .players
                            .get_mut(pid)
                            .board
                            .iter_mut()
                            .find(|c| c.instance_id == target_id)
                        {
                            c.attached_don.get_or_insert_with(Vec::new).extend(share);
                        }
                        ctx.events.push(json!({
                            "type": "don-attached",
                            "playerId": pid.as_str(),
                            "targetInstanceId": target_id,
                            "count": n,
                        }));
                    }
                }
                AttachDonTarget::Bound { binding, .. } => {
                    let target_id = ctx
                        .execution
                        .bindings
                        .get(&binding)
                        .and_then(|v| v.first())
                        .cloned();
                    let Some(tid) = target_id else {
                        put_back(ctx.state, moved, &came_from);
                        return None;
                    };
                    let exists = tid == leader_id
                        || ctx
                            .state
                            .players
                            .get(pid)
                            .board
                            .iter()
                            .any(|c| c.instance_id == tid);
                    if !exists {
                        put_back(ctx.state, moved, &came_from);
                        return None;
                    }
                    let n = moved.len();
                    if tid == leader_id {
                        ctx.state.players.get_mut(pid).leader_attached_don.extend(moved);
                    } else if let Some(c) = ctx
                        .state
                        .players
                        .get_mut(pid)
                        .board
                        .iter_mut()
                        .find(|c| c.instance_id == tid)
                    {
                        c.attached_don.get_or_insert_with(Vec::new).extend(moved);
                    }
                    ctx.events.push(json!({
                        "type": "don-attached",
                        "playerId": pid.as_str(),
                        "targetInstanceId": tid,
                        "count": n,
                    }));
                }
            }
            None
        }
        MechanicEffect::GiveRestedDon {
            player,
            count,
            card_type,
            recipient,
            name,
            any_of_types,
            any_of_attributes,
            type_including,
            from,
            either_owner,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let from_kind = from.unwrap_or(GiveDonFrom::Rested);
            let available = |owner_id: PlayerId| -> usize {
                let p = ctx.state.players.get(owner_id);
                match from_kind {
                    GiveDonFrom::CostArea => p.active_don.len() + p.rested_don.len(),
                    GiveDonFrom::Active => p.active_don.len(),
                    GiveDonFrom::Rested => p.rested_don.len(),
                }
            };
            let type_matches = |cn: &str, attrs: &[&str]| -> bool {
                if let Some(ref t) = card_type {
                    if !ctx.db.has_card_type(cn, t) {
                        return false;
                    }
                }
                if let Some(ref n) = name {
                    if !ctx.db.has_card_name(cn, n) {
                        return false;
                    }
                }
                if let Some(ref types) = any_of_types {
                    if !types.iter().any(|t| ctx.db.has_card_type(cn, t)) {
                        return false;
                    }
                }
                if let Some(ref req_attrs) = any_of_attributes {
                    if !req_attrs.iter().any(|a| attrs.contains(&a.as_str())) {
                        return false;
                    }
                }
                if let Some(ref ti) = type_including {
                    if !ctx.db.has_card_type_including(cn, ti) {
                        return false;
                    }
                }
                true
            };
            let owners: Vec<PlayerId> = if either_owner.unwrap_or(false) {
                vec![pid, pid.opponent()]
            } else {
                vec![pid]
            };
            let mut eligible_ids = Vec::new();
            let mut any_avail = false;
            for owner_id in owners {
                if available(owner_id) == 0 {
                    continue;
                }
                any_avail = true;
                let owner = ctx.state.players.get(owner_id);
                if recipient != Some(DonRecipient::Character) {
                    let attrs = ctx.db.card_attributes(ctx.db.require(&owner.leader_card_number));
                    if type_matches(&owner.leader_card_number, &attrs) {
                        eligible_ids.push(format!("{}-leader", owner_id.as_str()));
                    }
                }
                if recipient != Some(DonRecipient::Leader) {
                    for card in &owner.board {
                        let attrs = board_card_attributes(ctx.state, card, ctx.db);
                        if type_matches(&card.card_number, &attrs) {
                            eligible_ids.push(card.instance_id.clone());
                        }
                    }
                }
            }
            if eligible_ids.is_empty() || !any_avail {
                return None;
            }
            let from_str = match from_kind {
                GiveDonFrom::Rested => None,
                GiveDonFrom::Active => Some("active".to_string()),
                GiveDonFrom::CostArea => Some("cost-area".to_string()),
            };
            Some(MechanicPendingChoice::GiveRestedDon {
                execution: Box::new(ctx.execution.clone()),
                player_id: pid,
                eligible_instance_ids: eligible_ids,
                count,
                card_type,
                from: from_str,
                either_owner,
            })
        }
        MechanicEffect::ReturnDon { player, count, from } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            ctx.signals.push(MechanicSignal::DonReturned {
                player_id: pid,
                count,
            });
            let src_cn = ctx.execution.context.source.card_number.clone();
            let src_id = ctx.execution.context.source.instance_id.clone();
            return_don_to_deck(
                ctx.state,
                pid,
                count.max(0) as usize,
                &src_cn,
                &src_id,
                &mut ctx.events,
                from == Some(ReturnDonFrom::Active),
                ctx.db,
            );
            None
        }
        MechanicEffect::ReturnDonChoice {
            player,
            min,
            effect,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            if (field_don_count(ctx.state, pid) as i64) < min {
                return None;
            }
            let pref = match player {
                PlayerRefOrEither::Opponent => PlayerRef::Opponent,
                _ => PlayerRef::Self_,
            };
            Some(MechanicPendingChoice::ReturnDonChoice {
                execution: Box::new(ctx.execution.clone()),
                player: pref,
                min,
                effect,
            })
        }
        MechanicEffect::RestDon { player, count } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let p = ctx.state.players.get_mut(pid);
            let take = (count.max(0) as usize).min(p.active_don.len());
            let moved: Vec<String> = p.active_don.drain(0..take).collect();
            p.rested_don.extend(moved);
            None
        }
        MechanicEffect::ReturnGivenDon {
            player,
            count,
            binding,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let leader_id = format!("{}-leader", pid.as_str());
            if let Some(bind) = binding {
                let holders = ctx.execution.bindings.get(&bind).cloned().unwrap_or_default();
                let p = ctx.state.players.get_mut(pid);
                for holder in holders {
                    if holder == leader_id {
                        if !p.leader_attached_don.is_empty() {
                            let d = p.leader_attached_don.remove(0);
                            p.rested_don.push(d);
                        }
                    } else if let Some(card) = p.board.iter_mut().find(|c| c.instance_id == holder) {
                        if let Some(ref mut ad) = card.attached_don {
                            if !ad.is_empty() {
                                let d = ad.remove(0);
                                p.rested_don.push(d);
                            }
                        }
                    }
                }
                return None;
            }
            let mut remaining = count.max(0) as usize;
            let p = ctx.state.players.get_mut(pid);
            for card in &mut p.board {
                if remaining == 0 {
                    break;
                }
                if let Some(ref mut ad) = card.attached_don {
                    let take = remaining.min(ad.len());
                    let moved: Vec<String> = ad.drain(0..take).collect();
                    remaining -= moved.len();
                    p.rested_don.extend(moved);
                }
            }
            if remaining > 0 {
                let take = remaining.min(p.leader_attached_don.len());
                let moved: Vec<String> = p.leader_attached_don.drain(0..take).collect();
                p.rested_don.extend(moved);
            }
            None
        }
        MechanicEffect::ActivateDon { player, count } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let from_char = ctx
                .db
                .get(&ctx.execution.context.source.card_number)
                .is_some_and(|d| d.category == crate::static_dsl::CardCategory::Character);
            if from_char
                && ctx
                    .state
                    .players
                    .get(pid)
                    .cannot_activate_don_by_character_until_turn
                    .is_some_and(|t| t >= ctx.state.turn)
            {
                return None;
            }
            let p = ctx.state.players.get_mut(pid);
            let take = (count.max(0) as usize).min(p.rested_don.len());
            let activated: Vec<String> = p.rested_don.drain(0..take).collect();
            let n = activated.len();
            p.active_don.extend(activated);
            if n > 0 {
                ctx.events.push(json!({
                    "type": "don-activated",
                    "playerId": pid.as_str(),
                    "count": n,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                }));
            }
            None
        }
        MechanicEffect::AddDonAtEndOfTurn { player, count } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let p = ctx.state.players.get_mut(pid);
            p.add_don_at_end_of_turn = Some(p.add_don_at_end_of_turn.unwrap_or(0) + count);
            None
        }
        MechanicEffect::EqualizeDonAtEndOfTurn { player } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let turn = ctx.state.turn;
            let src_cn = ctx.execution.context.source.card_number.clone();
            let src_id = ctx.execution.context.source.instance_id.clone();
            ctx.state
                .players
                .get_mut(pid)
                .end_of_turn_don_equalize
                .get_or_insert_with(Vec::new)
                .push(EndOfTurnDonEqualize {
                    turn,
                    source_card_number: src_cn,
                    source_instance_id: src_id,
                });
            None
        }
        MechanicEffect::DeckTopToLifeAtEndOfTurn { player, count } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let turn = ctx.state.turn;
            ctx.state
                .players
                .get_mut(pid)
                .end_of_turn_life_from_deck
                .get_or_insert_with(Vec::new)
                .push(EndOfTurnLifeFromDeck { turn, count });
            None
        }
        MechanicEffect::RestDonAtNextMain { player, count } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let p = ctx.state.players.get_mut(pid);
            p.don_rested_at_next_main = Some(p.don_rested_at_next_main.unwrap_or(0) + count);
            None
        }
        MechanicEffect::HoldDonFromRefresh { player, count } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let p = ctx.state.players.get_mut(pid);
            let held = count.max(0).min(p.rested_don.len() as i64);
            p.don_held_from_refresh = Some(held);
            None
        }
        MechanicEffect::DiscountNextPlay {
            player,
            name,
            min_cost,
            amount,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let turn = ctx.state.turn;
            ctx.state.players.get_mut(pid).play_discount = Some(PlayDiscount {
                name,
                min_cost,
                amount,
                turn,
            });
            None
        }
        MechanicEffect::AddDon {
            player,
            count,
            rested,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let p = ctx.state.players.get_mut(pid);
            let take = (count.max(0) as usize).min(p.don_deck.len());
            let moved: Vec<String> = p.don_deck.drain(0..take).collect();
            let n = moved.len();
            if rested {
                p.rested_don.extend(moved);
            } else {
                p.active_don.extend(moved);
            }
            if n > 0 {
                ctx.events.push(json!({
                    "type": "don-added",
                    "playerId": pid.as_str(),
                    "count": n,
                    "rested": rested,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                }));
            }
            None
        }
        MechanicEffect::ActivateDonAtEndOfTurn {
            player,
            count,
            after_end_of_turn_effects,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            if after_end_of_turn_effects.unwrap_or(false) {
                ctx.state.players.get_mut(pid).activate_don_at_end_of_turn += count;
            } else {
                let turn = ctx.state.turn;
                ctx.state
                    .end_of_turn_don_activation
                    .get_or_insert_with(Vec::new)
                    .push(EndOfTurnDonActivation {
                        player_id: pid,
                        turn,
                        count,
                    });
            }
            None
        }
        _ => unreachable!("non-don effect routed to handle_don"),
    }
}
