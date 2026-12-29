use open_optcg_engine::mechanic_dsl::{CardZone, Keyword, PlayerId};
use open_optcg_engine::static_dsl::CardCategory;

pub const COMPACT_VERSION: u32 = 10;
pub const TIME_LIMIT_ADDITIONAL_TURNS: f32 = 3.0;

pub const PAYOFF_KINDS: [&str; 16] = [
    "draw",
    "play",
    "knock-out",
    "set-active",
    "rest",
    "to-hand",
    "to-life",
    "to-deck",
    "trash",
    "search",
    "power",
    "cost",
    "keyword",
    "don",
    "restrict",
    "other",
];

pub const GRANTABLE_KEYWORDS: [&str; 6] = [
    "Blocker",
    "Rush",
    "Rush: Character",
    "Banish",
    "Unblockable",
    "Double Attack",
];

pub const RESTRICTION_TAGS: [&str; 7] = [
    "cannot-attack",
    "cannot-rest",
    "cannot-refresh",
    "cannot-block",
    "negate",
    "ko-immune",
    "player-lock",
];

pub const KEYWORDS: [Keyword; 6] = [
    Keyword::Blocker,
    Keyword::Rush,
    Keyword::RushCharacter,
    Keyword::Banish,
    Keyword::Unblockable,
    Keyword::DoubleAttack,
];

pub const PHASES: [&str; 5] = ["mulligan", "main", "block", "counter", "trigger"];

pub const TYPES: [&str; 11] = [
    "mulligan-decision",
    "play-card",
    "attach-don",
    "attack",
    "block",
    "counter",
    "activate-counter-event",
    "activate-main",
    "resolve-effect",
    "resolve-trigger",
    "pass",
];

pub const KINDS: [&str; 13] = [
    "none",
    "skip",
    "confirm",
    "cost",
    "position",
    "resource",
    "don-return-count",
    "mode",
    "card",
    "don-return",
    "order",
    "other",
    "face-down",
];

pub const CARD_ZONES: [&str; 8] = [
    "hand", "board", "trash", "deck", "life", "stage", "leader", "don",
];

pub const SEMANTIC_ZONES: [&str; 8] = [
    "hand", "board", "trash", "deck", "life", "stage", "leader", "revealed",
];

pub fn keyword_str(kw: Keyword) -> &'static str {
    match kw {
        Keyword::Blocker => "Blocker",
        Keyword::Rush => "Rush",
        Keyword::RushCharacter => "Rush: Character",
        Keyword::Banish => "Banish",
        Keyword::Unblockable => "Unblockable",
        Keyword::DoubleAttack => "Double Attack",
    }
}

pub fn keyword_index(kw: &str) -> Option<usize> {
    GRANTABLE_KEYWORDS.iter().position(|&k| k == kw)
}

pub fn payoff_index(pk: &str) -> Option<usize> {
    PAYOFF_KINDS.iter().position(|&p| p == pk)
}

pub fn restriction_index(r: &str) -> Option<usize> {
    RESTRICTION_TAGS.iter().position(|&t| t == r)
}

pub fn card_zone_str(z: CardZone) -> &'static str {
    match z {
        CardZone::Hand => "hand",
        CardZone::Board => "board",
        CardZone::Trash => "trash",
        CardZone::Deck => "deck",
        CardZone::Life => "life",
        CardZone::Stage => "stage",
    }
}

pub fn category_index(cat: CardCategory) -> usize {
    match cat {
        CardCategory::Leader => 0,
        CardCategory::Character => 1,
        CardCategory::Event => 2,
        CardCategory::Stage => 3,
    }
}

pub fn type_index(t: &str) -> usize {
    TYPES.iter().position(|&x| x == t).unwrap_or(0)
}

pub fn kind_index(k: &str) -> usize {
    KINDS.iter().position(|&x| x == k).unwrap_or(0)
}

pub fn card_zone_index(z: &str) -> Option<usize> {
    CARD_ZONES.iter().position(|&x| x == z)
}

