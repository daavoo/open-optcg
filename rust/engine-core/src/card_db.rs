use crate::bundle::{
    ActivateMainProgram, CardDefinition, CounterEventProgram, DamageReplacementProgram,
    DonReturnedReaction, EventMainProgram, LeaderWatcherProgram, MechanicsBundle,
    OnBlockProgram, OnKoEntry, OnOpponentAttackProgram, ReactionRule, RemovalImmunity,
    ReplacementProgram, StaticAbility, StaticScope, WhenAttackingEntry, WhenRestedProgram,
};
use crate::mechanic_dsl::{Keyword, MechanicProgram};
use std::collections::HashMap;

pub struct CardDb {
    pub rules_version: String,
    pub card_data_hash: String,
    pub program_hash: String,
    pub cards: HashMap<String, CardDefinition>,
    pub event_main: HashMap<String, EventMainProgram>,
    pub counter_event: HashMap<String, CounterEventProgram>,
    pub on_opponent_attack: HashMap<String, OnOpponentAttackProgram>,
    pub leader_watcher: HashMap<String, LeaderWatcherProgram>,
    pub when_attacking: HashMap<String, WhenAttackingEntry>,
    pub when_rested: HashMap<String, WhenRestedProgram>,
    pub activate_main: HashMap<String, ActivateMainProgram>,
    pub on_play: HashMap<String, MechanicProgram>,
    pub on_block: HashMap<String, OnBlockProgram>,
    pub on_ko: HashMap<String, OnKoEntry>,
    pub on_end_of_your_turn: HashMap<String, MechanicProgram>,
    pub on_start_of_your_turn: HashMap<String, MechanicProgram>,
    pub trigger: HashMap<String, MechanicProgram>,
    pub replacement: HashMap<String, ReplacementProgram>,
    pub damage_replacement: HashMap<String, DamageReplacementProgram>,
    pub static_abilities: Vec<StaticAbility>,
    pub static_by_card: HashMap<String, Vec<usize>>,
    pub static_by_scope: HashMap<ScopeKey, Vec<usize>>,
    pub removal_immunities: Vec<RemovalImmunity>,
    pub reaction_rules: Vec<ReactionRule>,
    pub don_returned_reactions: Vec<DonReturnedReaction>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScopeKey {
    Self_,
    ControllerAura,
    BoardAura,
    OpponentAura,
    OpponentBoardAura,
    StageAura,
    OpponentStageAura,
}

impl From<StaticScope> for ScopeKey {
    fn from(scope: StaticScope) -> Self {
        match scope {
            StaticScope::Self_ => ScopeKey::Self_,
            StaticScope::ControllerAura => ScopeKey::ControllerAura,
            StaticScope::BoardAura => ScopeKey::BoardAura,
            StaticScope::OpponentAura => ScopeKey::OpponentAura,
            StaticScope::OpponentBoardAura => ScopeKey::OpponentBoardAura,
            StaticScope::StageAura => ScopeKey::StageAura,
            StaticScope::OpponentStageAura => ScopeKey::OpponentStageAura,
        }
    }
}

fn pairs_to_map<T>(pairs: Vec<(String, T)>) -> HashMap<String, T> {
    pairs.into_iter().collect()
}

impl CardDb {
    pub fn from_bundle(bundle: MechanicsBundle) -> Self {
        let cards = bundle
            .cards
            .into_iter()
            .map(|c| (c.card_number.clone(), c))
            .collect();
        let mut static_by_card: HashMap<String, Vec<usize>> = HashMap::new();
        let mut static_by_scope: HashMap<ScopeKey, Vec<usize>> = HashMap::new();
        for (idx, ability) in bundle.static_abilities.iter().enumerate() {
            static_by_card
                .entry(ability.card_number.clone())
                .or_default()
                .push(idx);
            static_by_scope
                .entry(ScopeKey::from(ability.scope))
                .or_default()
                .push(idx);
        }

        Self {
            rules_version: bundle.rules.rules_version,
            card_data_hash: bundle.rules.card_data_hash,
            program_hash: bundle.rules.program_hash,
            cards,
            event_main: pairs_to_map(bundle.mechanics.event_main),
            counter_event: pairs_to_map(bundle.mechanics.counter_event),
            on_opponent_attack: pairs_to_map(bundle.mechanics.on_opponent_attack),
            leader_watcher: pairs_to_map(bundle.mechanics.leader_watcher),
            when_attacking: pairs_to_map(bundle.mechanics.when_attacking),
            when_rested: pairs_to_map(bundle.mechanics.when_rested),
            activate_main: pairs_to_map(bundle.mechanics.activate_main),
            on_play: pairs_to_map(bundle.mechanics.on_play),
            on_block: pairs_to_map(bundle.mechanics.on_block),
            on_ko: pairs_to_map(bundle.mechanics.on_ko),
            on_end_of_your_turn: pairs_to_map(bundle.mechanics.on_end_of_your_turn),
            on_start_of_your_turn: pairs_to_map(bundle.mechanics.on_start_of_your_turn),
            trigger: pairs_to_map(bundle.mechanics.trigger),
            replacement: pairs_to_map(bundle.mechanics.replacement),
            damage_replacement: pairs_to_map(bundle.mechanics.damage_replacement),
            static_abilities: bundle.static_abilities,
            static_by_card,
            static_by_scope,
            removal_immunities: bundle.removal_immunities,
            reaction_rules: bundle.reaction_rules,
            don_returned_reactions: bundle.don_returned_reactions,
        }
    }

