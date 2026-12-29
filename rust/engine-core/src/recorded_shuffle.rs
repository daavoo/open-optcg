use crate::mechanic_dsl::PlayerId;
use crate::model::{CardInstance, GameState};
use crate::rng::shuffle;

pub fn in_recorded_order<T: Clone>(
    cards: &[T],
    recorded: &[String],
    card_number_of: impl Fn(&T) -> &str,
) -> Vec<T> {
    let mut left: Vec<T> = cards.to_vec();
    let mut ordered = Vec::with_capacity(recorded.len());
    for card_number in recorded {
        let idx = left
            .iter()
            .position(|c| card_number_of(c) == card_number.as_str())
            .unwrap_or_else(|| {
                panic!("RECORDED_SHUFFLE_MISMATCH: {card_number} not among cards being shuffled")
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

pub fn shuffle_cards(state: &mut GameState, player_id: PlayerId, cards: &[CardInstance]) -> Vec<CardInstance> {
    let (drawn, next_rng) = shuffle(cards, state.rng_state);
    state.rng_state = next_rng;
    let recorded_order = state.recorded_shuffles.as_ref().and_then(|rs| {
        let slot = rs.dealt.get(player_id).len();
        rs.orders.get(player_id).get(slot).cloned()
    });
    let items = match recorded_order {
        Some(order) => in_recorded_order(cards, &order, |c| &c.card_number),
        None => drawn,
    };
    if let Some(ref mut rs) = state.recorded_shuffles {
        rs.dealt
            .get_mut(player_id)
            .push(items.iter().map(|c| c.instance_id.clone()).collect());
    }
    items
}
