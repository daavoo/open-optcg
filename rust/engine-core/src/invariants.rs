use crate::card_db::CardDb;
use crate::mechanic_dsl::PlayerId;
use crate::model::{CardInstance, GameState, PendingEffect, Phase, PlayerState};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameInvariantError(pub String);

impl std::fmt::Display for GameInvariantError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "GAME_INVARIANT: {}", self.0)
    }
}

impl std::error::Error for GameInvariantError {}

fn fail<T>(message: impl Into<String>) -> Result<T, GameInvariantError> {
    Err(GameInvariantError(message.into()))
}

fn pending_cards(state: &GameState, player_id: PlayerId) -> Vec<&CardInstance> {
    let mut cards = Vec::new();
    let mut current = state.pending_effect.as_ref();
    while let Some(pending) = current {
        match pending {
            PendingEffect::CharacterAreaReplacement {
                player_id: pid,
                card,
                ..
            } if *pid == player_id => {
                cards.push(card);
                current = None;
            }
            PendingEffect::ReturnDon { displaced, .. } => {
                current = displaced.as_deref();
            }
            _ => {
                current = None;
            }
        }
    }
    if let Some(ref trig) = state.pending_trigger {
        if trig.player_id == player_id {
            cards.push(&trig.card);
        }
    }
    cards
}

fn owned_cards(state: &GameState, player_id: PlayerId) -> Vec<&str> {
    let player = state.players.get(player_id);
    let mut ids = Vec::new();
    for c in &player.deck {
        ids.push(c.instance_id.as_str());
    }
    for c in &player.hand {
        ids.push(c.instance_id.as_str());
    }
    for c in &player.life {
        ids.push(c.instance_id.as_str());
    }
    for c in &player.board {
        ids.push(c.instance_id.as_str());
    }
    if let Some(ref st) = player.stage {
        ids.push(st.instance_id.as_str());
    }
    for c in &player.trash {
        ids.push(c.instance_id.as_str());
    }
    for c in pending_cards(state, player_id) {
        ids.push(c.instance_id.as_str());
    }
    ids
}

fn owned_don(player: &PlayerState) -> Vec<&str> {
    let mut ids = Vec::new();
    for d in &player.don_deck {
        ids.push(d.as_str());
    }
    for d in &player.active_don {
        ids.push(d.as_str());
    }
    for d in &player.rested_don {
        ids.push(d.as_str());
    }
    for d in &player.leader_attached_don {
        ids.push(d.as_str());
    }
    for card in &player.board {
        if let Some(ref attached) = card.attached_don {
            for d in attached {
                ids.push(d.as_str());
            }
        }
    }
    ids
}

fn assert_unique(values: &[&str], label: &str) -> Result<(), GameInvariantError> {
    let mut seen = HashSet::with_capacity(values.len());
    for v in values {
        if !seen.insert(*v) {
            return fail(format!("{label} contains duplicates"));
        }
    }
    Ok(())
}

fn assert_same_identities(
    before: &[&str],
    after: &[&str],
    label: &str,
) -> Result<(), GameInvariantError> {
    let mut left = before.to_vec();
    let mut right = after.to_vec();
    left.sort_unstable();
    right.sort_unstable();
    if left != right {
        return fail(format!("{label} identities changed"));
    }
    Ok(())
}

pub fn assert_game_state_invariants(
    state: &GameState,
    exact_don_count: bool,
    unique_identities: bool,
    db: &CardDb,
) -> Result<(), GameInvariantError> {
    assert_game_state_invariants_impl(state, exact_don_count, unique_identities, true, db)
}

pub(crate) fn assert_game_state_invariants_impl(
    state: &GameState,
    exact_don_count: bool,
    unique_identities: bool,
    check_event_len: bool,
    db: &CardDb,
) -> Result<(), GameInvariantError> {
    if state.turn < 1 {
        return fail("turn must be positive");
    }
    if check_event_len && !state.fast_events && state.event_sequence as usize != state.events.len() {
        return fail("event sequence must equal the public event count");
    }
    if state.phase == Phase::Finished && state.winner.is_none() {
        return fail("finished games must have a winner");
    }
    if state.phase != Phase::Finished && state.winner.is_some() {
        return fail("unfinished games cannot have a winner");
    }

    let mut all_card_ids: Vec<String> = Vec::new();
    for player_id in [PlayerId::P1, PlayerId::P2] {
        let player = state.players.get(player_id);
        let pid_str = player_id.as_str();
        if player.board.len() > 5 {
            return fail(format!("{pid_str} board exceeds five cards"));
        }
        let card_ids = owned_cards(state, player_id);
        let don_ids = owned_don(player);
        if unique_identities {
            assert_unique(&card_ids, &format!("{pid_str} cards"))?;
            assert_unique(&don_ids, &format!("{pid_str} DON!!"))?;
        }
        let don_total = db.require(&player.leader_card_number).rules.don_deck_size;
        if exact_don_count && don_ids.len() as i64 != don_total {
            return fail(format!("{pid_str} must own exactly {don_total} DON!!"));
        }
        for id in card_ids {
            all_card_ids.push(id.to_string());
        }
        all_card_ids.push(format!("{pid_str}-leader"));

        if player
            .leader_power_modifiers
            .iter()
            .any(|m| m.expires_at_turn < state.turn)
            || player.board.iter().any(|card| {
                card.power_modifiers
                    .as_deref()
                    .unwrap_or(&[])
                    .iter()
                    .any(|m| m.expires_at_turn < state.turn)
            })
        {
            return fail(format!("{pid_str} has an expired power modifier"));
        }
        if player.board.iter().any(|card| {
            card.cost_modifiers
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .any(|m| m.expires_at_turn < state.turn)
        }) {
            return fail(format!("{pid_str} has an expired cost modifier"));
        }
    }
    if unique_identities {
        let refs: Vec<&str> = all_card_ids.iter().map(String::as_str).collect();
        assert_unique(&refs, "game cards")?;
    }
    Ok(())
}

