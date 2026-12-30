use crate::bundle::{DonPosture, DonTurn};
use crate::card_db::CardDb;
use crate::mechanic_dsl::PlayerId;
use crate::model::{DonReturnRecord, GameState};
use serde_json::{json, Value};
use std::collections::HashMap;

pub const DON_POOL_ACTIVE: &str = "active";
pub const DON_POOL_RESTED: &str = "rested";
pub const DON_CARD_NUMBER: &str = "DON!!";

fn leader_instance_id(player_id: PlayerId) -> String {
    format!("{}-leader", player_id.as_str())
}

fn don_pool<'a>(state: &'a GameState, player_id: PlayerId, pool: &str) -> Option<&'a [String]> {
    let player = state.players.get(player_id);
    if pool == DON_POOL_ACTIVE {
        return Some(&player.active_don);
    }
    if pool == DON_POOL_RESTED {
        return Some(&player.rested_don);
    }
    if pool == leader_instance_id(player_id) {
        return Some(&player.leader_attached_don);
    }
    player
        .board
        .iter()
        .find(|c| c.instance_id == pool)
        .and_then(|c| c.attached_don.as_deref())
}

fn don_pool_mut<'a>(
    state: &'a mut GameState,
    player_id: PlayerId,
    pool: &str,
) -> Option<&'a mut Vec<String>> {
    let player = state.players.get_mut(player_id);
    if let Some(card) = player.board.iter_mut().find(|c| c.instance_id == pool) {
        return Some(card.attached_don.get_or_insert_with(Vec::new));
    }
    if pool == DON_POOL_ACTIVE {
        return Some(&mut player.active_don);
    }
    if pool == DON_POOL_RESTED {
        return Some(&mut player.rested_don);
    }
    if pool == format!("{}-leader", player_id.as_str()) {
        return Some(&mut player.leader_attached_don);
    }
    None
}

pub fn field_don_count(state: &GameState, player_id: PlayerId) -> usize {
    let player = state.players.get(player_id);
    player.active_don.len()
        + player.rested_don.len()
        + player.leader_attached_don.len()
        + player
            .board
            .iter()
            .map(|c| c.attached_don.as_ref().map_or(0, Vec::len))
            .sum::<usize>()
}

pub fn attach_don(state: &mut GameState, player_id: PlayerId, target_instance_id: &str, don: Vec<String>) {
    let player = state.players.get_mut(player_id);
    if target_instance_id == format!("{}-leader", player_id.as_str()) {
        player.leader_attached_don.extend(don);
        return;
    }
    let card = player
        .board
        .iter_mut()
        .find(|c| c.instance_id == target_instance_id)
        .unwrap_or_else(|| panic!("MISSING_DON_TARGET: {target_instance_id}"));
    card.attached_don.get_or_insert_with(Vec::new).extend(don);
}

pub fn add_don_from_deck(
    state: &mut GameState,
    player_id: PlayerId,
    count: usize,
    rested: bool,
) -> usize {
    let player = state.players.get_mut(player_id);
    let take = count.min(player.don_deck.len());
    let moved: Vec<String> = player.don_deck.drain(0..take).collect();
    if rested {
        player.rested_don.extend(moved);
    } else {
        player.active_don.extend(moved);
    }
    take
}

pub fn active_don_owner(state: &GameState, instance_id: &str) -> Option<PlayerId> {
    [PlayerId::P1, PlayerId::P2]
        .into_iter()
        .find(|&pid| state.players.get(pid).active_don.iter().any(|d| d == instance_id))
}

pub fn field_don_ids(state: &GameState, player_id: PlayerId) -> Vec<String> {
    let player = state.players.get(player_id);
    let mut out = Vec::with_capacity(field_don_count(state, player_id));
    out.extend(player.active_don.iter().cloned());
    out.extend(player.rested_don.iter().cloned());
    out.extend(player.leader_attached_don.iter().cloned());
    for card in &player.board {
        if let Some(ref don) = card.attached_don {
            out.extend(don.iter().cloned());
        }
    }
    out
}

fn don_pool_of(state: &GameState, player_id: PlayerId, don: &str) -> Option<String> {
    let player = state.players.get(player_id);
    if player.active_don.iter().any(|d| d == don) {
        return Some(DON_POOL_ACTIVE.to_string());
    }
    if player.rested_don.iter().any(|d| d == don) {
        return Some(DON_POOL_RESTED.to_string());
    }
    if player.leader_attached_don.iter().any(|d| d == don) {
        return Some(leader_instance_id(player_id));
    }
    player
        .board
        .iter()
        .find(|c| c.attached_don.as_ref().is_some_and(|ad| ad.iter().any(|d| d == don)))
        .map(|c| c.instance_id.clone())
}

