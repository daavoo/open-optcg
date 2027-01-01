use crate::bundle::{CardDefinition, MechanicsBundle};
use crate::mechanic_dsl::PlayerId;
use crate::model::{
    CardInstance, GameState, MulliganDecision, Phase, PlayerState, PlayersPair,
    RecordedShufflesState, StageCard, TimeLimitState,
};
use crate::recorded_shuffle::in_recorded_order;
use crate::rng::{next_int, seed_rng, shuffle, RngState};
use crate::static_dsl::CardCategory;
use crate::time_limit::call_time_if_due;
use serde_json::{json, Value};

pub const PROTOCOL_VERSION: &str = "1";

#[derive(Debug, Clone)]
pub struct ResolvedDeck {
    pub leader: String,
    pub cards: Vec<String>,
    pub seed_key: Option<String>,
}

impl ResolvedDeck {
    fn effective_seed_key(&self) -> String {
        self.seed_key
            .clone()
            .unwrap_or_else(|| format!("{}:{}", self.leader, self.cards.join(",")))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeedMode {
    Seat,
    Matchup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartingPlayer {
    Fixed(PlayerId),
    Random,
}

pub struct CreateGameInput<'a> {
    pub game_id: &'a str,
    pub p1: &'a ResolvedDeck,
    pub p2: &'a ResolvedDeck,
    pub seed: &'a str,
    pub seed_mode: SeedMode,
    pub starting_player: StartingPlayer,
    pub time_limit: Option<u32>,
    pub recorded_shuffles: Option<PlayersPair<Vec<Vec<String>>>>,
}

fn opening_stage_of<'a, 'b, F>(
    leader: &str,
    instances: &'b [CardInstance],
    lookup: &F,
) -> Option<&'b CardInstance>
where
    F: Fn(&str) -> Option<&'a CardDefinition>,
{
    let leader_def = lookup(leader)?;
    let opening_type = leader_def.rules.opening_stage_type.as_str();
    if opening_type.is_empty() {
        return None;
    }
    let mut best: Option<(&CardInstance, i64)> = None;
    for card in instances {
        let Some(def) = lookup(card.card_number.as_str()) else {
            continue;
        };
        if def.category != CardCategory::Stage || !def.types.iter().any(|t| t == opening_type) {
            continue;
        }
        let cost = def.cost.unwrap_or(0);
        if best.map(|(_, best_cost)| cost > best_cost).unwrap_or(true) {
            best = Some((card, cost));
        }
    }
    best.map(|(card, _)| card)
}

// The cards the opening shuffle deals: the deck, less the Stage the Leader
// starts with in play.
pub fn opening_shuffle_cards(db: &crate::card_db::CardDb, deck: &ResolvedDeck) -> Vec<String> {
    let lookup = |cn: &str| db.get(cn);
    let instances: Vec<CardInstance> = deck
        .cards
        .iter()
        .enumerate()
        .map(|(index, card_number)| CardInstance {
            instance_id: index.to_string(),
            card_number: card_number.clone(),
            face_up: None,
        })
        .collect();
    let stage = opening_stage_of(&deck.leader, &instances, &lookup).map(|c| c.instance_id.clone());
    instances
        .into_iter()
        .filter(|card| Some(&card.instance_id) != stage.as_ref())
        .map(|card| card.card_number)
        .collect()
}

fn make_player<'a, F>(
    deck: &ResolvedDeck,
    player_id: PlayerId,
    seed: &str,
    seed_slot: PlayerId,
    lookup: &F,
    recorded: Option<&[String]>,
) -> (PlayerState, u32, Vec<String>)
where
    F: Fn(&str) -> Option<&'a CardDefinition>,
{
    let instances: Vec<CardInstance> = deck
        .cards
        .iter()
        .enumerate()
        .map(|(index, card_number)| CardInstance {
            instance_id: format!("{}-card-{}", player_id.as_str(), index + 1),
            card_number: card_number.clone(),
            face_up: None,
        })
        .collect();
    let opening_stage = opening_stage_of(&deck.leader, &instances, lookup).cloned();
    let deck_candidates: Vec<CardInstance> = instances
        .into_iter()
        .filter(|card| opening_stage.as_ref().map(|s| s.instance_id != card.instance_id).unwrap_or(true))
        .collect();
    let (drawn, rng_state) = shuffle(
        &deck_candidates,
        seed_rng(&format!("{seed}:{}", seed_slot.as_str())),
    );
    let shuffled = match recorded {
        Some(order) => in_recorded_order(&deck_candidates, order, |c| &c.card_number),
        None => drawn,
    };
    let opening_ids: Vec<String> = shuffled.iter().map(|c| c.instance_id.clone()).collect();
    let hand = shuffled[..shuffled.len().min(5)].to_vec();
    let remaining_deck = if shuffled.len() > 5 {
        shuffled[5..].to_vec()
    } else {
        Vec::new()
    };
    let don_deck_size = lookup(deck.leader.as_str())
        .map(|def| def.rules.don_deck_size)
        .unwrap_or(10);
    let extra_don = (don_deck_size - 1).max(0) as usize;
    let don_deck: Vec<String> = (0..extra_don)
        .map(|index| format!("{}-don-{}", player_id.as_str(), index + 2))
        .collect();
    let stage = opening_stage.map(|card| StageCard {
        instance_id: card.instance_id,
        card_number: card.card_number,
        face_up: card.face_up,
        rested: false,
    });

    (
        PlayerState {
            leader_card_number: deck.leader.clone(),
            deck: remaining_deck,
            hand,
            life: Vec::new(),
            board: Vec::new(),
            stage,
            trash: Vec::new(),
            don_deck,
            active_don: vec![format!("{}-don-1", player_id.as_str())],
            rested_don: Vec::new(),
            leader_attached_don: Vec::new(),
            leader_power_modifiers: Vec::new(),
            leader_rested: false,
            activate_don_at_end_of_turn: 0,
            play_discount: None,
            leader_base_powers: None,
            leader_unblockable_until_turn: None,
            leader_double_attack_until_turn: None,
            leader_blocker_until_turn: None,
            leader_banish_until_turn: None,
            leader_attacks_active_until_turn: None,
            end_of_turn_card_actions: None,
            end_of_turn_programs: None,
            end_of_turn_don_equalize: None,
            end_of_turn_life_from_deck: None,
            cannot_activate_don_by_character_until_turn: None,
            don_held_from_refresh: None,
            don_rested_at_next_main: None,
            leader_cannot_refresh_until_turn: None,
            deck_emptied_on_turn: None,
            leader_cannot_attack_until_turn: None,
            cannot_attack_leaders_until_turn: None,
            cannot_life_to_hand_until_turn: None,
            mulligan_decision: MulliganDecision::Pending,
            known_own_deck_top: None,
            known_opponent_deck_top: None,
            cannot_play_characters_until_turn: None,
            installed_replacements: None,
            cannot_play_characters_min_cost: None,
            leader_cannot_attack_characters_until_turn: None,
            leader_cannot_attack_characters_max_base_cost: None,
            cannot_draw_by_effect_until_turn: None,
            on_play_negated_until_turn: None,
            cannot_play_from_hand_until_turn: None,
            add_don_at_end_of_turn: None,
            extra_turns: None,
        },
        rng_state.value as u32,
        opening_ids,
    )
}

fn push_opening_stage_event(events: &mut Vec<Value>, player: &PlayerState, player_id: PlayerId) {
    if let Some(stage) = &player.stage {
        events.push(json!({
            "type": "card-played",
            "playerId": player_id.as_str(),
            "cardInstanceId": stage.instance_id,
            "cardNumber": stage.card_number,
        }));
    }
}

pub fn create_game_with_db(
    db: &crate::card_db::CardDb,
    input: &CreateGameInput<'_>,
) -> GameState {
    let lookup = |cn: &str| db.get(cn);
    let swap_seed_slots = input.seed_mode == SeedMode::Matchup
        && input.p1.effective_seed_key() > input.p2.effective_seed_key();
    let p1_seed_slot = if swap_seed_slots {
        PlayerId::P2
    } else {
        PlayerId::P1
    };
    let p2_seed_slot = if swap_seed_slots {
        PlayerId::P1
    } else {
        PlayerId::P2
    };

    let (p1_state, p1_rng, p1_opening) = make_player(
        input.p1,
        PlayerId::P1,
        input.seed,
        p1_seed_slot,
        &lookup,
        input
            .recorded_shuffles
            .as_ref()
            .and_then(|rs| rs.p1.first().map(Vec::as_slice)),
    );
    let (p2_state, p2_rng, p2_opening) = make_player(
        input.p2,
        PlayerId::P2,
        input.seed,
        p2_seed_slot,
        &lookup,
        input
            .recorded_shuffles
            .as_ref()
            .and_then(|rs| rs.p2.first().map(Vec::as_slice)),
    );
    let time_limit = input.time_limit.map(|turns| {
        if turns < 1 {
            panic!("INVALID_TIME_LIMIT: turns must be >= 1");
        }
        TimeLimitState {
            turns,
            life_drawn_last: None,
            decided_by: None,
        }
    });
    let recorded_shuffles = input.recorded_shuffles.as_ref().map(|rs| RecordedShufflesState {
        orders: rs.clone(),
        dealt: PlayersPair {
            p1: vec![p1_opening],
            p2: vec![p2_opening],
        },
    });

    let (_, pick) = next_int(seed_rng(&format!("{}:starting-player", input.seed)), 2);
    let random_starting_slot = if pick == 0 { PlayerId::P1 } else { PlayerId::P2 };
    let starting_player = match input.starting_player {
        StartingPlayer::Random => {
            if input.seed_mode == SeedMode::Matchup {
                if p1_seed_slot == random_starting_slot {
                    PlayerId::P1
                } else {
                    PlayerId::P2
                }
            } else {
                random_starting_slot
            }
        }
        StartingPlayer::Fixed(id) => id,
    };

    let mut events = vec![json!({
        "type": "game-created",
        "activePlayer": starting_player.as_str(),
    })];
    let second_player = starting_player.opponent();
    let players = PlayersPair {
        p1: p1_state,
        p2: p2_state,
    };
    push_opening_stage_event(&mut events, players.get(starting_player), starting_player);
    push_opening_stage_event(&mut events, players.get(second_player), second_player);
    let event_sequence = events.len() as u32;
    let history = Vec::new();

    let mut state = GameState {
        pending_battle_damage: None,
        character_koed_on_turn: None,
        events_activated_on_turn: None,
        protocol_version: PROTOCOL_VERSION.to_string(),
        rules_version: db.rules_version.clone(),
        game_id: input.game_id.to_string(),
        revision: 0,
        seed: input.seed.to_string(),
        rng_state: RngState {
            // Match JS `p1.rngValue ^ p2.rngValue` signed 32-bit bitwise XOR result.
            value: ((p1_rng ^ p2_rng) as i32) as i64,
        },
        turn: 1,
        active_player: starting_player,
        turn_player_id: starting_player,
        phase: Phase::Mulligan,
        players,
        winner: None,
        result_reason: None,
        time_limit,
        recorded_shuffles,
        pending_effect: None,
        pending_continuations: None,
        pending_damage_reactions: None,
        start_of_turn_suspended: None,
        don_return: None,
        pending_effect_resume: None,
        active_attack: None,
        pending_trigger: None,
        negated_effects: None,
        hand_trashed_by_effect_on_turn: None,
        end_of_turn_don_activation: None,
        once_per_turn: Vec::new(),
        event_sequence,
        events: Vec::new(),
        fast_events: false,
        history,
    };
    call_time_if_due(&state, &mut events);
    state.event_sequence = events.len() as u32;
    crate::history::record_history_from_events(&mut state.history, &events);
    state.events = events;
    state
}

pub fn create_game(bundle: &MechanicsBundle, input: &CreateGameInput<'_>) -> GameState {
    let cards = bundle.card_map();
    let lookup = |cn: &str| cards.get(cn).copied();
    let swap_seed_slots = input.seed_mode == SeedMode::Matchup
        && input.p1.effective_seed_key() > input.p2.effective_seed_key();
    let p1_seed_slot = if swap_seed_slots {
        PlayerId::P2
    } else {
        PlayerId::P1
    };
    let p2_seed_slot = if swap_seed_slots {
        PlayerId::P1
    } else {
        PlayerId::P2
    };

    let (p1_state, p1_rng, p1_opening) = make_player(
        input.p1,
        PlayerId::P1,
        input.seed,
        p1_seed_slot,
        &lookup,
        input
            .recorded_shuffles
            .as_ref()
            .and_then(|rs| rs.p1.first().map(Vec::as_slice)),
    );
    let (p2_state, p2_rng, p2_opening) = make_player(
        input.p2,
        PlayerId::P2,
        input.seed,
        p2_seed_slot,
        &lookup,
        input
            .recorded_shuffles
            .as_ref()
            .and_then(|rs| rs.p2.first().map(Vec::as_slice)),
    );
    let time_limit = input.time_limit.map(|turns| TimeLimitState {
        turns,
        life_drawn_last: None,
        decided_by: None,
    });
    let recorded_shuffles = input.recorded_shuffles.as_ref().map(|rs| RecordedShufflesState {
        orders: rs.clone(),
        dealt: PlayersPair {
            p1: vec![p1_opening],
            p2: vec![p2_opening],
        },
    });

    let (_, pick) = next_int(seed_rng(&format!("{}:starting-player", input.seed)), 2);
    let random_starting_slot = if pick == 0 { PlayerId::P1 } else { PlayerId::P2 };
    let starting_player = match input.starting_player {
        StartingPlayer::Random => {
            if input.seed_mode == SeedMode::Matchup {
                if p1_seed_slot == random_starting_slot {
                    PlayerId::P1
                } else {
                    PlayerId::P2
                }
            } else {
                random_starting_slot
            }
        }
        StartingPlayer::Fixed(id) => id,
    };

    let mut events = vec![json!({
        "type": "game-created",
        "activePlayer": starting_player.as_str(),
    })];
    let second_player = starting_player.opponent();
    let players = PlayersPair {
        p1: p1_state,
        p2: p2_state,
    };
    push_opening_stage_event(&mut events, players.get(starting_player), starting_player);
    push_opening_stage_event(&mut events, players.get(second_player), second_player);
    let event_sequence = events.len() as u32;
    let history = Vec::new();

    let mut state = GameState {
        pending_battle_damage: None,
        character_koed_on_turn: None,
        events_activated_on_turn: None,
        protocol_version: PROTOCOL_VERSION.to_string(),
        rules_version: bundle.rules.rules_version.clone(),
        game_id: input.game_id.to_string(),
        revision: 0,
        seed: input.seed.to_string(),
        rng_state: RngState {
            // Match JS `p1.rngValue ^ p2.rngValue` signed 32-bit bitwise XOR result.
            value: ((p1_rng ^ p2_rng) as i32) as i64,
        },
        turn: 1,
        active_player: starting_player,
        turn_player_id: starting_player,
        phase: Phase::Mulligan,
        players,
        winner: None,
        result_reason: None,
        time_limit,
        recorded_shuffles,
        pending_effect: None,
        pending_continuations: None,
        pending_damage_reactions: None,
        start_of_turn_suspended: None,
        don_return: None,
        pending_effect_resume: None,
        active_attack: None,
        pending_trigger: None,
        negated_effects: None,
        hand_trashed_by_effect_on_turn: None,
        end_of_turn_don_activation: None,
        once_per_turn: Vec::new(),
        event_sequence,
        events: Vec::new(),
        fast_events: false,
        history,
    };
    call_time_if_due(&state, &mut events);
    state.event_sequence = events.len() as u32;
    crate::history::record_history_from_events(&mut state.history, &events);
    state.events = events;
    state
}
