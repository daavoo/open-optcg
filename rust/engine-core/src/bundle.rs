use crate::mechanic_dsl::{
    BattleTargetFilter, CardSelector, CardZone, Keyword, MechanicCondition, MechanicProgram,
};
use crate::static_dsl::{
    CardCategory, StaticCondition, StaticDefFilter, StaticSetBaseExpr, StaticValueExpr,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RulesStamp {
    pub rules_version: String,
    pub card_data_hash: String,
    pub program_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClauseSummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<i64>,
    pub has_other_effect: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CardRules {
    pub keywords: Vec<Keyword>,
    pub don_requirement: i64,
    pub don_deck_size: i64,
    pub has_trigger: bool,
    pub has_counter_event: bool,
    pub has_printed_effect: bool,
    pub clauses: Vec<String>,
    pub tokens: Vec<String>,
    pub name_aliases: Vec<String>,
    pub identity_wildcard: bool,
    pub cannot_attack: bool,
    pub mentions_cannot_attack: bool,
    pub survives_empty_deck: bool,
    pub wins_on_empty_deck: bool,
    pub deck_type_restriction: String,
    pub deck_event_cost_limit: Option<i64>,
    pub deck_cost_limit: Option<i64>,
    pub opening_stage_type: String,
    pub search_reveal_public: bool,
    pub clause_summaries: BTreeMap<String, ClauseSummary>,
    pub copy_limit: i64,
    pub event_restricted: bool,
    pub trigger_is_dead_weight_debuff: bool,
    pub buffs_all_characters: bool,
    pub ko_clause_mentions_life: bool,
    pub cost_boosts: Vec<i64>,
    pub adds_don_from_don_deck: bool,
    pub event_condition_depends_on_pool: bool,
    pub removal_text: bool,
    pub advantage_text: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CardDefinition {
    pub card_number: String,
    pub name: String,
    pub category: CardCategory,
    pub colors: Vec<String>,
    pub types: Vec<String>,
    pub attribute: Option<String>,
    pub cost: Option<i64>,
    pub power: Option<i64>,
    pub counter: Option<i64>,
    pub rarity: Option<String>,
    pub rules: CardRules,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventMainProgram {
    pub cost: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub don_minus: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash_from_hand: Option<i64>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CounterEventProgram {
    pub cost: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub don_minus: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash_from_hand: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<MechanicCondition>,
    pub power: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<BattleTargetFilter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power_when: Option<MechanicCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<MechanicProgram>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HandCardsOfCategoryReq {
    pub categories: Vec<String>,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CardsMatchingReq {
    #[serde(rename = "match")]
    pub card_match: CardSelector,
    pub count: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_leader: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BattleAttackerReq {
    pub filter: BattleTargetFilter,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribute: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttackRequires {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_cards: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_active: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_cards_of_category: Option<HandCardsOfCategoryReq>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_cards_matching: Option<CardsMatchingReq>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_cards_matching: Option<CardsMatchingReq>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub life_cards_matching: Option<CardsMatchingReq>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub every_character_matches: Option<CardSelector>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_attacker: Option<BattleAttackerReq>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_type_including: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OnOpponentAttackProgram {
    pub once_per_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub once_per_turn_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offer_regardless_of_battle_target: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<AttackRequires>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LeaderWatcherRequires {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_cards: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_type_including: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LeaderWatcherProgram {
    pub once_per_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<LeaderWatcherRequires>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OnKoProgram {
    pub opponent_effect_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect_only: Option<bool>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum OnKoEntry {
    Wrapped(OnKoProgram),
    Bare(MechanicProgram),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OnBlockRequires {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_cards: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field_don: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OnBlockProgram {
    pub once_per_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<OnBlockRequires>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WhenAttackingProgram {
    pub once_per_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub once_per_turn_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<AttackRequires>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WhenAttackingEntry {
    Wrapped(Box<WhenAttackingProgram>),
    Bare(Box<MechanicProgram>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActivateMainRequires {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_turn: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_cards: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub life_cards: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub given_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rested_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rested_don_counts_source_given: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub don_activation_allowed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_active: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_rested: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_cards_matching: Option<CardsMatchingReq>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub life_cards_matching: Option<CardsMatchingReq>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActivateMainProgram {
    pub once_per_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<ActivateMainRequires>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WhenRestedSource {
    OpponentCharacterEffect,
    OpponentEffect,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WhenRestedProgram {
    pub your_turn_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<WhenRestedSource>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReplacementRemoval {
    Ko,
    OffField,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReplacementRedirect {
    OwnLifeFaceDown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum ReplacementCost {
    TrashFromHand {
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "match")]
        card_match: Option<CardSelector>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "restsSelf")]
        rests_self: Option<bool>,
    },
    KoSelf {},
    RestOwnCards {
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "match")]
        card_match: Option<CardSelector>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        zones: Option<Vec<CardZone>>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "includeLeader")]
        include_leader: Option<bool>,
    },
    LeaderPowerPenalty {
        amount: i64,
    },
    PowerPenalty {
        amount: i64,
    },
    SelfPowerPenalty {
        amount: i64,
    },
    TrashLife {
        count: i64,
    },
    BuryFromTrash {
        count: i64,
    },
    LifeToHand {
        count: i64,
    },
    RestDon {
        count: i64,
    },
    None {},
    TurnLifeFaceUp {},
    ReturnDon {
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "restsSelf")]
        rests_self: Option<bool>,
    },
    TrashSelf {},
    RestOpponentCharacters {
        count: i64,
    },
    BottomDeckOwnCharacter {
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "match")]
        card_match: Option<CardSelector>,
    },
    TrashSelfAndDraw {
        draw: i64,
    },
    RestSelf {},
    ReturnSelfToHand {},
    BottomDeckSelf {},
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplacementProgram {
    pub opponent_effect_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub also_any_ko: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opponent_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<MechanicCondition>,
    pub once_per_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mandatory: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_attached_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opponent_turn_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removal: Option<ReplacementRemoval>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect: Option<ReplacementRedirect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protects: Option<CardSelector>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excludes_self: Option<bool>,
    pub label: String,
    pub cost: ReplacementCost,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StaticScope {
    #[serde(rename = "self")]
    Self_,
    ControllerAura,
    BoardAura,
    OpponentAura,
    OpponentBoardAura,
    StageAura,
    OpponentStageAura,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DonCountRead {
    OwnCeiling,
    Opponent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum PowerLayer {
    SetBase { value: Box<StaticSetBaseExpr> },
    Add { value: Box<StaticValueExpr> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StaticHandCounter {
    pub filter: StaticDefFilter,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_to: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub add: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zero_counter_only: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StaticKeyword {
    pub keyword: Keyword,
    pub when: StaticCondition,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CostZone {
    Hand,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StaticAbility {
    pub card_number: String,
    pub scope: StaticScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub implements_clause: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<PowerLayer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<StaticValueExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_zone: Option<CostZone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_counter: Option<StaticHandCounter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyword: Option<StaticKeyword>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reads_don: Option<Vec<DonCountRead>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attacks_active: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub characters_play_rested: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash_play_rush: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_up_life_goes_to_deck_bottom: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub don_phase_don_to_leader: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_ko_immune: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wins_on_opponent_block: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_play_negated: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack_blocked: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks_refresh: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_play_discount: Option<StaticValueExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect_play_from_hand_barred: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest_immune: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negates_own_except_type_including: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub self_negated_when: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks_own_removal_of_opponent: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub taunt: Option<StaticCondition>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImmunityFrom {
    Opponent,
    Any,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemovalImmunity {
    pub card_number: String,
    pub from: ImmunityFrom,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ko_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protects: Option<StaticDefFilter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<StaticCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reads_don: Option<Vec<DonCountRead>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_source: Option<StaticDefFilter>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReactionController {
    Leader,
    Board,
    Stage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReactionBy {
    #[serde(rename = "self")]
    Self_,
    Opponent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReactionReturnedBy {
    #[serde(rename = "self")]
    Self_,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum ReactionSignal {
    CardMoved {
        from: CardZone,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<CardZone>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ko: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "sourceType")]
        source_type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "sourceLeaderName")]
        source_leader_name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "movedType")]
        moved_type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "movedTypeIncluding")]
        moved_type_including: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "movedAnyOfTypes")]
        moved_any_of_types: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "movedMinPower")]
        moved_min_power: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "movedAttribute")]
        moved_attribute: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "movedLacksKeyword")]
        moved_lacks_keyword: Option<Keyword>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "movedOwner")]
        moved_owner: Option<ReactionBy>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "bySource")]
        by_source: Option<ReactionBy>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "byLeaderAttack")]
        by_leader_attack: Option<bool>,
    },
    CardPlayed {
        category: String,
        #[serde(rename = "playedBy")]
        played_by: ReactionBy,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "minBaseCost")]
        min_base_cost: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "hasTrigger")]
        has_trigger: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "bySourceCategory")]
        by_source_category: Option<String>,
    },
    DonReturned {
        #[serde(rename = "returnedBy")]
        returned_by: ReactionReturnedBy,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "minCount")]
        min_count: Option<i64>,
    },
    CardRested {
        #[serde(rename = "restedBy")]
        rested_by: ReactionBy,
    },
    TriggerActivated {},
    EventActivated {
        #[serde(rename = "activatedBy")]
        activated_by: ReactionBy,
    },
    BlockerActivated {
        #[serde(rename = "activatedBy")]
        activated_by: ReactionBy,
    },
    CardDrawn {
        #[serde(rename = "drawnBy")]
        drawn_by: ReactionBy,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReactionRule {
    pub card_number: String,
    pub controller: ReactionController,
    pub signal: ReactionSignal,
    pub own_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<MechanicCondition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opponent_turn: Option<bool>,
    pub once_per_turn: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub optional_activation: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub once_per_copy: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_hand_size: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_attached_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_attached_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers_own_exit: Option<bool>,
    pub program: MechanicProgram,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DonTurn {
    Own,
    Opponent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DonPosture {
    Active,
    Rested,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DonAddSpec {
    pub count: i64,
    pub posture: DonPosture,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DonReturnedReaction {
    pub card_number: String,
    pub turn: DonTurn,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_has_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mandatory_once_per_turn: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub add_don: Option<DonAddSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activate_don: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DamageReplacementCost {
    TrashSelf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DamageReplacementProgram {
    pub cost: DamageReplacementCost,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MechanicsTables {
    pub event_main: Vec<(String, EventMainProgram)>,
    pub counter_event: Vec<(String, CounterEventProgram)>,
    pub on_opponent_attack: Vec<(String, OnOpponentAttackProgram)>,
    pub leader_watcher: Vec<(String, LeaderWatcherProgram)>,
    pub when_attacking: Vec<(String, WhenAttackingEntry)>,
    pub when_rested: Vec<(String, WhenRestedProgram)>,
    pub activate_main: Vec<(String, ActivateMainProgram)>,
    pub on_play: Vec<(String, MechanicProgram)>,
    pub on_block: Vec<(String, OnBlockProgram)>,
    pub on_ko: Vec<(String, OnKoEntry)>,
    pub on_end_of_your_turn: Vec<(String, MechanicProgram)>,
    pub on_start_of_your_turn: Vec<(String, MechanicProgram)>,
    pub trigger: Vec<(String, MechanicProgram)>,
    pub replacement: Vec<(String, ReplacementProgram)>,
    pub damage_replacement: Vec<(String, DamageReplacementProgram)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MechanicsBundle {
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_hash: Option<String>,
    pub rules: RulesStamp,
    pub cards: Vec<CardDefinition>,
    pub mechanics: MechanicsTables,
    pub static_abilities: Vec<StaticAbility>,
    pub removal_immunities: Vec<RemovalImmunity>,
    pub reaction_rules: Vec<ReactionRule>,
    pub don_returned_reactions: Vec<DonReturnedReaction>,
}

impl MechanicsBundle {
    pub fn from_json_str(raw: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(raw)
    }

    pub fn card_map(&self) -> BTreeMap<&str, &CardDefinition> {
        self.cards
            .iter()
            .map(|c| (c.card_number.as_str(), c))
            .collect()
    }
}
