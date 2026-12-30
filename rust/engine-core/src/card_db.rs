use crate::bundle::{
    ActivateMainProgram, CardDefinition, CounterEventProgram, DamageReplacementProgram,
    DonReturnedReaction, EventMainProgram, LeaderWatcherProgram, MechanicsBundle,
    OnBlockProgram, OnKoEntry, OnOpponentAttackProgram, ReactionRule, RemovalImmunity,
    ReplacementProgram, StaticAbility, StaticScope, WhenAttackingEntry, WhenRestedProgram,
};
use crate::fx::FxHashMap;
use crate::mechanic_dsl::{Keyword, MechanicProgram};

pub struct CardDb {
    pub rules_version: String,
    pub card_data_hash: String,
    pub program_hash: String,
    pub cards: FxHashMap<String, CardDefinition>,
    pub event_main: FxHashMap<String, EventMainProgram>,
    pub counter_event: FxHashMap<String, CounterEventProgram>,
    pub on_opponent_attack: FxHashMap<String, OnOpponentAttackProgram>,
    pub leader_watcher: FxHashMap<String, LeaderWatcherProgram>,
    pub when_attacking: FxHashMap<String, WhenAttackingEntry>,
    pub when_rested: FxHashMap<String, WhenRestedProgram>,
    pub activate_main: FxHashMap<String, ActivateMainProgram>,
    pub on_play: FxHashMap<String, MechanicProgram>,
    pub on_block: FxHashMap<String, OnBlockProgram>,
    pub on_ko: FxHashMap<String, OnKoEntry>,
    pub on_end_of_your_turn: FxHashMap<String, MechanicProgram>,
    pub on_start_of_your_turn: FxHashMap<String, MechanicProgram>,
    pub trigger: FxHashMap<String, MechanicProgram>,
    pub replacement: FxHashMap<String, ReplacementProgram>,
    pub damage_replacement: FxHashMap<String, DamageReplacementProgram>,
    pub static_abilities: Vec<StaticAbility>,
    pub static_by_card: FxHashMap<String, Vec<usize>>,
    pub static_non_self_by_card: FxHashMap<String, Vec<usize>>,
    pub static_by_scope: FxHashMap<ScopeKey, Vec<usize>>,
    pub removal_immunities: Vec<RemovalImmunity>,
    pub removal_immunities_by_card: FxHashMap<String, Vec<usize>>,
    pub removal_immunities_aura: Vec<usize>,
    pub reaction_rules: Vec<ReactionRule>,
    pub reaction_rules_by_card: FxHashMap<String, Vec<usize>>,
    pub don_returned_reactions: Vec<DonReturnedReaction>,
    pub don_returned_by_card: FxHashMap<String, Vec<usize>>,
    pub printed_text: FxHashMap<String, (String, String)>,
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

fn pairs_to_map<T>(pairs: Vec<(String, T)>) -> FxHashMap<String, T> {
    pairs.into_iter().collect()
}

impl CardDb {
    pub fn from_bundle(bundle: MechanicsBundle) -> Self {
        let cards = bundle
            .cards
            .into_iter()
            .map(|c| (c.card_number.clone(), c))
            .collect();
        let mut static_by_card: FxHashMap<String, Vec<usize>> = FxHashMap::default();
        let mut static_non_self_by_card: FxHashMap<String, Vec<usize>> = FxHashMap::default();
        let mut static_by_scope: FxHashMap<ScopeKey, Vec<usize>> = FxHashMap::default();
        for (idx, ability) in bundle.static_abilities.iter().enumerate() {
            static_by_card
                .entry(ability.card_number.clone())
                .or_default()
                .push(idx);
            if ability.scope != StaticScope::Self_ {
                static_non_self_by_card
                    .entry(ability.card_number.clone())
                    .or_default()
                    .push(idx);
            }
            static_by_scope
                .entry(ScopeKey::from(ability.scope))
                .or_default()
                .push(idx);
        }
        let mut removal_immunities_by_card: FxHashMap<String, Vec<usize>> = FxHashMap::default();
        let mut removal_immunities_aura: Vec<usize> = Vec::new();
        for (idx, imm) in bundle.removal_immunities.iter().enumerate() {
            if imm.protects.is_some() {
                removal_immunities_aura.push(idx);
            } else {
                removal_immunities_by_card
                    .entry(imm.card_number.clone())
                    .or_default()
                    .push(idx);
            }
        }
        let mut reaction_rules_by_card: FxHashMap<String, Vec<usize>> = FxHashMap::default();
        for (idx, rule) in bundle.reaction_rules.iter().enumerate() {
            reaction_rules_by_card
                .entry(rule.card_number.clone())
                .or_default()
                .push(idx);
        }
        let mut don_returned_by_card: FxHashMap<String, Vec<usize>> = FxHashMap::default();
        for (idx, reaction) in bundle.don_returned_reactions.iter().enumerate() {
            don_returned_by_card
                .entry(reaction.card_number.clone())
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
            static_non_self_by_card,
            static_by_scope,
            removal_immunities: bundle.removal_immunities,
            removal_immunities_by_card,
            removal_immunities_aura,
            reaction_rules: bundle.reaction_rules,
            reaction_rules_by_card,
            don_returned_reactions: bundle.don_returned_reactions,
            don_returned_by_card,
            printed_text: FxHashMap::default(),
        }
    }