#[allow(clippy::too_many_arguments)]
pub fn return_don_to_deck(
    state: &mut GameState,
    player_id: PlayerId,
    count: usize,
    source_card_number: &str,
    source_instance_id: &str,
    events: &mut Vec<Value>,
    from_active: bool,
    db: &CardDb,
) -> usize {
    let mut returned: Vec<String> = Vec::new();
    let mut origins: Vec<String> = Vec::new();
    let take_from = |zone: &mut Vec<String>, pool: &str, returned: &mut Vec<String>, origins: &mut Vec<String>| {
        let want = count.saturating_sub(returned.len()).min(zone.len());
        let moved: Vec<String> = zone.drain(0..want).collect();
        for _ in 0..moved.len() {
            origins.push(pool.to_string());
        }
        returned.extend(moved);
    };

    {
        let player = state.players.get_mut(player_id);
        if from_active {
            take_from(&mut player.active_don, DON_POOL_ACTIVE, &mut returned, &mut origins);
        } else {
            take_from(&mut player.rested_don, DON_POOL_RESTED, &mut returned, &mut origins);
            take_from(&mut player.active_don, DON_POOL_ACTIVE, &mut returned, &mut origins);
            let lid = format!("{}-leader", player_id.as_str());
            take_from(&mut player.leader_attached_don, &lid, &mut returned, &mut origins);
            for card in &mut player.board {
                if returned.len() >= count {
                    break;
                }
                if let Some(ref mut ad) = card.attached_don {
                    let id = card.instance_id.clone();
                    take_from(ad, &id, &mut returned, &mut origins);
                }
            }
        }
        player.don_deck.extend(returned.iter().cloned());
    }

    if !returned.is_empty() {
        events.push(json!({
            "type": "don-returned",
            "playerId": player_id.as_str(),
            "count": returned.len(),
            "sourceCardNumber": source_card_number,
        }));
    }
    if !origins.is_empty() && !from_active {
        let existing_origins = state
            .don_return
            .as_ref()
            .filter(|dr| dr.player_id == player_id)
            .map(|dr| dr.origins.clone())
            .unwrap_or_default();
        let existing_field = state
            .don_return
            .as_ref()
            .filter(|dr| dr.player_id == player_id)
            .map(|dr| dr.on_field_at_payment.clone());
        let on_field_at_payment = existing_field.unwrap_or_else(|| field_don_ids(state, player_id));
        let mut combined_origins = existing_origins;
        combined_origins.extend(origins);
        state.don_return = Some(DonReturnRecord {
            player_id,
            source_card_number: source_card_number.to_string(),
            source_instance_id: source_instance_id.to_string(),
            origins: combined_origins,
            on_field_at_payment,
        });
    }

    let stood_in: HashMap<String, Option<String>> = field_don_ids(state, player_id)
        .into_iter()
        .map(|don| {
            let p = don_pool_of(state, player_id, &don);
            (don, p)
        })
        .collect();

    if !returned.is_empty() {
        let on_own_turn = state.turn_player_id == player_id;
        let leader_cn = state.players.get(player_id).leader_card_number.clone();
        let mut candidate_indices: Vec<usize> = Vec::new();
        for c in &state.players.get(player_id).board {
            if let Some(idxs) = db.don_returned_by_card.get(&c.card_number) {
                candidate_indices.extend_from_slice(idxs);
            }
        }
        if candidate_indices.len() > 1 {
            candidate_indices.sort_unstable();
            candidate_indices.dedup();
        }
        for r_idx in candidate_indices {
            let reaction = &db.don_returned_reactions[r_idx];
            let is_own = reaction.turn == DonTurn::Own;
            if if is_own { !on_own_turn } else { on_own_turn } {
                continue;
            }
            let leader_matches = reaction
                .leader_has_type
                .as_deref()
                .is_none_or(|t| db.has_card_type(&leader_cn, t));
            if !reaction.mandatory_once_per_turn.unwrap_or(false) && !leader_matches {
                continue;
            }
            let matching_ids: Vec<String> = state
                .players
                .get(player_id)
                .board
                .iter()
                .filter(|c| c.card_number == reaction.card_number)
                .map(|c| c.instance_id.clone())
                .collect();
            for inst_id in matching_ids {
                let key = if reaction.mandatory_once_per_turn.unwrap_or(false) {
                    format!("{}:{}:{inst_id}:don-return", state.turn, player_id.as_str())
                } else {
                    format!("{}:{}:{inst_id}:don-returned-reaction", state.turn, player_id.as_str())
                };
                if state.once_per_turn.iter().any(|k| k == &key) {
                    continue;
                }
                state.once_per_turn.push(key);
                if !leader_matches {
                    continue;
                }
                if let Some(ref add_spec) = reaction.add_don {
                    let rested = add_spec.posture == DonPosture::Rested;
                    let added = add_don_from_deck(state, player_id, add_spec.count.max(0) as usize, rested);
                    if added > 0 {
                        events.push(json!({
                            "type": "don-added",
                            "playerId": player_id.as_str(),
                            "count": added,
                            "rested": rested,
                            "sourceCardNumber": reaction.card_number,
                        }));
                    }
                }
                if let Some(act_count) = reaction.activate_don {
                    let player = state.players.get_mut(player_id);
                    let take = (act_count.max(0) as usize).min(player.rested_don.len());
                    let activated: Vec<String> = player.rested_don.drain(0..take).collect();
                    let n = activated.len();
                    player.active_don.extend(activated);
                    if n > 0 {
                        events.push(json!({
                            "type": "don-activated",
                            "playerId": player_id.as_str(),
                            "count": n,
                            "sourceCardNumber": reaction.card_number,
                        }));
                    }
                }
            }
        }
    }

    if state.don_return.as_ref().is_some_and(|dr| dr.player_id == player_id) {
        let on_field_prev = state.don_return.as_ref().unwrap().on_field_at_payment.clone();
        let filtered: Vec<String> = on_field_prev
            .into_iter()
            .filter(|don| match stood_in.get(don) {
                None => true,
                Some(prev_pool) => prev_pool == &don_pool_of(state, player_id, don),
            })
            .collect();
        if let Some(ref mut dr) = state.don_return {
            dr.on_field_at_payment = filtered;
        }
    }

    returned.len()
}

