use crate::mechanic_dsl::{MechanicEffect, MechanicInvocation, MechanicPendingChoice, PlayerId};
use crate::rng::RngState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Mulligan,
    Main,
    Block,
    Counter,
    Trigger,
    Finished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MulliganDecision {
    Pending,
    Keep,
    Mulligan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GameResultReason {
    DeckExhaustion,
    Life,
    Time,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TimeLimitProcedure {
    Life,
    Deck,
    Characters,
    LifeDrawn,
    FinalTurn,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CardInstance {
    pub instance_id: String,
    pub card_number: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_up: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BasePowerSetter {
    pub value: i64,
    pub expires_at_turn: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_scoped: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PowerModifier {
    pub amount: i64,
    pub expires_at_turn: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_card_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_instance_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_scoped: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CostModifier {
    pub amount: i64,
    pub expires_at_turn: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GrantedAttributes {
    pub attributes: Vec<String>,
    pub expires_at_turn: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RememberedTarget {
    pub instance_id: String,
    pub turn: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BoardCard {
    pub instance_id: String,
    pub card_number: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_up: Option<bool>,
    pub rested: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub played_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attached_don: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power_modifiers: Option<Vec<PowerModifier>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_modifiers: Option<Vec<CostModifier>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_rest_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_rest_source_card_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_refresh_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_attack_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack_tax_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack_tax_hand_cards: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack_tax_source_card_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_attack_source_card_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocker_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unblockable_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rush_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub banish_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attacks_active_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ko_immune_to_opponent_effects_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ko_immune_to_effects_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_power_overrides: Option<Vec<BasePowerSetter>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_ko_immune_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocker_disabled_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub double_attack_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rush_character_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub granted_attributes: Option<GrantedAttributes>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remembered_target: Option<RememberedTarget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StageCard {
    pub instance_id: String,
    pub card_number: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_up: Option<bool>,
    pub rested: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlayDiscount {
    pub name: String,
    pub min_cost: i64,
    pub amount: i64,
    pub turn: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EndOfTurnCardAction {
    pub kind: String,
    pub instance_id: String,
    pub turn: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EndOfTurnProgram {
    pub turn: u32,
    pub source: CardInstance,
    pub effect: MechanicEffect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bindings: Option<BTreeMap<String, Vec<String>>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EndOfTurnDonEqualize {
    pub turn: u32,
    pub source_card_number: String,
    pub source_instance_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EndOfTurnLifeFromDeck {
    pub turn: u32,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstalledReplacement {
    pub card_number: String,
    pub expires_at_turn: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protects: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlayerState {
    pub leader_card_number: String,
    pub deck: Vec<CardInstance>,
    pub hand: Vec<CardInstance>,
    pub life: Vec<CardInstance>,
    pub board: Vec<BoardCard>,
    pub stage: Option<StageCard>,
    pub trash: Vec<CardInstance>,
    pub don_deck: Vec<String>,
    pub active_don: Vec<String>,
    pub rested_don: Vec<String>,
    pub leader_attached_don: Vec<String>,
    pub leader_power_modifiers: Vec<PowerModifier>,
    pub leader_rested: bool,
    pub activate_don_at_end_of_turn: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub play_discount: Option<PlayDiscount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_base_powers: Option<Vec<BasePowerSetter>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_unblockable_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_double_attack_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_blocker_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_banish_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_attacks_active_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_of_turn_card_actions: Option<Vec<EndOfTurnCardAction>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_of_turn_programs: Option<Vec<EndOfTurnProgram>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_of_turn_don_equalize: Option<Vec<EndOfTurnDonEqualize>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_of_turn_life_from_deck: Option<Vec<EndOfTurnLifeFromDeck>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_activate_don_by_character_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub don_held_from_refresh: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub don_rested_at_next_main: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_cannot_refresh_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck_emptied_on_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_cannot_attack_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_attack_leaders_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_life_to_hand_until_turn: Option<u32>,
    pub mulligan_decision: MulliganDecision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub known_own_deck_top: Option<CardInstance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub known_opponent_deck_top: Option<CardInstance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_play_characters_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_replacements: Option<Vec<InstalledReplacement>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_play_characters_min_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_cannot_attack_characters_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_cannot_attack_characters_max_base_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_draw_by_effect_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_play_negated_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_play_from_hand_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub add_don_at_end_of_turn: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_turns: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingEffectResume {
    pub phase: Phase,
    pub player_id: PlayerId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimeLimitState {
    pub turns: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub life_drawn_last: Option<PlayerId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decided_by: Option<TimeLimitProcedure>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TurnPlayerCounter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p1: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p2: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventsActivatedOnTurn {
    pub turn: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p1: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p2: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NegatedEffectEntry {
    pub instance_id: String,
    pub expires_at_turn: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EndOfTurnDonActivation {
    pub player_id: PlayerId,
    pub turn: u32,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingBattleDamage {
    pub player_id: PlayerId,
    pub remaining: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub banish: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordedShufflesState {
    pub orders: PlayersPair<Vec<Vec<String>>>,
    pub dealt: PlayersPair<Vec<Vec<String>>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayersPair<T> {
    pub p1: T,
    pub p2: T,
}

impl<T> PlayersPair<T> {
    pub fn get(&self, id: PlayerId) -> &T {
        match id {
            PlayerId::P1 => &self.p1,
            PlayerId::P2 => &self.p2,
        }
    }

    pub fn get_mut(&mut self, id: PlayerId) -> &mut T {
        match id {
            PlayerId::P1 => &mut self.p1,
            PlayerId::P2 => &mut self.p2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttackPendingOpt {
    pub source_instance_id: String,
    pub once_per_turn_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActiveAttack {
    pub attacker_player_id: PlayerId,
    pub defender_player_id: PlayerId,
    pub attacker_instance_id: String,
    pub target_instance_id: String,
    pub battle_attack_bonus: i64,
    pub counter_power: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blockers_disabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defender_leader_don_at_declaration: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ko_replacement_offered: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage_replacement_offered: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_opponent_attack_offered: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_opponent_attack_pending: Option<AttackPendingOpt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_watcher_offered: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_watcher_pending: Option<AttackPendingOpt>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DonReturnRecord {
    pub player_id: PlayerId,
    pub source_card_number: String,
    pub source_instance_id: String,
    pub origins: Vec<String>,
    pub on_field_at_payment: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplacementOption {
    pub option_id: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mandatory: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum PendingEffect {
    ReturnDon {
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        #[serde(rename = "sourceCardNumber")]
        source_card_number: String,
        #[serde(rename = "sourceInstanceId")]
        source_instance_id: String,
        origins: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "onFieldAtPayment")]
        on_field_at_payment: Option<Vec<String>>,
        #[serde(rename = "resumePhase")]
        resume_phase: Phase,
        #[serde(rename = "resumePlayerId")]
        resume_player_id: PlayerId,
        displaced: Option<Box<PendingEffect>>,
    },
    MechanicChoice {
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        #[serde(rename = "sourceCardNumber")]
        source_card_number: String,
        #[serde(rename = "sourceInstanceId")]
        source_instance_id: String,
        choice: Box<MechanicPendingChoice>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        continuations: Option<Vec<MechanicInvocation>>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "endOfTurn")]
        end_of_turn: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "activatedBy")]
        activated_by: Option<PlayerId>,
    },
    CharacterAreaReplacement {
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        #[serde(rename = "sourceCardNumber")]
        source_card_number: String,
        #[serde(rename = "sourceInstanceId")]
        source_instance_id: String,
        #[serde(rename = "eligibleInstanceIds")]
        eligible_instance_ids: Vec<String>,
        card: CardInstance,
        rested: bool,
    },
    ReplacementChoice {
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        #[serde(rename = "sourcePlayerId")]
        source_player_id: PlayerId,
        #[serde(rename = "targetInstanceId")]
        target_instance_id: String,
        #[serde(rename = "sourceCardNumber")]
        source_card_number: String,
        #[serde(rename = "sourceInstanceId")]
        source_instance_id: String,
        options: Vec<ReplacementOption>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "resumePhase")]
        resume_phase: Option<Phase>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "resumePlayerId")]
        resume_player_id: Option<PlayerId>,
    },
    BattleKoReplacement {
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        #[serde(rename = "targetInstanceId")]
        target_instance_id: String,
        #[serde(rename = "sourceCardNumber")]
        source_card_number: String,
        #[serde(rename = "sourceInstanceId")]
        source_instance_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "mechanicOptions")]
        mechanic_options: Option<Vec<ReplacementOption>>,
    },
    DamageReplacement {
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        #[serde(rename = "protectorInstanceIds")]
        protector_instance_ids: Vec<String>,
        #[serde(rename = "sourceCardNumber")]
        source_card_number: String,
        #[serde(rename = "sourceInstanceId")]
        source_instance_id: String,
    },
}

impl PendingEffect {
    pub fn player_id(&self) -> PlayerId {
        match self {
            Self::ReturnDon { player_id, .. }
            | Self::MechanicChoice { player_id, .. }
            | Self::CharacterAreaReplacement { player_id, .. }
            | Self::ReplacementChoice { player_id, .. }
            | Self::BattleKoReplacement { player_id, .. }
            | Self::DamageReplacement { player_id, .. } => *player_id,
        }
    }

    pub fn source_card_number(&self) -> &str {
        match self {
            Self::ReturnDon { source_card_number, .. }
            | Self::MechanicChoice { source_card_number, .. }
            | Self::CharacterAreaReplacement { source_card_number, .. }
            | Self::ReplacementChoice { source_card_number, .. }
            | Self::BattleKoReplacement { source_card_number, .. }
            | Self::DamageReplacement { source_card_number, .. } => source_card_number,
        }
    }
}

pub fn forget_once_per_turn_uses(state: &mut GameState, instance_id: &str) {
    state
        .once_per_turn
        .retain(|key| !key.split(':').any(|part| part == instance_id));
}

pub fn retarget_attack(attack: &mut ActiveAttack, target_instance_id: String) {
    attack.target_instance_id = target_instance_id;
    attack.counter_power = 0;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingTrigger {
    pub player_id: PlayerId,
    pub card: CardInstance,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<PendingEffectResume>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_effect: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_battle_damage: Option<PendingBattleDamage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character_koed_on_turn: Option<TurnPlayerCounter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events_activated_on_turn: Option<EventsActivatedOnTurn>,
    pub protocol_version: String,
    pub rules_version: String,
    pub game_id: String,
    pub revision: u32,
    pub seed: String,
    pub rng_state: RngState,
    pub turn: u32,
    pub active_player: PlayerId,
    pub turn_player_id: PlayerId,
    pub phase: Phase,
    pub players: PlayersPair<PlayerState>,
    pub winner: Option<PlayerId>,
    pub result_reason: Option<GameResultReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_limit: Option<TimeLimitState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorded_shuffles: Option<RecordedShufflesState>,
    pub pending_effect: Option<PendingEffect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_continuations: Option<Vec<MechanicInvocation>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_damage_reactions: Option<Vec<MechanicInvocation>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_of_turn_suspended: Option<bool>,
    pub don_return: Option<DonReturnRecord>,
    pub pending_effect_resume: Option<PendingEffectResume>,
    pub active_attack: Option<ActiveAttack>,
    pub pending_trigger: Option<PendingTrigger>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negated_effects: Option<Vec<NegatedEffectEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_trashed_by_effect_on_turn: Option<TurnPlayerCounter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_of_turn_don_activation: Option<Vec<EndOfTurnDonActivation>>,
    pub once_per_turn: Vec<String>,
    pub event_sequence: u32,
    pub events: Vec<Value>,
    #[serde(skip)]
    pub fast_events: bool,
    #[serde(skip)]
    pub history: Vec<crate::history::HistoryEvent>,
}