pub fn assert_transition_invariants(
    previous: &GameState,
    next: &GameState,
    db: &CardDb,
) -> Result<(), GameInvariantError> {
    assert_transition_invariants_impl(previous, next, true, db)
}

pub fn assert_transition_invariants_impl(
    previous: &GameState,
    next: &GameState,
    check_event_len: bool,
    db: &CardDb,
) -> Result<(), GameInvariantError> {
    assert_game_state_invariants_impl(next, false, false, check_event_len, db)?;
    for player_id in [PlayerId::P1, PlayerId::P2] {
        let pid_str = player_id.as_str();
        assert_same_identities(
            &owned_cards(previous, player_id),
            &owned_cards(next, player_id),
            &format!("{pid_str} card"),
        )?;
        assert_same_identities(
            &owned_don(previous.players.get(player_id)),
            &owned_don(next.players.get(player_id)),
            &format!("{pid_str} DON!!"),
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bundle::{CardDefinition, CardRules, MechanicsBundle, MechanicsTables, RulesStamp};
    use crate::create_game::{create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer};
    use crate::model::{CostModifier, PowerModifier};
    use crate::static_dsl::CardCategory;
    use std::collections::BTreeMap;

    fn make_card(cn: &str, cat: CardCategory, don_deck_size: i64) -> CardDefinition {
        CardDefinition {
            card_number: cn.to_string(),
            name: cn.to_string(),
            category: cat,
            colors: vec!["Red".to_string()],
            types: vec!["Test".to_string()],
            attribute: Some("Strike".to_string()),
            cost: Some(1),
            power: Some(5000),
            counter: Some(1000),
            rarity: None,
            rules: CardRules {
                keywords: vec![],
                don_requirement: 0,
                don_deck_size,
                has_trigger: false,
                has_counter_event: false,
                has_printed_effect: false,
                clauses: vec![],
                tokens: vec![],
                name_aliases: vec![],
                identity_wildcard: false,
                cannot_attack: false,
                mentions_cannot_attack: false,
                survives_empty_deck: false,
                wins_on_empty_deck: false,
                deck_type_restriction: String::new(),
                deck_event_cost_limit: None,
                deck_cost_limit: None,
                opening_stage_type: String::new(),
                search_reveal_public: false,
                clause_summaries: BTreeMap::new(),
                copy_limit: 4,
                event_restricted: false,
                trigger_is_dead_weight_debuff: false,
                buffs_all_characters: false,
                ko_clause_mentions_life: false,
                cost_boosts: vec![],
                adds_don_from_don_deck: false,
                event_condition_depends_on_pool: false,
                removal_text: false,
                advantage_text: false,
            },
        }
    }

    fn test_db() -> CardDb {
        CardDb::from_bundle(MechanicsBundle {
            schema_version: 1,
            source_hash: None,
            rules: RulesStamp {
                rules_version: "test".to_string(),
                card_data_hash: "0".repeat(64),
                program_hash: "0".repeat(64),
            },
            cards: vec![
                make_card("L-1", CardCategory::Leader, 10),
                make_card("C-1", CardCategory::Character, 0),
            ],
            mechanics: MechanicsTables {
                event_main: vec![],
                counter_event: vec![],
                on_opponent_attack: vec![],
                leader_watcher: vec![],
                when_attacking: vec![],
                when_rested: vec![],
                activate_main: vec![],
                on_play: vec![],
                on_block: vec![],
                on_ko: vec![],
                on_end_of_your_turn: vec![],
                on_start_of_your_turn: vec![],
                trigger: vec![],
                replacement: vec![],
                damage_replacement: vec![],
            },
            static_abilities: vec![],
            removal_immunities: vec![],
            reaction_rules: vec![],
            don_returned_reactions: vec![],
        })
    }

    fn test_state(db: &CardDb) -> GameState {
        let deck = ResolvedDeck {
            leader: "L-1".to_string(),
            cards: vec!["C-1".to_string(); 10],
            seed_key: None,
        };
        create_game_with_db(
            db,
            &CreateGameInput {
                game_id: "g-1",
                p1: &deck,
                p2: &deck,
                seed: "inv",
                seed_mode: SeedMode::Seat,
                starting_player: StartingPlayer::Fixed(PlayerId::P1),
                time_limit: None,
                recorded_shuffles: None,
            },
        )
    }

    #[test]
    fn valid_state_passes_invariants() {
        let db = test_db();
        let state = test_state(&db);
        assert_game_state_invariants(&state, true, true, &db).unwrap();
        assert_transition_invariants(&state, &state, &db).unwrap();
    }

    #[test]
    fn catches_board_overflow_duplicates_don_count_and_expired_modifiers() {
        let db = test_db();
        let base = test_state(&db);

        let mut dup = base.clone();
        dup.players.p1.hand.push(dup.players.p1.hand[0].clone());
        assert_eq!(
            assert_game_state_invariants(&dup, true, true, &db).unwrap_err().to_string(),
            "GAME_INVARIANT: p1 cards contains duplicates"
        );
        assert!(assert_transition_invariants(&base, &dup, &db).is_err());

        let mut bad_don = base.clone();
        bad_don.players.p1.don_deck.pop();
        assert_eq!(
            assert_game_state_invariants(&bad_don, true, true, &db).unwrap_err().to_string(),
            "GAME_INVARIANT: p1 must own exactly 10 DON!!"
        );

        let mut expired = base.clone();
        expired.turn = 3;
        expired.players.p1.leader_power_modifiers.push(PowerModifier {
            amount: 1000,
            expires_at_turn: 2,
            source_card_number: None,
            source_instance_id: None,
            battle_scoped: None,
        });
        assert_eq!(
            assert_game_state_invariants(&expired, true, true, &db).unwrap_err().to_string(),
            "GAME_INVARIANT: p1 has an expired power modifier"
        );

        let mut overflow = base.clone();
        for i in 0..6 {
            overflow.players.p1.board.push(crate::model::BoardCard {
                instance_id: format!("b-{i}"),
                card_number: "C-1".to_string(),
                face_up: None,
                rested: false,
                played_turn: Some(1),
                attached_don: None,
                power_modifiers: None,
                cost_modifiers: None,
                cannot_rest_until_turn: None,
                cannot_rest_source_card_number: None,
                cannot_refresh_until_turn: None,
                cannot_attack_until_turn: None,
                attack_tax_until_turn: None,
                attack_tax_hand_cards: None,
                attack_tax_source_card_number: None,
                cannot_attack_source_card_number: None,
                blocker_until_turn: None,
                unblockable_until_turn: None,
                rush_until_turn: None,
                banish_until_turn: None,
                attacks_active_until_turn: None,
                ko_immune_to_opponent_effects_until_turn: None,
                ko_immune_to_effects_until_turn: None,
                base_power_overrides: None,
                battle_ko_immune_until_turn: None,
                blocker_disabled_until_turn: None,
                double_attack_until_turn: None,
                rush_character_until_turn: None,
                granted_attributes: None,
                remembered_target: None,
            });
        }
        assert_eq!(
            assert_game_state_invariants(&overflow, true, true, &db).unwrap_err().to_string(),
            "GAME_INVARIANT: p1 board exceeds five cards"
        );

        let mut expired_cost = base.clone();
        expired_cost.turn = 3;
        expired_cost.players.p2.board.push(crate::model::BoardCard {
            instance_id: "b-0".to_string(),
            card_number: "C-1".to_string(),
            face_up: None,
            rested: false,
            played_turn: Some(1),
            attached_don: None,
            power_modifiers: None,
            cost_modifiers: Some(vec![CostModifier {
                amount: -1,
                expires_at_turn: 1,
            }]),
            cannot_rest_until_turn: None,
            cannot_rest_source_card_number: None,
            cannot_refresh_until_turn: None,
            cannot_attack_until_turn: None,
            attack_tax_until_turn: None,
            attack_tax_hand_cards: None,
            attack_tax_source_card_number: None,
            cannot_attack_source_card_number: None,
            blocker_until_turn: None,
            unblockable_until_turn: None,
            rush_until_turn: None,
            banish_until_turn: None,
            attacks_active_until_turn: None,
            ko_immune_to_opponent_effects_until_turn: None,
            ko_immune_to_effects_until_turn: None,
            base_power_overrides: None,
            battle_ko_immune_until_turn: None,
            blocker_disabled_until_turn: None,
            double_attack_until_turn: None,
            rush_character_until_turn: None,
            granted_attributes: None,
            remembered_target: None,
        });
        assert_eq!(
            assert_game_state_invariants(&expired_cost, true, true, &db).unwrap_err().to_string(),
            "GAME_INVARIANT: p2 has an expired cost modifier"
        );
    }
}
