use crate::mechanic_dsl::PlayerId;
use crate::model::{BoardCard, CardInstance, GameState, TurnPlayerCounter};
use serde_json::{json, Value};

pub fn knock_out(
    state: &mut GameState,
    owner_id: PlayerId,
    instance_id: &str,
    source_card_number: &str,
) -> Option<(BoardCard, Vec<Value>)> {
    let player = state.players.get_mut(owner_id);
    let index = player.board.iter().position(|c| c.instance_id == instance_id)?;
    let card = player.board.remove(index);
    if let Some(ref don) = card.attached_don {
        player.rested_don.extend(don.iter().cloned());
    }
    player.trash.push(CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: None,
    });
    let counter = state
        .character_koed_on_turn
        .get_or_insert(TurnPlayerCounter { p1: None, p2: None });
    match owner_id {
        PlayerId::P1 => counter.p1 = Some(state.turn as i64),
        PlayerId::P2 => counter.p2 = Some(state.turn as i64),
    }
    let ev = json!({
        "type": "character-ko",
        "playerId": owner_id.as_str(),
        "cardInstanceId": card.instance_id,
        "cardNumber": card.card_number,
        "sourceCardNumber": source_card_number,
    });
    Some((card, vec![ev]))
}

pub fn replacement_key(state: &GameState, player_id: PlayerId, owner_id: &str) -> String {
    format!("{}:{}:{owner_id}:replacement", state.turn, player_id.as_str())
}
