use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayerId {
    P1,
    P2,
}

impl PlayerId {
    pub fn opponent(self) -> Self {
        match self {
            PlayerId::P1 => PlayerId::P2,
            PlayerId::P2 => PlayerId::P1,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            PlayerId::P1 => "p1",
            PlayerId::P2 => "p2",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayerRef {
    #[serde(rename = "self")]
    Self_,
    Opponent,
}

// Custom rename helper: `Self_` must serialize/deserialize as "self".
pub mod player_ref_serde {
    use super::PlayerRef;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(val: &PlayerRef, s: S) -> Result<S::Ok, S::Error> {
        match val {
            PlayerRef::Self_ => s.serialize_str("self"),
            PlayerRef::Opponent => s.serialize_str("opponent"),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<PlayerRef, D::Error> {
        let raw = String::deserialize(d)?;
        match raw.as_str() {
            "self" => Ok(PlayerRef::Self_),
            "opponent" => Ok(PlayerRef::Opponent),
            other => Err(serde::de::Error::unknown_variant(other, &["self", "opponent"])),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayerRefOrEither {
    #[serde(rename = "self")]
    Self_,
    Opponent,
    Either,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayerRefOrOwner {
    #[serde(rename = "self")]
    Self_,
    Opponent,
    Owner,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CardZone {
    Deck,
    Hand,
    Life,
    Board,
    Trash,
    Stage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ZonePosition {
    Top,
    Bottom,
    Edge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Keyword {
    Blocker,
    Rush,
    #[serde(rename = "Rush: Character")]
    RushCharacter,
    Unblockable,
    #[serde(rename = "Double Attack")]
    DoubleAttack,
    Banish,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PlayerRestriction {
    CannotPlayCharacters,
    CannotDrawByEffect,
    CannotPlayFromHand,
    CannotActivateDonByCharacter,
    OnPlayNegated,
    LeaderCannotAttackCharacters,
    CannotAttackLeaders,
    CannotLifeToHand,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CmpOp {
    Eq,
    Lte,
    Gte,
    Lt,
    Gt,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum OneOrManyZones {
    One(CardZone),
    Many(Vec<CardZone>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CountOrAll {
    Count(i64),
    All(AllLiteral),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AllLiteral {
    All,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveDestination {
    pub player: PlayerRefOrOwner,
    pub zone: CardZone,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<ZonePosition>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MaxCostFromZoneCount {
    pub player: PlayerRefOrEither,
    pub zone: CardZone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SelectorAnyOfBranch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<CardZone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "type")]
    pub card_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_including: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribute: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_trigger: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_cost: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CardSelector {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub player: Option<PlayerRefOrEither>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<OneOrManyZones>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_leader: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_active_don: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<ZonePosition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "type")]
    pub card_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_including: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub any_of: Option<Vec<SelectorAnyOfBranch>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyword: Option<Keyword>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_rest: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_attack_target: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribute: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_given_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_cost_from_zone_count: Option<MaxCostFromZoneCount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_cost_from_field_don: Option<PlayerRefOrEither>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_equals_given_don: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remembered: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_base_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_base_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_current_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_current_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_trigger: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_base_effect: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lacks_clause: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_clause: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub same_name_as_binding: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub different_color_from_binding: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rested: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_up: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_source: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binding: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_binding: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position_count: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BattleTargetFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_leader: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "type")]
    pub card_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_including: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub any_of_types: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub any_of: Option<Vec<BattleTargetFilter>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum MechanicCondition {
    AnyOf {
        conditions: Vec<MechanicCondition>,
    },
    AllOf {
        conditions: Vec<MechanicCondition>,
    },
    ZoneCount {
        player: PlayerRefOrEither,
        zone: CardZone,
        operator: CmpOp,
        value: i64,
    },
    LeaderHasType {
        player: PlayerRefOrEither,
        #[serde(rename = "type")]
        card_type: String,
    },
    LeaderTypeIncluding {
        player: PlayerRefOrEither,
        text: String,
    },
    SourceCurrentPower {
        operator: CmpOp,
        value: i64,
    },
    LeaderHasName {
        player: PlayerRefOrEither,
        name: String,
    },
    LeaderHasAttribute {
        player: PlayerRefOrEither,
        attribute: String,
    },
    LeaderHasColor {
        player: PlayerRefOrEither,
        color: String,
    },
    RestedCards {
        player: PlayerRefOrEither,
        operator: CmpOp,
        value: i64,
    },
    LeaderMulticolored {
        player: PlayerRefOrEither,
    },
    CombinedLife {
        operator: CmpOp,
        value: i64,
    },
    LifeVersus {
        player: PlayerRefOrEither,
        operator: CmpOp,
    },
    HandCountVersus {
        player: PlayerRefOrEither,
        operator: CmpOp,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        by: Option<i64>,
    },
    CharacterCountVersus {
        player: PlayerRefOrEither,
        operator: CmpOp,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        by: Option<i64>,
    },
    GivenDon {
        player: PlayerRefOrEither,
        operator: CmpOp,
        value: i64,
    },
    FieldDon {
        player: PlayerRefOrEither,
        operator: CmpOp,
        value: i64,
    },
    FieldDonVersus {
        player: PlayerRefOrEither,
        operator: CmpOp,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        by: Option<i64>,
    },
    TurnPlayer {
        player: PlayerRefOrEither,
    },
    SelectorCount {
        player: PlayerRefOrEither,
        selector: CardSelector,
        operator: CmpOp,
        value: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "distinctNames")]
        distinct_names: Option<bool>,
    },
    ActiveDon {
        player: PlayerRefOrEither,
        operator: CmpOp,
        value: i64,
    },
    RestedDon {
        player: PlayerRefOrEither,
        operator: CmpOp,
        value: i64,
    },
    DonDeck {
        player: PlayerRefOrEither,
        operator: CmpOp,
        value: i64,
    },
    LeaderPower {
        player: PlayerRefOrEither,
        operator: CmpOp,
        value: i64,
    },
    SourcePlayedThisTurn {},
    LeaderBattledCharacter {
        player: PlayerRefOrEither,
    },
    SourceAttachedDon {
        operator: CmpOp,
        value: i64,
    },
    SourceCost {
        operator: CmpOp,
        value: i64,
    },
    CharacterKoedThisTurn {
        player: PlayerRefOrEither,
    },
    DeckTopCost {
        player: PlayerRefOrEither,
        value: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        operator: Option<CmpOp>,
    },
    EveryCharacterMatches {
        player: PlayerRefOrEither,
        selector: CardSelector,
    },
    BattleAttacker {
        filter: BattleTargetFilter,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attribute: Option<String>,
    },
    BattleTarget {
        filter: BattleTargetFilter,
    },
    SelectorCostTotal {
        player: PlayerRefOrEither,
        selector: CardSelector,
        operator: CmpOp,
        value: i64,
    },
    EventActivatedThisTurn {
        player: PlayerRefOrEither,
        #[serde(rename = "minBaseCost")]
        min_base_cost: i64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChoiceBranch {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<MechanicEffect>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PerCards {
    pub binding: String,
    pub each: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AttachDonTarget {
    Leader(LeaderLiteral),
    Bound {
        binding: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        each: Option<bool>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeaderLiteral {
    Leader,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AttachDonFrom {
    Active,
    Rested,
    Given,
    CostArea,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GiveDonFrom {
    Active,
    Rested,
    CostArea,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DonRecipient {
    Leader,
    Character,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CardRestrictionKind {
    CannotAttack,
    CannotRest,
    CannotRefresh,
    CannotBlock,
    KoImmune,
    EffectKoImmune,
    BattleKoImmune,
    AttackTaxed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PickMode {
    Blind,
    Random,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SwapScope {
    Turn,
    Battle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EndOfTurnAction {
    Bury,
    SetActive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReturnDonFrom {
    Active,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlreadyLiteral {
    Negated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum MechanicEffect {
    Sequence {
        effects: Vec<MechanicEffect>,
    },
    If {
        condition: MechanicCondition,
        then: Box<MechanicEffect>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "else")]
        else_branch: Option<Box<MechanicEffect>>,
    },
    Optional {
        effect: Box<MechanicEffect>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chooser: Option<PlayerRefOrEither>,
    },
    Choice {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chooser: Option<PlayerRefOrEither>,
        branches: Vec<ChoiceBranch>,
    },
    Select {
        selector: CardSelector,
        bind: String,
        count: CountOrAll,
        effect: Box<MechanicEffect>,
    },
    LookAt {
        player: PlayerRefOrEither,
        count: CountOrAll,
        bind: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        zone: Option<CardZone>,
    },
    Choose {
        selector: CardSelector,
        bind: String,
        min: i64,
        max: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chooser: Option<PlayerRefOrEither>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "maxTotalCost")]
        max_total_cost: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "maxTotalPower")]
        max_total_power: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "distinctNames")]
        distinct_names: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exhaustive: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        already: Option<AlreadyLiteral>,
        effect: Box<MechanicEffect>,
    },
    Move {
        binding: String,
        to: MoveDestination,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "faceUp")]
        face_up: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rested: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "skipReplacements")]
        skip_replacements: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "excludeProtectors")]
        exclude_protectors: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "sourceBinding")]
        source_binding: Option<String>,
    },
    Play {
        binding: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rested: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        player: Option<PlayerRefOrEither>,
    },
    Draw {
        player: PlayerRefOrEither,
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "perCards")]
        per_cards: Option<PerCards>,
    },
    TrashTop {
        player: PlayerRefOrEither,
        count: i64,
    },
    TrashHandDownTo {
        player: PlayerRefOrEither,
        size: i64,
    },
    TrashLifeDownTo {
        player: PlayerRefOrEither,
        size: i64,
    },
    BindBattleTarget {
        player: PlayerRefOrEither,
        bind: String,
        effect: Box<MechanicEffect>,
    },
    Reveal {
        binding: String,
    },
    RevealDeckTop {
        player: PlayerRefOrEither,
    },
    ShuffleDeck {
        player: PlayerRefOrEither,
    },
    PickFromHand {
        player: PlayerRefOrEither,
        pick: PickMode,
        bind: String,
        effect: Box<MechanicEffect>,
    },
    ModifyPower {
        binding: String,
        amount: i64,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "perGivenDonOf")]
        per_given_don_of: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "perCards")]
        per_cards: Option<PerCards>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "perCostOf")]
        per_cost_of: Option<String>,
    },
    BattlePower {
        player: PlayerRefOrEither,
        amount: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<BattleTargetFilter>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "perCard")]
        per_card: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        binding: Option<String>,
    },
    ModifyCost {
        binding: String,
        amount: i64,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    AttachDon {
        player: PlayerRefOrEither,
        from: AttachDonFrom,
        count: i64,
        target: AttachDonTarget,
    },
    OrderToBottom {
        binding: String,
        to: MoveDestination,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        alternate: Option<MoveDestination>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "byOwner")]
        by_owner: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        also: Option<Vec<String>>,
    },
    RestOpponentCards {
        player: PlayerRefOrEither,
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "maxCost")]
        max_cost: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "donOnly")]
        don_only: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "match")]
        card_match: Option<CardSelector>,
    },
    GiveRestedDon {
        player: PlayerRefOrEither,
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "type")]
        card_type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recipient: Option<DonRecipient>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "anyOfTypes")]
        any_of_types: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "anyOfAttributes")]
        any_of_attributes: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "typeIncluding")]
        type_including: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<GiveDonFrom>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "eitherOwner")]
        either_owner: Option<bool>,
    },
    Restrict {
        binding: String,
        restriction: CardRestrictionKind,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "handTrashCost")]
        hand_trash_cost: Option<i64>,
    },
    RestrictPlayer {
        player: PlayerRefOrEither,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "minBaseCost")]
        min_base_cost: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "maxBaseCost")]
        max_base_cost: Option<i64>,
        restriction: PlayerRestriction,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    Update {
        binding: String,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "faceUp")]
        face_up: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rested: Option<bool>,
    },
    KnockOut {
        binding: String,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "skipReplacements")]
        skip_replacements: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "excludeProtectors")]
        exclude_protectors: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remainder: Option<bool>,
    },
    Rest {
        binding: String,
    },
    DiscountNextPlay {
        player: PlayerRefOrEither,
        name: String,
        #[serde(rename = "minCost")]
        min_cost: i64,
        amount: i64,
    },
    Negate {
        binding: String,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    DealDamage {
        player: PlayerRefOrEither,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "skipReplacements")]
        skip_replacements: Option<bool>,
    },
    ReturnDon {
        player: PlayerRefOrEither,
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<ReturnDonFrom>,
    },
    ReturnDonChoice {
        player: PlayerRefOrEither,
        min: i64,
        effect: Box<MechanicEffect>,
    },
    ReturnGivenDon {
        player: PlayerRefOrEither,
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        binding: Option<String>,
    },
    RestDon {
        player: PlayerRefOrEither,
        count: i64,
    },
    ActivateDon {
        player: PlayerRefOrEither,
        count: i64,
    },
    HoldDonFromRefresh {
        player: PlayerRefOrEither,
        count: i64,
    },
    RestDonAtNextMain {
        player: PlayerRefOrEither,
        count: i64,
    },
    ActivateDonAtEndOfTurn {
        player: PlayerRefOrEither,
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "afterEndOfTurnEffects")]
        after_end_of_turn_effects: Option<bool>,
    },
    AddDonAtEndOfTurn {
        player: PlayerRefOrEither,
        count: i64,
    },
    EqualizeDonAtEndOfTurn {
        player: PlayerRefOrEither,
    },
    DeckTopToLifeAtEndOfTurn {
        player: PlayerRefOrEither,
        count: i64,
    },
    AddDon {
        player: PlayerRefOrEither,
        count: i64,
        rested: bool,
    },
    GrantKeyword {
        binding: String,
        keyword: Keyword,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    SetLeaderBasePower {
        player: PlayerRefOrEither,
        value: i64,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    SetBasePower {
        binding: String,
        value: i64,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    CopyPower {
        from: String,
        to: String,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base: Option<bool>,
    },
    SwapBasePower {
        first: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        second: Option<String>,
        scope: SwapScope,
    },
    GrantAttribute {
        binding: String,
        attribute: String,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    RedirectAttack {
        binding: String,
    },
    AtEndOfTurn {
        binding: String,
        action: EndOfTurnAction,
    },
    AtEndOfTurnEffect {
        effect: Box<MechanicEffect>,
    },
    SpendOncePerTurn {
        key: String,
    },
    GrantAttackActive {
        binding: String,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    RememberTarget {
        binding: String,
    },
    DisableBlockers {},
    InstallReplacement {
        player: PlayerRefOrEither,
        #[serde(rename = "cardNumber")]
        card_number: String,
        #[serde(rename = "expiresAfterTurns")]
        expires_after_turns: i64,
    },
    ExtraTurn {
        player: PlayerRefOrEither,
    },
    ActivateEvent {
        binding: String,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "mainOnly")]
        main_only: Option<bool>,
    },
    ActivateTrigger {
        binding: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MechanicProgram {
    pub effect: MechanicEffect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs_on_play: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SourceSnapshot {
    Board(Box<super::model::BoardCard>),
    Stage(Box<super::model::StageCard>),
}

impl SourceSnapshot {
    pub fn attached_don_len(&self) -> usize {
        match self {
            SourceSnapshot::Board(bc) => bc.attached_don.as_ref().map_or(0, Vec::len),
            SourceSnapshot::Stage(_) => 0,
        }
    }

    pub fn card_instance(&self) -> super::model::CardInstance {
        match self {
            SourceSnapshot::Board(bc) => super::model::CardInstance {
                instance_id: bc.instance_id.clone(),
                card_number: bc.card_number.clone(),
                face_up: bc.face_up,
            },
            SourceSnapshot::Stage(st) => super::model::CardInstance {
                instance_id: st.instance_id.clone(),
                card_number: st.card_number.clone(),
                face_up: st.face_up,
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MechanicContext {
    pub source_player_id: PlayerId,
    pub source: super::model::CardInstance,
    pub source_snapshot: Option<SourceSnapshot>,
    pub via_trigger: Option<bool>,
}

impl MechanicContext {
    pub fn with_snapshot(mut self, snap: Option<SourceSnapshot>) -> Self {
        self.source_snapshot = snap;
        self
    }

    pub fn from_card(source_player_id: PlayerId, source: super::model::CardInstance) -> Self {
        Self {
            source_player_id,
            source,
            source_snapshot: None,
            via_trigger: None,
        }
    }
}

impl Serialize for MechanicContext {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let count = 2 + usize::from(self.via_trigger.is_some());
        let mut map = serializer.serialize_map(Some(count))?;
        map.serialize_entry("sourcePlayerId", &self.source_player_id)?;
        match self.source_snapshot {
            Some(SourceSnapshot::Board(ref bc)) => map.serialize_entry("source", bc.as_ref())?,
            Some(SourceSnapshot::Stage(ref st)) => map.serialize_entry("source", st.as_ref())?,
            None => map.serialize_entry("source", &self.source)?,
        }
        if let Some(vt) = self.via_trigger {
            map.serialize_entry("viaTrigger", &vt)?;
        }
        map.end()
    }
}

impl<'de> Deserialize<'de> for MechanicContext {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Raw {
            source_player_id: PlayerId,
            source: serde_json::Value,
            via_trigger: Option<bool>,
        }
        let raw = Raw::deserialize(deserializer)?;
        let inst = super::model::CardInstance {
            instance_id: raw
                .source
                .get("instanceId")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| serde::de::Error::missing_field("instanceId"))?
                .to_string(),
            card_number: raw
                .source
                .get("cardNumber")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| serde::de::Error::missing_field("cardNumber"))?
                .to_string(),
            face_up: raw.source.get("faceUp").and_then(serde_json::Value::as_bool),
        };
        let is_plain = raw
            .source
            .as_object()
            .is_some_and(|o| o.keys().all(|k| matches!(k.as_str(), "instanceId" | "cardNumber" | "faceUp")));
        let snap = if is_plain {
            None
        } else if let Ok(bc) = serde_json::from_value::<super::model::BoardCard>(raw.source.clone()) {
            Some(SourceSnapshot::Board(Box::new(bc)))
        } else if let Ok(st) = serde_json::from_value::<super::model::StageCard>(raw.source) {
            Some(SourceSnapshot::Stage(Box::new(st)))
        } else {
            return Err(serde::de::Error::custom("unrecognized source snapshot shape"));
        };
        Ok(MechanicContext {
            source_player_id: raw.source_player_id,
            source: inst,
            source_snapshot: snap,
            via_trigger: raw.via_trigger,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MechanicInvocation {
    pub context: MechanicContext,
    pub program: MechanicProgram,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bindings: Option<BTreeMap<String, Vec<String>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automatic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub declinable: Option<MechanicProgram>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_field: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub during_effect: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers_own_exit: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MechanicExecution {
    pub context: MechanicContext,
    pub bindings: BTreeMap<String, Vec<String>>,
    pub queue: Vec<MechanicEffect>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MechanicChoiceBranch {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<MechanicEffect>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum MechanicPendingChoice {
    Optional {
        execution: Box<MechanicExecution>,
        effect: Box<MechanicEffect>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "chooserPlayerId")]
        chooser_player_id: Option<PlayerId>,
    },
    Choice {
        execution: Box<MechanicExecution>,
        branches: Vec<MechanicChoiceBranch>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "chooserPlayerId")]
        chooser_player_id: Option<PlayerId>,
    },
    ReturnDonChoice {
        execution: Box<MechanicExecution>,
        player: PlayerRef,
        min: i64,
        effect: Box<MechanicEffect>,
    },
    AreaReplacement {
        execution: Box<MechanicExecution>,
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        card: super::model::CardInstance,
        rested: bool,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "ownTrigger")]
        own_trigger: Option<bool>,
    },
    Cards {
        execution: Box<MechanicExecution>,
        selector: Box<CardSelector>,
        bind: String,
        min: i64,
        max: i64,
        selected: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "chooserPlayerId")]
        chooser_player_id: Option<PlayerId>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "maxTotalCost")]
        max_total_cost: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "maxTotalPower")]
        max_total_power: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "distinctNames")]
        distinct_names: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exhaustive: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        already: Option<String>,
        effect: Box<MechanicEffect>,
    },
    OrderToBottom {
        execution: Box<MechanicExecution>,
        binding: String,
        to: MoveDestination,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        alternate: Option<MoveDestination>,
        #[serde(rename = "instanceIds")]
        instance_ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "chooserPlayerId")]
        chooser_player_id: Option<PlayerId>,
    },
    BlindHandPick {
        execution: Box<MechanicExecution>,
        #[serde(rename = "targetPlayerId")]
        target_player_id: PlayerId,
        bind: String,
        #[serde(rename = "instanceIds")]
        instance_ids: Vec<String>,
        effect: Box<MechanicEffect>,
    },
    OrderReactions {
        execution: Box<MechanicExecution>,
        reactions: Vec<MechanicInvocation>,
    },
    RestOpponentCards {
        execution: Box<MechanicExecution>,
        #[serde(rename = "targetPlayerId")]
        target_player_id: PlayerId,
        #[serde(rename = "eligibleInstanceIds")]
        eligible_instance_ids: Vec<String>,
        remaining: i64,
    },
    GiveRestedDon {
        execution: Box<MechanicExecution>,
        #[serde(rename = "playerId")]
        player_id: PlayerId,
        #[serde(rename = "eligibleInstanceIds")]
        eligible_instance_ids: Vec<String>,
        count: i64,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "type")]
        card_type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "eitherOwner")]
        either_owner: Option<bool>,
    },
}

