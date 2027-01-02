use crate::mechanic_dsl::PlayerId;
use crate::model::{CardInstance, GameState};
use crate::rng::shuffle;

// Each recorded entry names a card by instance id or, when no card being
// shuffled has that id, by card number (the first copy left).
pub fn in_recorded_order(cards: &[CardInstance], recorded: &[String]) -> Vec<CardInstance> {
    let mut left: Vec<CardInstance> = cards.to_vec();
    let mut ordered = Vec::with_capacity(recorded.len());
    for entry in recorded {
        let idx = left
            .iter()
            .position(|c| c.instance_id == *entry)
            .or_else(|| left.iter().position(|c| c.card_number == *entry))
            .unwrap_or_else(|| {
                panic!("RECORDED_SHUFFLE_MISMATCH: {entry} not among cards being shuffled")
            });
        ordered.push(left.remove(idx));
    }
    if !left.is_empty() {
        panic!(
            "RECORDED_SHUFFLE_MISMATCH: recorded order names {} cards and {} are being shuffled",
            recorded.len(),
            cards.len()
        );
    }
    ordered
}

// The opening order must name exactly the cards the opening shuffle deals. Later
// shuffles (a mulligan, a deck shuffle mid-game) take whatever the deck holds
// then, so ahead of play their orders can only be held to the deck's cards.
pub fn validate_recorded_orders(
    deck_cards: &[String],
    opening_cards: &[String],
    orders: &[Vec<String>],
) -> Result<(), String> {
    for (slot, recorded) in orders.iter().enumerate() {
        let pool = if slot == 0 { opening_cards } else { deck_cards };
        let mut left: Vec<&str> = pool.iter().map(String::as_str).collect();
        for card_number in recorded {
            let Some(idx) = left.iter().position(|c| *c == card_number.as_str()) else {
                return Err(format!(
                    "RECORDED_SHUFFLE_MISMATCH: {card_number} not among cards being shuffled"
                ));
            };
            left.remove(idx);
        }
        if slot == 0 && !left.is_empty() {
            return Err(format!(
                "RECORDED_SHUFFLE_MISMATCH: recorded order names {} cards and {} are being shuffled",
                recorded.len(),
                pool.len()
            ));
        }
    }
    Ok(())
}

pub fn shuffle_cards(state: &mut GameState, player_id: PlayerId, cards: &[CardInstance]) -> Vec<CardInstance> {
    let (drawn, next_rng) = shuffle(cards, state.rng_state);
    state.rng_state = next_rng;
    let recorded_order = state.recorded_shuffles.as_ref().and_then(|rs| {
        let slot = rs.dealt.get(player_id).len();
        rs.orders.get(player_id).get(slot).cloned()
    });
    let items = match recorded_order {
        Some(order) => in_recorded_order(cards, &order),
        None => drawn,
    };
    if let Some(ref mut rs) = state.recorded_shuffles {
        rs.dealt
            .get_mut(player_id)
            .push(items.iter().map(|c| c.instance_id.clone()).collect());
    }
    items
}