    pub fn from_bundle_json(raw: &str) -> Result<Self, serde_json::Error> {
        let bundle = MechanicsBundle::from_json_str(raw)?;
        Ok(Self::from_bundle(bundle))
    }

    pub fn require(&self, card_number: &str) -> &CardDefinition {
        self.cards
            .get(card_number)
            .unwrap_or_else(|| panic!("UNKNOWN_CARD: {card_number}"))
    }

    pub fn get(&self, card_number: &str) -> Option<&CardDefinition> {
        self.cards.get(card_number)
    }

    pub fn is_identity_wildcard(&self, card_number: &str) -> bool {
        self.require(card_number).rules.identity_wildcard
    }

    pub fn has_card_name(&self, card_number: &str, name: &str) -> bool {
        let def = self.require(card_number);
        if def.rules.identity_wildcard {
            return true;
        }
        def.name == name || def.rules.name_aliases.iter().any(|alias| alias == name)
    }

    pub fn has_card_type(&self, card_number: &str, card_type: &str) -> bool {
        let def = self.require(card_number);
        if def.rules.identity_wildcard {
            return true;
        }
        def.types.iter().any(|t| t == card_type)
    }

    pub fn has_card_type_including(&self, card_number: &str, text: &str) -> bool {
        let def = self.require(card_number);
        if def.rules.identity_wildcard {
            return true;
        }
        def.types.iter().any(|t| t.contains(text))
    }

    pub fn card_attributes<'a>(&self, def: &'a CardDefinition) -> Vec<&'a str> {
        match &def.attribute {
            Some(attr) => attr.split('/').map(str::trim).collect(),
            None => Vec::new(),
        }
    }

    pub fn card_names<'a>(&'a self, card_number: &str) -> Vec<&'a str> {
        let def = self.require(card_number);
        let mut names = Vec::with_capacity(1 + def.rules.name_aliases.len());
        names.push(def.name.as_str());
        for alias in &def.rules.name_aliases {
            names.push(alias.as_str());
        }
        names
    }

    pub fn category_str(category: crate::static_dsl::CardCategory) -> &'static str {
        match category {
            crate::static_dsl::CardCategory::Leader => "leader",
            crate::static_dsl::CardCategory::Character => "character",
            crate::static_dsl::CardCategory::Event => "event",
            crate::static_dsl::CardCategory::Stage => "stage",
        }
    }

    pub fn has_printed_keyword(&self, card_number: &str, keyword: Keyword) -> bool {
        self.require(card_number).rules.keywords.contains(&keyword)
    }

    pub fn static_for_card(&self, card_number: &str) -> impl Iterator<Item = &StaticAbility> {
        self.static_by_card
            .get(card_number)
            .into_iter()
            .flat_map(|idxs| idxs.iter().map(|&i| &self.static_abilities[i]))
    }

    pub fn static_for_scope(&self, scope: StaticScope) -> impl Iterator<Item = &StaticAbility> {
        self.static_by_scope
            .get(&ScopeKey::from(scope))
            .into_iter()
            .flat_map(|idxs| idxs.iter().map(|&i| &self.static_abilities[i]))
    }
}
