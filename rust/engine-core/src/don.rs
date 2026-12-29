use crate::mechanic_dsl::PlayerId;
use crate::model::GameState;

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
        .unwrap_or_else(|| panic!("MISSING_CARD: {target_instance_id}"));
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