pub fn don_pool_size(
    state: &GameState,
    player_id: PlayerId,
    pool: &str,
    on_field_at_payment: Option<&[String]>,
) -> usize {
    let held = don_pool(state, player_id, pool).unwrap_or(&[]);
    match on_field_at_payment {
        None => held.len(),
        Some(allowed) => held.iter().filter(|d| allowed.iter().any(|a| a == *d)).count(),
    }
}

pub fn don_return_pools(
    state: &GameState,
    player_id: PlayerId,
    unplaced_origins: &[String],
    on_field_at_payment: Option<&[String]>,
) -> Vec<String> {
    let player = state.players.get(player_id);
    let mut candidates = vec![
        DON_POOL_RESTED.to_string(),
        DON_POOL_ACTIVE.to_string(),
        leader_instance_id(player_id),
    ];
    for card in &player.board {
        candidates.push(card.instance_id.clone());
    }
    candidates
        .into_iter()
        .filter(|pool| {
            don_pool_size(state, player_id, pool, on_field_at_payment) > 0
                || unplaced_origins.iter().any(|o| o == pool)
        })
        .collect()
}

pub fn don_return_has_choice(
    state: &GameState,
    player_id: PlayerId,
    unplaced_origins: &[String],
    on_field_at_payment: Option<&[String]>,
) -> bool {
    don_return_pools(state, player_id, unplaced_origins, on_field_at_payment)
        .into_iter()
        .any(|pool| {
            don_pool_size(state, player_id, &pool, on_field_at_payment) > 0
                && unplaced_origins.iter().any(|o| o != &pool)
        })
}

pub fn place_returned_don(
    state: &mut GameState,
    player_id: PlayerId,
    origins: &[String],
    pool: &str,
    on_field_at_payment: Option<&[String]>,
) -> Vec<String> {
    let mut remaining = origins.to_vec();
    if let Some(pos) = remaining.iter().position(|o| o == pool) {
        remaining.remove(pos);
        return remaining;
    }
    let origin = if remaining.is_empty() {
        panic!("NO_DON_RETURN_PENDING");
    } else {
        remaining.remove(0)
    };
    let taken = {
        let target = don_pool_mut(state, player_id, pool).unwrap_or_else(|| {
            panic!("EMPTY_DON_POOL: {pool}");
        });
        let idx = target
            .iter()
            .rposition(|don| on_field_at_payment.is_none_or(|allowed| allowed.iter().any(|a| a == don)))
            .unwrap_or_else(|| panic!("EMPTY_DON_POOL: {pool}"));
        target.remove(idx)
    };
    let given_back = {
        let player = state.players.get_mut(player_id);
        player.don_deck.push(taken);
        if player.don_deck.is_empty() {
            panic!("EMPTY_DON_DECK");
        }
        player.don_deck.remove(0)
    };
    if let Some(source) = don_pool_mut(state, player_id, &origin) {
        source.push(given_back);
    } else {
        state.players.get_mut(player_id).rested_don.push(given_back);
    }
    remaining
}
