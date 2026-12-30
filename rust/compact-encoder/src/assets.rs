use open_optcg_engine::create_game::ResolvedDeck;
use open_optcg_engine::fx::{FxHashMap, FxHashSet};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckAsset {
    pub leader: String,
    pub cards: Vec<String>,
    pub seed_key: String,
    pub counts: FxHashMap<String, i32>,
}

impl DeckAsset {
    pub fn as_resolved(&self) -> ResolvedDeck {
        ResolvedDeck {
            leader: self.leader.clone(),
            cards: self.cards.clone(),
            seed_key: Some(self.seed_key.clone()),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DonCountReadersAsset {
    pub reactions: Vec<String>,
    pub ceilings: Vec<String>,
    pub ramps: FxHashMap<String, Option<i64>>,
    pub opponent: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DominanceAsset {
    pub on_opponent_attack_cards: Vec<String>,
    pub leader_watcher_cards: Vec<String>,
    pub self_when_rested_cards: Vec<String>,
    pub damage_replacement_cards: Vec<String>,
    pub don_count_readers: DonCountReadersAsset,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCompactAssets {
    pub compact_version: u32,
    pub card_rows: FxHashMap<String, i32>,
    pub leader_priors: FxHashMap<String, Vec<(String, f32)>>,
    pub decks: FxHashMap<String, DeckAsset>,
    pub training_deck_ids: Vec<String>,
    pub selectable_deck_ids: Vec<String>,
    pub dominance: DominanceAsset,
}

pub struct DonCountReaders {
    pub reactions: FxHashSet<String>,
    pub ceilings: FxHashSet<String>,
    pub ramps: FxHashMap<String, i64>,
    pub opponent: FxHashSet<String>,
}

pub struct DominanceSets {
    pub on_opponent_attack_cards: FxHashSet<String>,
    pub leader_watcher_cards: FxHashSet<String>,
    pub self_when_rested_cards: FxHashSet<String>,
    pub damage_replacement_cards: FxHashSet<String>,
    pub don_count_readers: DonCountReaders,
}

pub struct CompactAssets {
    pub compact_version: u32,
    pub card_rows: FxHashMap<String, i32>,
    pub leader_priors: FxHashMap<String, Vec<(String, f32)>>,
    pub decks: FxHashMap<String, DeckAsset>,
    pub training_deck_ids: Vec<String>,
    pub selectable_deck_ids: Vec<String>,
    pub dominance: DominanceSets,
}

impl CompactAssets {
    pub fn from_json_str(raw: &str) -> Result<Self, serde_json::Error> {
        let r: RawCompactAssets = serde_json::from_str(raw)?;
        let dom = r.dominance;
        let to_set = |v: Vec<String>| v.into_iter().collect::<FxHashSet<String>>();
        Ok(Self {
            compact_version: r.compact_version,
            card_rows: r.card_rows,
            leader_priors: r.leader_priors,
            decks: r.decks,
            training_deck_ids: r.training_deck_ids,
            selectable_deck_ids: r.selectable_deck_ids,
            dominance: DominanceSets {
                on_opponent_attack_cards: to_set(dom.on_opponent_attack_cards),
                leader_watcher_cards: to_set(dom.leader_watcher_cards),
                self_when_rested_cards: to_set(dom.self_when_rested_cards),
                damage_replacement_cards: to_set(dom.damage_replacement_cards),
                don_count_readers: DonCountReaders {
                    reactions: to_set(dom.don_count_readers.reactions),
                    ceilings: to_set(dom.don_count_readers.ceilings),
                    ramps: dom
                        .don_count_readers
                        .ramps
                        .into_iter()
                        .map(|(k, v)| (k, v.unwrap_or(1_000_000)))
                        .collect(),
                    opponent: to_set(dom.don_count_readers.opponent),
                },
            },
        })
    }

    #[inline]
    pub fn card_row(&self, card_number: &str) -> i32 {
        self.card_rows.get(card_number).copied().unwrap_or(-1)
    }

    pub fn deck_counts(&self, deck_id: &str) -> Option<&FxHashMap<String, i32>> {
        self.decks.get(deck_id).map(|d| &d.counts)
    }

    pub fn clone_with_card_rows(&self, card_rows: FxHashMap<String, i32>) -> Self {
        Self {
            compact_version: self.compact_version,
            card_rows,
            leader_priors: self.leader_priors.clone(),
            decks: FxHashMap::default(),
            training_deck_ids: Vec::new(),
            selectable_deck_ids: Vec::new(),
            dominance: DominanceSets {
                on_opponent_attack_cards: self.dominance.on_opponent_attack_cards.clone(),
                leader_watcher_cards: self.dominance.leader_watcher_cards.clone(),
                self_when_rested_cards: self.dominance.self_when_rested_cards.clone(),
                damage_replacement_cards: self.dominance.damage_replacement_cards.clone(),
                don_count_readers: DonCountReaders {
                    reactions: self.dominance.don_count_readers.reactions.clone(),
                    ceilings: self.dominance.don_count_readers.ceilings.clone(),
                    ramps: self.dominance.don_count_readers.ramps.clone(),
                    opponent: self.dominance.don_count_readers.opponent.clone(),
                },
            },
        }
    }
}