    pub fn from_bundle_json(raw: &str) -> Result<Self, serde_json::Error> {
        let bundle = MechanicsBundle::from_json_str(raw)?;
        Ok(Self::from_bundle(bundle))
    }

    pub fn register_cards(&mut self, cards: Vec<CardDefinition>) -> Result<(), String> {
        for card in &cards {
            if self.cards.contains_key(&card.card_number) {
                return Err(format!("CARD_ALREADY_SHIPPED: {}", card.card_number));
            }
        }
        for card in cards {
            self.cards.insert(card.card_number.clone(), card);
        }
        Ok(())
    }

    pub fn set_printed_text(&mut self, texts: std::collections::BTreeMap<String, (String, String)>) {
        self.printed_text = texts.into_iter().collect();
    }

    pub fn clear_printed_text(&mut self) {
        self.printed_text.clear();
    }

    pub fn clause_text(&self, card_number: &str, marker: &str) -> Option<String> {
        const CLAUSE_MARKERS: &[&str] = &[
            "[Activate: Main]",
            "[Main]",
            "[Counter]",
            "[On Play]",
            "[On K.O.]",
            "[When Attacking]",
            "[When Blocking]",
            "[On Block]",
            "[On Your Opponent's Attack]",
            "[On Opponent's Attack]",
            "[End of Your Turn]",
            "[End of Your Opponent's Turn]",
            "[Opponent's Turn]",
            "[Your Turn]",
            "[Trigger]",
        ];
        let (effect, trigger) = self.printed_text.get(card_number)?;
        let source = if marker == "[Trigger]" {
            trigger.as_str()
        } else {
            effect.as_str()
        };
        let start = source.find(marker)?;
        let body = &source[start + marker.len()..];
        let end = CLAUSE_MARKERS
            .iter()
            .filter_map(|candidate| body.find(candidate))
            .min()
            .unwrap_or(body.len());
        let slice = &body[..end];
        // Strip non-nested (...) parentheticals, collapse whitespace, drop space before : , .
        let mut stripped = String::with_capacity(slice.len());
        let chars: Vec<char> = slice.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '(' {
                if let Some(rel) = chars[i + 1..].iter().position(|&c| c == '(' || c == ')') {
                    if chars[i + 1 + rel] == ')' {
                        i = i + 1 + rel + 1;
                        continue;
                    }
                }
            }
            stripped.push(chars[i]);
            i += 1;
        }
        let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut out = String::with_capacity(collapsed.len());
        let out_chars: Vec<char> = collapsed.chars().collect();
        for (idx, &ch) in out_chars.iter().enumerate() {
            if ch == ' '
                && matches!(out_chars.get(idx + 1), Some(':' | ',' | '.'))
            {
                continue;
            }
            out.push(ch);
        }
        Some(out.trim().to_string())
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
