use crate::card_db::CardDb;
use crate::mechanic_dsl::{CardZone, PlayerId};
use crate::model::{CardInstance, GameResultReason, GameState, PendingTrigger, Phase};
use crate::static_eval::face_up_life_banks_to_deck;
use serde_json::{json, Value};

fn zone_str(z: CardZone) -> &'static str {
    match z {
        CardZone::Deck => "deck",
        CardZone::Hand => "hand",
        CardZone::Life => "life",
        CardZone::Board => "board",
        CardZone::Trash => "trash",
        CardZone::Stage => "stage",
    }
}

fn life_position_of(index: usize) -> &'static str {
    if index == 0 { "top" } else { "bottom" }
}

pub fn bank_damaged_life_card(
    state: &mut GameState,
    player_id: PlayerId,
    card: CardInstance,
    db: &CardDb,
) -> Vec<Value> {
    let face_up = card.face_up.unwrap_or(false);
    let to_deck = face_up && face_up_life_banks_to_deck(state, player_id, db);
    let landed = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: None,
    };
    if to_deck {
        state.players.get_mut(player_id).deck.push(landed);
    } else {
        state.players.get_mut(player_id).hand.push(landed);
    }
    let mut ev = json!({
        "type": "card-moved",
        "playerId": player_id.as_str(),
        "cardInstanceId": card.instance_id,
        "cardNumber": card.card_number,
        "from": "life",
        "to": if to_deck { "deck" } else { "hand" },
        "position": if to_deck { "bottom" } else { "top" },
    });
    if !face_up && !to_deck {
        ev["identityVisibleTo"] = json!(player_id.as_str());
    }
    vec![ev]
}

pub fn add_to_life(
    state: &mut GameState,
    player_id: PlayerId,
    card: CardInstance,
    from: CardZone,
    position: &str,
    face_up: bool,
    source_card_number: Option<&str>,
) -> Vec<Value> {
    let entry = CardInstance {
        instance_id: card.instance_id,
        card_number: card.card_number,
        face_up: if face_up { Some(true) } else { None },
    };
    let life = &mut state.players.get_mut(player_id).life;
    if position == "top" {
        life.insert(0, entry.clone());
    } else {
        life.push(entry.clone());
    }
    let mut ev = json!({
        "type": "card-moved",
        "playerId": player_id.as_str(),
        "cardInstanceId": if face_up { json!(entry.instance_id) } else { Value::Null },
        "cardNumber": if face_up { json!(entry.card_number) } else { Value::Null },
        "from": zone_str(from),
        "to": "life",
        "position": position,
        "faceUp": face_up,
    });
    if let Some(scn) = source_card_number {
        ev["sourceCardNumber"] = json!(scn);
    }
    vec![ev]
}

pub fn take_from_life(
    state: &mut GameState,
    player_id: PlayerId,
    instance_id: &str,
    to: CardZone,
    source_card_number: Option<&str>,
) -> Option<(CardInstance, Vec<Value>)> {
    let life = &mut state.players.get_mut(player_id).life;
    let index = life.iter().position(|c| c.instance_id == instance_id)?;
    let position = life_position_of(index);
    let card = life.remove(index);
    let mut ev = json!({
        "type": "card-moved",
        "playerId": player_id.as_str(),
        "cardInstanceId": card.instance_id,
        "cardNumber": card.card_number,
        "from": "life",
        "to": zone_str(to),
        "position": position,
    });
    if let Some(scn) = source_card_number {
        ev["sourceCardNumber"] = json!(scn);
    }
    if card.face_up != Some(true) && to == CardZone::Hand {
        ev["identityVisibleTo"] = json!(player_id.as_str());
    }
    Some((card, vec![ev]))
}

pub fn take_life_at(
    state: &mut GameState,
    player_id: PlayerId,
    position: &str,
    to: CardZone,
    source_card_number: Option<&str>,
) -> Option<(CardInstance, Vec<Value>)> {
    let life = &state.players.get(player_id).life;
    let id = if position == "top" {
        life.first().map(|c| c.instance_id.clone())
    } else {
        life.last().map(|c| c.instance_id.clone())
    }?;
    take_from_life(state, player_id, &id, to, source_card_number)
}

pub fn deal_damage(state: &mut GameState, player_id: PlayerId, banish: bool) -> Vec<Value> {
    assert!(state.pending_trigger.is_none(), "PENDING_TRIGGER_ALREADY_OPEN");
    let player = state.players.get_mut(player_id);
    if player.life.is_empty() {
        let winner = player_id.opponent();
        state.phase = Phase::Finished;
        state.winner = Some(winner);
        state.result_reason = Some(GameResultReason::Life);
        return vec![json!({
            "type": "game-ended",
            "winner": winner.as_str(),
            "reason": "life",
        })];
    }
    let damaged = player.life.remove(0);
    let remaining = player.life.len();
    if banish {
        let inst_id = damaged.instance_id.clone();
        let cn = damaged.card_number.clone();
        player.trash.push(damaged);
        return vec![
            json!({
                "type": "damage-taken",
                "playerId": player_id.as_str(),
                "lifeRemaining": remaining,
            }),
            json!({
                "type": "card-moved",
                "playerId": player_id.as_str(),
                "cardInstanceId": inst_id,
                "cardNumber": cn,
                "from": "life",
                "to": "trash",
            }),
        ];
    }
    state.pending_trigger = Some(PendingTrigger {
        player_id,
        card: damaged,
        resume: None,
        from_effect: Some(true),
    });
    vec![json!({
        "type": "damage-taken",
        "playerId": player_id.as_str(),
        "lifeRemaining": remaining,
    })]
}

pub fn flip_life(
    state: &mut GameState,
    player_id: PlayerId,
    instance_id: &str,
    face_up: bool,
    source_card_number: Option<&str>,
) -> Vec<Value> {
    let life = &mut state.players.get_mut(player_id).life;
    let Some(index) = life.iter().position(|c| c.instance_id == instance_id) else {
        return Vec::new();
    };
    let card = &mut life[index];
    if card.face_up.unwrap_or(false) == face_up {
        return Vec::new();
    }
    card.face_up = Some(face_up);
    let mut ev = json!({
        "type": "life-flipped",
        "playerId": player_id.as_str(),
        "cardInstanceId": card.instance_id,
        "cardNumber": if face_up { json!(card.card_number) } else { Value::Null },
        "faceUp": face_up,
        "position": life_position_of(index),
    });
    if let Some(scn) = source_card_number {
        ev["sourceCardNumber"] = json!(scn);
    }
    vec![ev]
}