impl MechanicPendingChoice {
    pub fn execution(&self) -> &MechanicExecution {
        match self {
            Self::Optional { execution, .. }
            | Self::Choice { execution, .. }
            | Self::ReturnDonChoice { execution, .. }
            | Self::AreaReplacement { execution, .. }
            | Self::Cards { execution, .. }
            | Self::OrderToBottom { execution, .. }
            | Self::BlindHandPick { execution, .. }
            | Self::OrderReactions { execution, .. }
            | Self::RestOpponentCards { execution, .. }
            | Self::GiveRestedDon { execution, .. } => execution,
        }
    }

    pub fn chooser_player_id(&self) -> Option<PlayerId> {
        match self {
            Self::Cards { chooser_player_id, .. }
            | Self::Choice { chooser_player_id, .. }
            | Self::Optional { chooser_player_id, .. }
            | Self::OrderToBottom { chooser_player_id, .. } => *chooser_player_id,
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MechanicSignal {
    CardMoved {
        card: super::model::CardInstance,
        card_snapshot: Option<SourceSnapshot>,
        owner_id: PlayerId,
        from: CardZone,
        to: CardZone,
        source_card_number: Option<String>,
        source_player_id: Option<PlayerId>,
        by_leader_attack: bool,
        ko: bool,
    },
    CardPlayed {
        card: super::model::CardInstance,
        player_id: PlayerId,
        by_source_category: Option<String>,
    },
    CardRested {
        card: super::model::CardInstance,
        owner_id: PlayerId,
        source_player_id: PlayerId,
        source_is_character: bool,
    },
    DonReturned {
        player_id: PlayerId,
        count: i64,
    },
    TriggerActivated {
        player_id: PlayerId,
    },
    EventActivated {
        player_id: PlayerId,
    },
    BlockerActivated {
        player_id: PlayerId,
    },
    CardDrawn {
        player_id: PlayerId,
        count: i64,
    },
}

#[derive(Debug, Clone)]
pub struct MechanicResult {
    pub pending: Option<MechanicPendingChoice>,
    pub events: Vec<serde_json::Value>,
    pub signals: Vec<MechanicSignal>,
}