pub fn semantic_zone_index(z: &str) -> Option<usize> {
    SEMANTIC_ZONES.iter().position(|&x| x == z)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CompactFeatures {
    pub next_don: bool,
    pub life_order: bool,
    pub replacements: bool,
    pub v8_inputs: bool,
}

impl CompactFeatures {
    pub fn global_width(self) -> usize {
        47 + if self.next_don { 2 } else { 0 } + if self.replacements { 2 } else { 0 }
    }

    pub fn card_width(self) -> usize {
        40 + usize::from(self.life_order)
    }

    pub fn option_width(self) -> usize {
        135
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EffectDuration {
    Battle,
    Turn,
    MultiTurn,
    Permanent,
}

impl EffectDuration {
    pub fn index_for_compact(self) -> Option<usize> {
        match self {
            EffectDuration::Battle => Some(0),
            EffectDuration::Turn => Some(1),
            EffectDuration::MultiTurn => Some(2),
            EffectDuration::Permanent => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ExtendedActionCost {
    pub returns_don: i64,
    pub rests_don: i64,
    pub trashes_from_hand: i64,
    pub rests_cards: i64,
    pub bounces_own: i64,
    pub takes_or_trashes_life: i64,
    pub mills_deck: i64,
}

impl ExtendedActionCost {
    pub fn is_empty(&self) -> bool {
        self.returns_don == 0
            && self.rests_don == 0
            && self.trashes_from_hand == 0
            && self.rests_cards == 0
            && self.bounces_own == 0
            && self.takes_or_trashes_life == 0
            && self.mills_deck == 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ActionCost {
    pub returns_don: Option<i64>,
    pub trashes_from_hand: Option<i64>,
    pub rests_don: Option<i64>,
}

impl ActionCost {
    pub fn is_empty(&self) -> bool {
        self.returns_don.is_none() && self.trashes_from_hand.is_none() && self.rests_don.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemanticDestination {
    pub zone: &'static str,
    pub player: &'static str,
    pub position: Option<&'static str>,
    pub face_up: Option<bool>,
}

#[derive(Debug, Clone, Default)]
pub struct ActionSemantics {
    pub source_instance_id: Option<String>,
    pub target_instance_id: Option<String>,
    pub incoming_card_number: Option<String>,
    pub payoffs: u32,
    pub keywords: u8,
    pub grants_attack_active: bool,
    pub power_delta: Option<i64>,
    pub sets_base_power: bool,
    pub cost_delta: Option<i64>,
    pub duration: Option<EffectDuration>,
    pub ramps: Option<(i64, i64)>,
    pub don_gift: Option<(i64, bool)>,
    pub cost: Option<ExtendedActionCost>,
    pub denies_opponent_don: i64,
    pub deals_life_damage: i64,
    pub destination: Option<SemanticDestination>,
    pub restrictions: u8,
    pub replacement_polarity: i8,
    pub counter_protects_target: i8,
    pub extra_turn: bool,
    pub redirects_attack: bool,
    pub plays_rested: bool,
    pub inert: bool,
}

impl ActionSemantics {
    pub fn has_keyword(&self, kw: &str) -> bool {
        keyword_index(kw).is_some_and(|i| (self.keywords & (1 << i)) != 0)
    }

    pub fn has_non_keyword_payoff(&self) -> bool {
        let kw_bit = payoff_index("keyword").map_or(0, |i| 1u32 << i);
        (self.payoffs & !kw_bit) != 0
    }

    pub fn is_empty(&self) -> bool {
        self.source_instance_id.is_none()
            && self.target_instance_id.is_none()
            && self.incoming_card_number.is_none()
            && self.payoffs == 0
            && self.keywords == 0
            && !self.grants_attack_active
            && self.power_delta.is_none()
            && !self.sets_base_power
            && self.cost_delta.is_none()
            && self.duration.is_none()
            && self.ramps.is_none()
            && self.don_gift.is_none()
            && self.cost.as_ref().is_none_or(ExtendedActionCost::is_empty)
            && self.denies_opponent_don == 0
            && self.deals_life_damage == 0
            && self.destination.is_none()
            && self.restrictions == 0
            && self.replacement_polarity == 0
            && self.counter_protects_target == 0
            && !self.extra_turn
            && !self.redirects_attack
            && !self.plays_rested
            && !self.inert
    }
}

#[derive(Debug, Clone)]
pub enum EffectOption {
    Confirm {
        choice: &'static str,
    },
    Cost {
        cost: i64,
    },
    Position {
        position: &'static str,
    },
    Resource {
        resource: &'static str,
    },
    DonReturnCount {
        count: i64,
    },
    Mode {
        mode: String,
    },
    FaceDown {
        owner: &'static str,
        zone: &'static str,
    },
    Card {
        instance_id: String,
        card_number: String,
        owner: &'static str,
        zone: &'static str,
        amount: Option<i64>,
        current_power: Option<i64>,
        rested: Option<bool>,
        via_instance_id: Option<String>,
        via_card_number: Option<String>,
    },
    DonReturn {
        pool: &'static str,
        card_instance_id: Option<String>,
        available: i64,
        remaining: i64,
    },
    Order {
        count: usize,
    },
    Skip,
    Other,
}

impl EffectOption {
    pub fn kind_str(&self) -> &'static str {
        match self {
            EffectOption::Confirm { .. } => "confirm",
            EffectOption::Cost { .. } => "cost",
            EffectOption::Position { .. } => "position",
            EffectOption::Resource { .. } => "resource",
            EffectOption::DonReturnCount { .. } => "don-return-count",
            EffectOption::Mode { .. } => "mode",
            EffectOption::FaceDown { .. } => "face-down",
            EffectOption::Card { .. } => "card",
            EffectOption::DonReturn { .. } => "don-return",
            EffectOption::Order { .. } => "order",
            EffectOption::Skip => "skip",
            EffectOption::Other => "other",
        }
    }
}

#[derive(Debug, Clone)]
pub enum RichLegalAction {
    MulliganDecision {
        action_id: String,
        keep: bool,
    },
    PlayCard {
        action_id: String,
        card_instance_id: String,
        selects_nothing: bool,
        grants: Option<Keyword>,
        don_gift: Option<(i64, &'static str)>,
        cost: Option<ActionCost>,
        ramps: Option<(i64, i64)>,
        payoffs: u32,
        semantics: Option<ActionSemantics>,
    },
    AttachDon {
        action_id: String,
        target_instance_id: String,
    },
    Attack {
        action_id: String,
        attacker_instance_id: String,
        target_instance_id: String,
        attack_power: i64,
        target_power: i64,
        effective_target_power: i64,
        counter_shortfall: i64,
        don_to_reach: Option<i64>,
        don_to_win_battle: Option<i64>,
        unspent_active_don: i64,
        attacker_is_blocker: bool,
        attacker_is_leader: bool,
        when_attacking_inert: bool,
    },
    Block {
        action_id: String,
        blocker_instance_id: String,
        semantics: Option<ActionSemantics>,
    },
    Counter {
        action_id: String,
        card_instance_id: String,
        counter_power: i64,
        target_instance_id: Option<String>,
        semantics: Option<ActionSemantics>,
    },
    ActivateCounterEvent {
        action_id: String,
        event_instance_id: String,
        source_card_number: String,
        counter_power: Option<i64>,
        semantics: Option<ActionSemantics>,
    },
    ActivateMain {
        action_id: String,
        option_id: String,
        source_card_number: String,
        source_instance_id: String,
        target_instance_id: Option<String>,
        amount: Option<i64>,
        position: Option<&'static str>,
        selects_nothing: bool,
        changes_nothing: bool,
        grants: Option<Keyword>,
        don_gift: Option<(i64, &'static str)>,
        cost: Option<ActionCost>,
        ramps: Option<(i64, i64)>,
        semantics: Option<ActionSemantics>,
    },
    ResolveTrigger {
        action_id: String,
        option_id: String,
        source_card_number: String,
        target_instance_id: Option<String>,
        selects_nothing: bool,
        self_power_for_the_turn: bool,
        ramps: Option<(i64, i64)>,
        semantics: Option<ActionSemantics>,
    },
    ResolveEffect {
        action_id: String,
        option_id: String,
        source_card_number: String,
        option: EffectOption,
        grants: Option<Keyword>,
        don_gift: Option<(i64, &'static str)>,
        destination: Option<(&'static str, &'static str)>,
        modifies_power: Option<(i64, bool)>,
        cost: Option<ActionCost>,
        payoffs: u32,
        ramps: Option<(i64, i64)>,
        semantics: Option<ActionSemantics>,
    },
    Pass {
        action_id: String,
        unspent_active_don: i64,
        available_play_count: i64,
        available_activation_count: i64,
        eligible_attack_count: i64,
    },
}

impl RichLegalAction {
    pub fn action_id(&self) -> &str {
        match self {
            RichLegalAction::MulliganDecision { action_id, .. }
            | RichLegalAction::PlayCard { action_id, .. }
            | RichLegalAction::AttachDon { action_id, .. }
            | RichLegalAction::Attack { action_id, .. }
            | RichLegalAction::Block { action_id, .. }
            | RichLegalAction::Counter { action_id, .. }
            | RichLegalAction::ActivateCounterEvent { action_id, .. }
            | RichLegalAction::ActivateMain { action_id, .. }
            | RichLegalAction::ResolveTrigger { action_id, .. }
            | RichLegalAction::ResolveEffect { action_id, .. }
            | RichLegalAction::Pass { action_id, .. } => action_id,
        }
    }

    pub fn type_str(&self) -> &'static str {
        match self {
            RichLegalAction::MulliganDecision { .. } => "mulligan-decision",
            RichLegalAction::PlayCard { .. } => "play-card",
            RichLegalAction::AttachDon { .. } => "attach-don",
            RichLegalAction::Attack { .. } => "attack",
            RichLegalAction::Block { .. } => "block",
            RichLegalAction::Counter { .. } => "counter",
            RichLegalAction::ActivateCounterEvent { .. } => "activate-counter-event",
            RichLegalAction::ActivateMain { .. } => "activate-main",
            RichLegalAction::ResolveTrigger { .. } => "resolve-trigger",
            RichLegalAction::ResolveEffect { .. } => "resolve-effect",
            RichLegalAction::Pass { .. } => "pass",
        }
    }
}

pub struct CompactEncoded {
    pub global: Vec<f32>,
    pub cards: Vec<f32>,
    pub cards_count: usize,
    pub card_width: usize,
    pub options: Vec<f32>,
    pub options_count: usize,
    pub option_width: usize,
}

#[derive(Debug, Clone)]
pub struct PendingDecisionMeta {
    pub viewer: PlayerId,
    pub seat_str: &'static str,
    pub turn: u32,
}
