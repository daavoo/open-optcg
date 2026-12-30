use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StaticCmp {
    Eq,
    Neq,
    Gt,
    Gte,
    Lt,
    Lte,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StaticPlayer {
    #[serde(rename = "self")]
    Self_,
    Opponent,
    SourceOwner,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StaticPlayerOrEither {
    #[serde(rename = "self")]
    Self_,
    Opponent,
    SourceOwner,
    Either,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StaticCostRead {
    Printed,
    BaseEffective,
    Effective,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StaticPowerRead {
    Printed,
    StoredBase,
    Base,
    Board,
    BoardOwnTurnDon,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StaticZone {
    Hand,
    Life,
    Trash,
    Board,
    Deck,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LeaderPowerMode {
    NoStatic,
    WithLayers,
    StoredBase,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CardCategory {
    Leader,
    Character,
    Event,
    Stage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StaticDefFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<CardCategory>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors_any: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors_not: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub types_any: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub types_all: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub types_not: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub types_including_any: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub types_including_not: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub names_any: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub names_not: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_includes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attributes_any: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attributes_not: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_trigger: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_printed_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_printed_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printed_cost_eq: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_printed_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_printed_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printed_power_eq: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_base_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_base_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counter_eq: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_counter: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_counter: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StaticBoardFilter {
    #[serde(flatten)]
    pub def: StaticDefFilter,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_self: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rested: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_attached_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_attached_don: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_eq: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_read: Option<StaticCostRead>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power_read: Option<StaticPowerRead>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_leader: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum StaticNumExpr {
    Const {
        value: i64,
    },
    ZoneCount {
        player: StaticPlayer,
        zone: StaticZone,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        filter: Option<StaticDefFilter>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "distinctNames")]
        distinct_names: Option<bool>,
    },
    BoardCount {
        player: StaticPlayer,
        filter: StaticBoardFilter,
    },
    FieldDon {
        player: StaticPlayer,
    },
    ActiveDon {
        player: StaticPlayer,
    },
    RestedDon {
        player: StaticPlayer,
    },
    AttachedDon {},
    LeaderAttachedDon {
        player: StaticPlayer,
    },
    TotalGivenDon {
        player: StaticPlayer,
    },
    RestedCards {
        player: StaticPlayer,
    },
    CardCost {
        #[serde(rename = "costRead")]
        cost_read: StaticCostRead,
    },
    CardPower {
        #[serde(rename = "powerRead")]
        power_read: StaticPowerRead,
    },
    LeaderPower {
        player: StaticPlayer,
        mode: LeaderPowerMode,
    },
    TrashEventCount {
        player: StaticPlayer,
    },
    FloorDiv {
        expr: Box<StaticNumExpr>,
        divisor: i64,
    },
    Mul {
        expr: Box<StaticNumExpr>,
        factor: i64,
    },
    Add {
        left: Box<StaticNumExpr>,
        right: Box<StaticNumExpr>,
    },
    Sub {
        left: Box<StaticNumExpr>,
        right: Box<StaticNumExpr>,
    },
    Min {
        left: Box<StaticNumExpr>,
        right: Box<StaticNumExpr>,
    },
    Max {
        left: Box<StaticNumExpr>,
        right: Box<StaticNumExpr>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StaticAttackerFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_leader: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attributes_any: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attributes_not: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum StaticCondition {
    Always {},
    Not {
        cond: Box<StaticCondition>,
    },
    And {
        all: Vec<StaticCondition>,
    },
    Or {
        any: Vec<StaticCondition>,
    },
    IsLeader {},
    IsOwnTurn {},
    IsSourceOwnerTurn {},
    IsRested {},
    IsOnBoard {},
    IsAttacking {},
    IsAttackingTargetIsLeader {},
    LeaderRested {
        player: StaticPlayer,
    },
    LeaderMulticolored {
        player: StaticPlayer,
    },
    LeaderHasType {
        player: StaticPlayer,
        #[serde(rename = "type")]
        card_type: String,
    },
    LeaderTypeIncluding {
        player: StaticPlayer,
        text: String,
    },
    LeaderHasName {
        player: StaticPlayer,
        name: String,
    },
    LeaderNameIncluding {
        player: StaticPlayer,
        text: String,
    },
    LeaderCardNumber {
        player: StaticPlayer,
        #[serde(rename = "cardNumber")]
        card_number: String,
    },
    LeaderNotNegated {
        player: StaticPlayer,
    },
    LeaderAttribute {
        player: StaticPlayer,
        attribute: String,
    },
    CardMatches {
        filter: StaticDefFilter,
    },
    CardNumberIs {
        #[serde(rename = "cardNumber")]
        card_number: String,
    },
    HandTrashedThisTurn {
        player: StaticPlayer,
    },
    FieldHasName {
        player: StaticPlayer,
        name: String,
    },
    TrashHasName {
        player: StaticPlayer,
        name: String,
    },
    BoardSome {
        player: StaticPlayerOrEither,
        filter: StaticBoardFilter,
    },
    BoardEvery {
        player: StaticPlayer,
        filter: StaticBoardFilter,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "nonEmpty")]
        non_empty: Option<bool>,
    },
    Compare {
        left: Box<StaticNumExpr>,
        op: StaticCmp,
        right: Box<StaticNumExpr>,
    },
    AttackerMatches {
        filter: StaticAttackerFilter,
    },
    CostStaysAtLeast {
        #[serde(rename = "excludeCardNumber")]
        exclude_card_number: String,
        min: i64,
        delta: i64,
    },
    OpponentLeaderOrBoardBasePowerGte {
        value: i64,
    },
    EventActivatedThisTurn {
        player: StaticPlayer,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "minCost")]
        min_cost: Option<i64>,
    },
    CharacterKoedThisTurn {
        player: StaticPlayer,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum StaticValueExpr {
    Const {
        value: i64,
    },
    Expr {
        expr: Box<StaticNumExpr>,
    },
    When {
        condition: Box<StaticCondition>,
        then: Box<StaticNumExpr>,
        #[serde(default, skip_serializing_if = "Option::is_none", rename = "else")]
        else_expr: Option<Box<StaticNumExpr>>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StaticSetBaseExpr {
    pub when: StaticCondition,
    pub value: StaticNumExpr,
}
