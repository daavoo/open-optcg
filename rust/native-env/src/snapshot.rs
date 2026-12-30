use open_optcg_compact::history::history_facts;
use open_optcg_compact::{rich_legal_actions, CompactAssets};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::fx::{FxHashMap, FxHashSet};
use open_optcg_engine::invariants::assert_game_state_invariants;
use open_optcg_engine::mechanic_conditions::don_power_applies;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{
    ActiveAttack, BasePowerSetter, BoardCard, CardInstance, CostModifier, EventsActivatedOnTurn,
    GameState, NegatedEffectEntry, PendingEffect, Phase, PlayersPair, PowerModifier, StageCard,
    TurnPlayerCounter,
};
use open_optcg_engine::rng::{seed_rng, shuffle};
use open_optcg_engine::static_dsl::CardCategory;
use open_optcg_engine::static_eval::{cost_of, current_power};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub const SNAPSHOT_VERSION: u32 = 1;

const SEATS: [PlayerId; 2] = [PlayerId::P1, PlayerId::P2];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimCard {
    pub id: String,
    pub card_number: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimModifier {
    pub amount: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_scoped: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimBasePower {
    pub value: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at_turn: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimFieldCard {
    pub id: String,
    pub card_number: String,
    pub rested: bool,
    pub don: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power_modifiers: Option<Vec<SimModifier>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_power_overrides: Option<Vec<SimBasePower>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_modifiers: Option<Vec<SimModifier>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyword_expiries: Option<BTreeMap<String, u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub played_this_turn: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activated_this_turn: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_attack: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_attack_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_rest_until_turn: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_refresh: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cannot_block: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attacks_active: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effects_negated: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimStageCard {
    pub id: String,
    pub card_number: String,
    pub rested: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activated_this_turn: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SimHand {
    Cards(Vec<SimCard>),
    Count(usize),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceUpLifeEntry {
    pub index: usize,
    pub card: SimCard,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimDon {
    pub active: usize,
    pub rested: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimSide {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck_list: Option<Vec<String>>,
    pub leader: SimFieldCard,
    pub hand: SimHand,
    pub characters: Vec<SimFieldCard>,
    pub stage: Option<SimStageCard>,
    pub trash: Vec<SimCard>,
    pub life: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_up_life: Option<Vec<FaceUpLifeEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub known_deck_top: Option<SimCard>,
    pub deck_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck: Option<Vec<SimCard>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub life_cards: Option<Vec<SimCard>>,
    pub don: SimDon,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_play_negated: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand_trashed_this_turn: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character_koed_this_turn: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_event_cost_this_turn: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimBattle {
    pub attacker: String,
    pub target: String,
    pub attack_power: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counter_power: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SimStep {
    Mulligan,
    Main,
    Block(SimBattle),
    Counter(SimBattle),
    Trigger {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        card: Option<SimCard>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        battle: Option<SimBattle>,
    },
    Effect {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        battle: Option<SimBattle>,
        #[serde(default)]
        revealed: Vec<SimCard>,
        #[serde(
            default,
            rename = "sourceCard",
            skip_serializing_if = "Option::is_none"
        )]
        source_card: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableSnapshot {
    pub version: u32,
    pub turn: u32,
    pub turn_player: PlayerId,
    pub seat: PlayerId,
    pub step: SimStep,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first: Option<PlayerId>,
    pub players: PlayersPair<SimSide>,
}

pub struct ImportedPosition {
    pub state: GameState,
    pub starting: PlayerId,
    pub own_decks: [FxHashMap<String, i32>; 2],
}

fn normalize_card_number(raw: &str, db: &CardDb) -> Result<String, String> {
    let upper = raw.trim().to_ascii_uppercase();
    let code = upper.split('_').next().unwrap_or("");
    if !db.cards.contains_key(code) {
        return Err(format!("{raw} is not a card this engine knows"));
    }
    Ok(code.to_string())
}

fn normalize_side(side: &SimSide, db: &CardDb) -> Result<SimSide, String> {
    let norm_card = |c: &SimCard| -> Result<SimCard, String> {
        Ok(SimCard {
            id: c.id.clone(),
            card_number: normalize_card_number(&c.card_number, db)?,
        })
    };
    let norm_field = |f: &SimFieldCard| -> Result<SimFieldCard, String> {
        let mut out = f.clone();
        out.card_number = normalize_card_number(&f.card_number, db)?;
        Ok(out)
    };
    let deck_list = match side.deck_list {
        Some(ref list) => Some(
            list.iter()
                .map(|cn| normalize_card_number(cn, db))
                .collect::<Result<Vec<_>, _>>()?,
        ),
        None => None,
    };
    let hand = match side.hand {
        SimHand::Cards(ref cards) => {
            SimHand::Cards(cards.iter().map(norm_card).collect::<Result<Vec<_>, _>>()?)
        }
        SimHand::Count(n) => SimHand::Count(n),
    };
    let characters = side
        .characters
        .iter()
        .map(norm_field)
        .collect::<Result<Vec<_>, _>>()?;
    let stage = match side.stage {
        Some(ref st) => Some(SimStageCard {
            id: st.id.clone(),
            card_number: normalize_card_number(&st.card_number, db)?,
            rested: st.rested,
            activated_this_turn: st.activated_this_turn,
        }),
        None => None,
    };
    let trash = side
        .trash
        .iter()
        .map(norm_card)
        .collect::<Result<Vec<_>, _>>()?;
    let deck = match side.deck {
        Some(ref cards) => Some(cards.iter().map(norm_card).collect::<Result<Vec<_>, _>>()?),
        None => None,
    };
    let life_cards = match side.life_cards {
        Some(ref cards) => Some(cards.iter().map(norm_card).collect::<Result<Vec<_>, _>>()?),
        None => None,
    };
    let face_up_life = match side.face_up_life {
        Some(ref entries) => Some(
            entries
                .iter()
                .map(|e| {
                    Ok(FaceUpLifeEntry {
                        index: e.index,
                        card: norm_card(&e.card)?,
                    })
                })
                .collect::<Result<Vec<_>, String>>()?,
        ),
        None => None,
    };
    let known_deck_top = match side.known_deck_top {
        Some(ref c) => Some(norm_card(c)?),
        None => None,
    };
    Ok(SimSide {
        deck_list,
        leader: norm_field(&side.leader)?,
        hand,
        characters,
        stage,
        trash,
        life: side.life,
        face_up_life,
        known_deck_top,
        deck_count: side.deck_count,
        deck,
        life_cards,
        don: side.don.clone(),
        on_play_negated: side.on_play_negated,
        hand_trashed_this_turn: side.hand_trashed_this_turn,
        character_koed_this_turn: side.character_koed_this_turn,
        max_event_cost_this_turn: side.max_event_cost_this_turn,
    })
}

fn normalized_snapshot(snapshot: &TableSnapshot, db: &CardDb) -> Result<TableSnapshot, String> {
    let step = match &snapshot.step {
        SimStep::Mulligan => SimStep::Mulligan,
        SimStep::Main => SimStep::Main,
        SimStep::Block(b) => SimStep::Block(b.clone()),
        SimStep::Counter(b) => SimStep::Counter(b.clone()),
        SimStep::Trigger { card, battle } => SimStep::Trigger {
            card: match card {
                Some(c) => Some(SimCard {
                    id: c.id.clone(),
                    card_number: normalize_card_number(&c.card_number, db)?,
                }),
                None => None,
            },
            battle: battle.clone(),
        },
        SimStep::Effect {
            battle,
            revealed,
            source_card,
        } => {
            let norm_revealed = revealed
                .iter()
                .map(|c| {
                    Ok(SimCard {
                        id: c.id.clone(),
                        card_number: normalize_card_number(&c.card_number, db)?,
                    })
                })
                .collect::<Result<Vec<_>, String>>()?;
            let norm_source = source_card.as_deref().map(|s| {
                s.to_ascii_uppercase()
                    .split('_')
                    .next()
                    .unwrap_or("")
                    .to_string()
            });
            SimStep::Effect {
                battle: battle.clone(),
                revealed: norm_revealed,
                source_card: norm_source,
            }
        }
    };
    Ok(TableSnapshot {
        version: snapshot.version,
        turn: snapshot.turn,
        turn_player: snapshot.turn_player,
        seat: snapshot.seat,
        step,
        first: snapshot.first,
        players: PlayersPair {
            p1: normalize_side(&snapshot.players.p1, db)?,
            p2: normalize_side(&snapshot.players.p2, db)?,
        },
    })
}

fn synthetic_deck_for_leader(leader: &str, db: &CardDb) -> Vec<String> {
    let wanted_colors: FxHashSet<&str> = db
        .cards
        .get(leader)
        .map(|d| d.colors.iter().map(String::as_str).collect())
        .unwrap_or_default();
    let mut keys: Vec<&String> = db.cards.keys().collect();
    keys.sort();
    let mut color_matches = Vec::new();
    let mut fallback_chars = Vec::new();
    for key in keys {
        let def = &db.cards[key];
        if def.category != CardCategory::Character {
            continue;
        }
        if fallback_chars.len() < 20 {
            fallback_chars.push(def.card_number.clone());
        }
        if color_matches.len() < 20
            && def
                .colors
                .iter()
                .any(|c| wanted_colors.contains(c.as_str()))
        {
            color_matches.push(def.card_number.clone());
        }
        if color_matches.len() >= 20 && fallback_chars.len() >= 20 {
            break;
        }
    }
    let source = if color_matches.len() >= 13 {
        color_matches
    } else {
        fallback_chars
    };
    let mut out = Vec::with_capacity(50);
    for code in source {
        let mut added = 0usize;
        while out.len() < 50 && added < 4 {
            out.push(code.clone());
            added += 1;
        }
        if out.len() >= 50 {
            break;
        }
    }
    out
}

fn deck_list_for(side: &SimSide, db: &CardDb, assets: &CompactAssets) -> Vec<String> {
    if let Some(ref list) = side.deck_list {
        return list.clone();
    }
    let leader = &side.leader.card_number;
    for id in &assets.selectable_deck_ids {
        if let Some(deck) = assets.decks.get(id) {
            if deck.leader == *leader {
                return deck.cards.clone();
            }
        }
    }
    let mut ids: Vec<&String> = assets.decks.keys().collect();
    ids.sort();
    for id in ids {
        let deck = &assets.decks[id];
        if deck.leader == *leader {
            return deck.cards.clone();
        }
    }
    synthetic_deck_for_leader(leader, db)
}

fn count_cards_slice(cards: &[String]) -> FxHashMap<String, i32> {
    let mut counts: FxHashMap<String, i32> = FxHashMap::default();
    for c in cards {
        *counts.entry(c.clone()).or_insert(0) += 1;
    }
    counts
}

fn deck_counts_from_state(state: &GameState, pid: PlayerId) -> FxHashMap<String, i32> {
    let player = state.players.get(pid);
    let mut counts: FxHashMap<String, i32> = FxHashMap::default();
    let mut add = |cn: &str| {
        *counts.entry(cn.to_string()).or_insert(0) += 1;
    };
    for c in &player.deck {
        add(&c.card_number);
    }
    for c in &player.hand {
        add(&c.card_number);
    }
    for c in &player.life {
        add(&c.card_number);
    }
    for c in &player.board {
        add(&c.card_number);
    }
    if let Some(ref st) = player.stage {
        add(&st.card_number);
    }
    for c in &player.trash {
        add(&c.card_number);
    }
    let mut pending = state.pending_effect.as_ref();
    while let Some(cur) = pending {
        match cur {
            PendingEffect::CharacterAreaReplacement {
                player_id, card, ..
            } if *player_id == pid => {
                add(&card.card_number);
                pending = None;
            }
            PendingEffect::ReturnDon { displaced, .. } => {
                pending = displaced.as_deref();
            }
            _ => pending = None,
        }
    }
    if let Some(ref trig) = state.pending_trigger {
        if trig.player_id == pid {
            add(&trig.card.card_number);
        }
    }
    counts
}

struct CardPool {
    player: PlayerId,
    remaining: Vec<String>,
    next: usize,
}

impl CardPool {
    fn new(player: PlayerId, list: &[String]) -> Self {
        Self {
            player,
            remaining: list.to_vec(),
            next: 1,
        }
    }

    fn named(&mut self, card_number: &str) -> CardInstance {
        if let Some(pos) = self.remaining.iter().position(|c| c == card_number) {
            self.remaining.remove(pos);
        }
        self.instance(card_number.to_string())
    }

    fn hidden(&mut self, count: usize) -> Vec<CardInstance> {
        let take = count.min(self.remaining.len());
        let drained: Vec<String> = self.remaining.drain(..take).collect();
        drained.into_iter().map(|c| self.instance(c)).collect()
    }

    fn rest(&mut self) -> Vec<CardInstance> {
        let len = self.remaining.len();
        self.hidden(len)
    }

    fn instance(&mut self, card_number: String) -> CardInstance {
        let id = format!("{}-card-{}", self.player.as_str(), self.next);
        self.next += 1;
        CardInstance {
            instance_id: id,
            card_number,
            face_up: None,
        }
    }
}

fn map_turn(base_turn: u32, turn_offset: i64, t: Option<u32>) -> u32 {
    match t {
        None => base_turn,
        Some(v) => {
            let shifted = (v as i64) + turn_offset;
            shifted.max(base_turn as i64) as u32
        }
    }
}

fn has_keyword_name(keywords: &FxHashSet<&str>, name: &str) -> bool {
    keywords.contains(name)
}

fn keyword_expiry(
    expiries: Option<&BTreeMap<String, u32>>,
    name: &str,
    base_turn: u32,
    turn_offset: i64,
) -> u32 {
    map_turn(
        base_turn,
        turn_offset,
        expiries.and_then(|m| m.get(name)).copied(),
    )
}

#[allow(clippy::too_many_arguments)]
fn place_side(
    state: &mut GameState,
    player: PlayerId,
    side: &SimSide,
    list: &[String],
    sim_ids: &mut FxHashMap<String, String>,
    mulligan: bool,
    viewer_seat: PlayerId,
    turn_offset: i64,
    pending_trigger_card: Option<&SimCard>,
) -> Option<CardInstance> {
    let base_turn = state.turn;
    let turn_player_id = state.turn_player_id;
    let mut pool = CardPool::new(player, list);
    let named = |pool: &mut CardPool,
                 sim_ids: &mut FxHashMap<String, String>,
                 id: &str,
                 card_number: &str| {
        let inst = pool.named(card_number);
        sim_ids.insert(inst.instance_id.clone(), id.to_string());
        inst
    };
    let trigger_instance =
        pending_trigger_card.map(|c| named(&mut pool, sim_ids, &c.id, &c.card_number));

    let mut don: Vec<String> = Vec::new();
    {
        let target = state.players.get(player);
        don.extend(target.don_deck.iter().cloned());
        don.extend(target.active_don.iter().cloned());
        don.extend(target.rested_don.iter().cloned());
        don.extend(target.leader_attached_don.iter().cloned());
        for card in &target.board {
            if let Some(ref attached) = card.attached_don {
                don.extend(attached.iter().cloned());
            }
        }
    }
    let mut take_don = |count: usize| -> Vec<String> {
        let take = count.min(don.len());
        don.drain(..take).collect()
    };

    let mut negated_to_push: Vec<NegatedEffectEntry> = Vec::new();
    let board: Vec<BoardCard> = side
        .characters
        .iter()
        .map(|card| {
            let inst = named(&mut pool, sim_ids, &card.id, &card.card_number);
            if card.effects_negated == Some(true) {
                negated_to_push.push(NegatedEffectEntry {
                    instance_id: inst.instance_id.clone(),
                    expires_at_turn: base_turn,
                });
            }
            let kw: FxHashSet<&str> = card
                .keywords
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(String::as_str)
                .collect();
            let expiries = card.keyword_expiries.as_ref();
            let power_modifiers =
                card.power_modifiers
                    .as_ref()
                    .filter(|v| !v.is_empty())
                    .map(|mods| {
                        mods.iter()
                            .map(|m| PowerModifier {
                                amount: m.amount,
                                expires_at_turn: map_turn(
                                    base_turn,
                                    turn_offset,
                                    m.expires_at_turn,
                                ),
                                source_card_number: None,
                                source_instance_id: None,
                                battle_scoped: if m.battle_scoped == Some(true) {
                                    Some(true)
                                } else {
                                    None
                                },
                            })
                            .collect()
                    });
            let base_power_overrides = card
                .base_power_overrides
                .as_ref()
                .filter(|v| !v.is_empty())
                .map(|entries| {
                    entries
                        .iter()
                        .map(|e| BasePowerSetter {
                            value: e.value,
                            expires_at_turn: map_turn(base_turn, turn_offset, e.expires_at_turn),
                            battle_scoped: None,
                        })
                        .collect()
                });
            let cost_modifiers =
                card.cost_modifiers
                    .as_ref()
                    .filter(|v| !v.is_empty())
                    .map(|mods| {
                        mods.iter()
                            .map(|m| CostModifier {
                                amount: m.amount,
                                expires_at_turn: map_turn(
                                    base_turn,
                                    turn_offset,
                                    m.expires_at_turn,
                                ),
                            })
                            .collect()
                    });
            let cannot_attack_until_turn = if let Some(t) = card.cannot_attack_until_turn {
                Some(map_turn(base_turn, turn_offset, Some(t)))
            } else if card.cannot_attack == Some(true) {
                Some(base_turn)
            } else {
                None
            };
            let cannot_rest_until_turn = card
                .cannot_rest_until_turn
                .map(|t| map_turn(base_turn, turn_offset, Some(t)));
            let cannot_refresh_until_turn = if card.cannot_refresh == Some(true) {
                Some(base_turn + 2)
            } else {
                None
            };
            let blocker_disabled_until_turn = if card.cannot_block == Some(true) {
                Some(base_turn)
            } else {
                None
            };
            let attacks_active_until_turn = if card.attacks_active == Some(true) {
                Some(base_turn)
            } else {
                None
            };
            BoardCard {
                instance_id: inst.instance_id,
                card_number: inst.card_number,
                face_up: inst.face_up,
                rested: card.rested,
                played_turn: Some(if card.played_this_turn == Some(true) {
                    base_turn
                } else {
                    base_turn.saturating_sub(1)
                }),
                attached_don: Some(take_don(card.don)),
                power_modifiers,
                cost_modifiers,
                cannot_rest_until_turn,
                cannot_rest_source_card_number: None,
                cannot_refresh_until_turn,
                cannot_attack_until_turn,
                attack_tax_until_turn: None,
                attack_tax_hand_cards: None,
                attack_tax_source_card_number: None,
                cannot_attack_source_card_number: None,
                blocker_until_turn: has_keyword_name(&kw, "Blocker")
                    .then(|| keyword_expiry(expiries, "Blocker", base_turn, turn_offset)),
                unblockable_until_turn: has_keyword_name(&kw, "Unblockable")
                    .then(|| keyword_expiry(expiries, "Unblockable", base_turn, turn_offset)),
                rush_until_turn: has_keyword_name(&kw, "Rush")
                    .then(|| keyword_expiry(expiries, "Rush", base_turn, turn_offset)),
                banish_until_turn: has_keyword_name(&kw, "Banish")
                    .then(|| keyword_expiry(expiries, "Banish", base_turn, turn_offset)),
                attacks_active_until_turn,
                ko_immune_to_opponent_effects_until_turn: None,
                ko_immune_to_effects_until_turn: None,
                base_power_overrides,
                battle_ko_immune_until_turn: None,
                blocker_disabled_until_turn,
                double_attack_until_turn: has_keyword_name(&kw, "Double Attack")
                    .then(|| keyword_expiry(expiries, "Double Attack", base_turn, turn_offset)),
                rush_character_until_turn: has_keyword_name(&kw, "Rush: Character")
                    .then(|| keyword_expiry(expiries, "Rush: Character", base_turn, turn_offset)),
                granted_attributes: None,
                remembered_target: None,
            }
        })
        .collect();

    if !negated_to_push.is_empty() {
        state
            .negated_effects
            .get_or_insert_with(Vec::new)
            .extend(negated_to_push);
    }

    let stage = side.stage.as_ref().map(|st| {
        let inst = named(&mut pool, sim_ids, &st.id, &st.card_number);
        StageCard {
            instance_id: inst.instance_id,
            card_number: inst.card_number,
            face_up: inst.face_up,
            rested: st.rested,
        }
    });
    let trash: Vec<CardInstance> = side
        .trash
        .iter()
        .map(|c| named(&mut pool, sim_ids, &c.id, &c.card_number))
        .collect();
    let hand: Vec<CardInstance> = match &side.hand {
        SimHand::Cards(cards) => cards
            .iter()
            .map(|c| named(&mut pool, sim_ids, &c.id, &c.card_number))
            .collect(),
        SimHand::Count(n) => pool.hidden(*n),
    };
    let mut face_up_by_index: FxHashMap<usize, CardInstance> = FxHashMap::default();
    for entry in side.face_up_life.as_deref().unwrap_or(&[]) {
        if entry.index < side.life {
            let mut inst = named(&mut pool, sim_ids, &entry.card.id, &entry.card.card_number);
            inst.face_up = Some(true);
            face_up_by_index.insert(entry.index, inst);
        }
    }
    let deck_top: Option<CardInstance> = if side.deck.is_none() && side.deck_count > 0 {
        side.known_deck_top
            .as_ref()
            .map(|c| named(&mut pool, sim_ids, &c.id, &c.card_number))
    } else {
        None
    };
    let life: Vec<CardInstance> = if let Some(ref life_cards) = side.life_cards {
        life_cards
            .iter()
            .map(|c| named(&mut pool, sim_ids, &c.id, &c.card_number))
            .collect()
    } else {
        let mut out = Vec::with_capacity(side.life);
        for idx in 0..side.life {
            if let Some(revealed) = face_up_by_index.remove(&idx) {
                out.push(revealed);
            } else if let Some(c) = pool.hidden(1).into_iter().next() {
                out.push(c);
            }
        }
        out
    };
    let deck: Vec<CardInstance> = if let Some(ref deck_cards) = side.deck {
        deck_cards
            .iter()
            .map(|c| named(&mut pool, sim_ids, &c.id, &c.card_number))
            .collect()
    } else if let Some(ref top) = deck_top {
        let mut out = Vec::with_capacity(side.deck_count);
        out.push(top.clone());
        let rem = pool.rest();
        let take = side.deck_count.saturating_sub(1).min(rem.len());
        out.extend(rem.into_iter().take(take));
        out
    } else {
        let rem = pool.rest();
        let take = side.deck_count.min(rem.len());
        rem.into_iter().take(take).collect()
    };

    let preplaced = usize::from(mulligan || (base_turn == 1 && player != turn_player_id));
    let leader_attached_don = take_don(side.leader.don);
    let active_don = take_don(side.don.active + preplaced);
    let rested_don = take_don(side.don.rested);
    let don_deck = don;

    let leader_kw: FxHashSet<&str> = side
        .leader
        .keywords
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(String::as_str)
        .collect();
    sim_ids.insert(
        format!("{}-leader", player.as_str()),
        side.leader.id.clone(),
    );

    let target = state.players.get_mut(player);
    target.leader_card_number = side.leader.card_number.clone();
    target.leader_rested = side.leader.rested;
    target.leader_attached_don = leader_attached_don;
    target.leader_power_modifiers = side
        .leader
        .power_modifiers
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|m| PowerModifier {
            amount: m.amount,
            expires_at_turn: map_turn(base_turn, turn_offset, m.expires_at_turn),
            source_card_number: None,
            source_instance_id: None,
            battle_scoped: if m.battle_scoped == Some(true) {
                Some(true)
            } else {
                None
            },
        })
        .collect();
    if let Some(ref overrides) = side.leader.base_power_overrides {
        if !overrides.is_empty() {
            target.leader_base_powers = Some(
                overrides
                    .iter()
                    .map(|e| BasePowerSetter {
                        value: e.value,
                        expires_at_turn: map_turn(base_turn, turn_offset, e.expires_at_turn),
                        battle_scoped: None,
                    })
                    .collect(),
            );
        }
    }
    if let Some(t) = side.leader.cannot_attack_until_turn {
        target.leader_cannot_attack_until_turn = Some(map_turn(base_turn, turn_offset, Some(t)));
    } else if side.leader.cannot_attack == Some(true) {
        target.leader_cannot_attack_until_turn = Some(base_turn);
    }
    if side.leader.cannot_refresh == Some(true) {
        target.leader_cannot_refresh_until_turn = Some(base_turn + 2);
    }
    if side.leader.attacks_active == Some(true) {
        target.leader_attacks_active_until_turn = Some(base_turn);
    }
    if has_keyword_name(&leader_kw, "Blocker") {
        target.leader_blocker_until_turn = Some(base_turn);
    }
    if has_keyword_name(&leader_kw, "Double Attack") {
        target.leader_double_attack_until_turn = Some(base_turn);
    }
    if has_keyword_name(&leader_kw, "Banish") {
        target.leader_banish_until_turn = Some(base_turn);
    }
    if has_keyword_name(&leader_kw, "Unblockable") {
        target.leader_unblockable_until_turn = Some(base_turn);
    }
    if side.on_play_negated == Some(true) {
        target.on_play_negated_until_turn = Some(base_turn);
    }
    target.board = board;
    target.stage = stage;
    target.trash = trash;
    target.hand = hand;
    target.life = life;
    target.deck = deck;
    target.active_don = active_don;
    target.rested_don = rested_don;
    target.don_deck = don_deck;

    if let Some(top) = deck_top {
        let viewer = state.players.get_mut(viewer_seat);
        if viewer_seat == player {
            viewer.known_own_deck_top = Some(top);
        } else {
            viewer.known_opponent_deck_top = Some(top);
        }
    }

    trigger_instance
}

fn set_counter_slot(slot: &mut Option<TurnPlayerCounter>, player: PlayerId, val: i64) {
    let entry = slot.get_or_insert(TurnPlayerCounter { p1: None, p2: None });
    match player {
        PlayerId::P1 => entry.p1 = Some(val),
        PlayerId::P2 => entry.p2 = Some(val),
    }
}

fn carry_turn_history(state: &mut GameState, player: PlayerId, side: &SimSide) {
    let turn = state.turn;
    if side.hand_trashed_this_turn == Some(true) {
        set_counter_slot(
            &mut state.hand_trashed_by_effect_on_turn,
            player,
            turn as i64,
        );
    }
    if side.character_koed_this_turn == Some(true) {
        set_counter_slot(&mut state.character_koed_on_turn, player, turn as i64);
    }
    if let Some(cost) = side.max_event_cost_this_turn {
        if cost > 0 {
            let entry = state
                .events_activated_on_turn
                .get_or_insert(EventsActivatedOnTurn {
                    turn,
                    p1: None,
                    p2: None,
                });
            entry.turn = turn;
            match player {
                PlayerId::P1 => entry.p1 = Some(cost),
                PlayerId::P2 => entry.p2 = Some(cost),
            }
        }
    }
}

fn carry_activations(
    state: &mut GameState,
    player: PlayerId,
    side: &SimSide,
    sim_ids: &FxHashMap<String, String>,
) {
    let engine_id_of: FxHashMap<&str, &str> = sim_ids
        .iter()
        .map(|(engine_id, sim_id)| (sim_id.as_str(), engine_id.as_str()))
        .collect();
    let turn = state.turn;
    let p_str = player.as_str();
    let mut check = |sim_id: &str, activated: Option<bool>| {
        if activated != Some(true) {
            return;
        }
        if let Some(&engine_id) = engine_id_of.get(sim_id) {
            state
                .once_per_turn
                .push(format!("{turn}:{p_str}:{engine_id}:activate-main"));
            state
                .once_per_turn
                .push(format!("{turn}:{p_str}:{engine_id}:on-opponent-attack"));
            state
                .once_per_turn
                .push(format!("{turn}:{p_str}:{engine_id}:leader-watcher"));
        }
    };
    check(&side.leader.id, side.leader.activated_this_turn);
    for ch in &side.characters {
        check(&ch.id, ch.activated_this_turn);
    }
    if let Some(ref st) = side.stage {
        check(&st.id, st.activated_this_turn);
    }
}

fn carry_cost(
    state: &mut GameState,
    player: PlayerId,
    side: &SimSide,
    sim_ids: &FxHashMap<String, String>,
    db: &CardDb,
) {
    let engine_id_of: FxHashMap<&str, &str> = sim_ids
        .iter()
        .map(|(engine_id, sim_id)| (sim_id.as_str(), engine_id.as_str()))
        .collect();
    let turn = state.turn;
    for card in &side.characters {
        let Some(target_cost) = card.cost else {
            continue;
        };
        let Some(&instance_id) = engine_id_of.get(card.id.as_str()) else {
            continue;
        };
        let Some(pos) = state
            .players
            .get(player)
            .board
            .iter()
            .position(|b| b.instance_id == instance_id)
        else {
            continue;
        };
        let cur_cost = {
            let bc = &state.players.get(player).board[pos];
            let ci = CardInstance {
                instance_id: bc.instance_id.clone(),
                card_number: bc.card_number.clone(),
                face_up: bc.face_up,
            };
            cost_of(state, player, &ci, Some(bc), db)
        };
        let diff = target_cost - cur_cost;
        if diff == 0 {
            continue;
        }
        let bc = &mut state.players.get_mut(player).board[pos];
        bc.cost_modifiers
            .get_or_insert_with(Vec::new)
            .push(CostModifier {
                amount: diff,
                expires_at_turn: turn,
            });
    }
}

fn carry_power(
    state: &mut GameState,
    player: PlayerId,
    side: &SimSide,
    sim_ids: &FxHashMap<String, String>,
    db: &CardDb,
) {
    let engine_id_of: FxHashMap<&str, &str> = sim_ids
        .iter()
        .map(|(engine_id, sim_id)| (sim_id.as_str(), engine_id.as_str()))
        .collect();
    let turn = state.turn;
    let leader_id = format!("{}-leader", player.as_str());
    let mut fields: Vec<(&str, Option<i64>)> = Vec::with_capacity(1 + side.characters.len());
    fields.push((side.leader.id.as_str(), side.leader.power));
    for ch in &side.characters {
        fields.push((ch.id.as_str(), ch.power));
    }
    for (sim_id, target_power_opt) in fields {
        let Some(target_power) = target_power_opt else {
            continue;
        };
        let Some(&instance_id) = engine_id_of.get(sim_id) else {
            continue;
        };
        let include_don = don_power_applies(state, player);
        let cur = current_power(state, player, instance_id, include_don, db);
        let diff = target_power - cur;
        if diff == 0 {
            continue;
        }
        let modifier = PowerModifier {
            amount: diff,
            expires_at_turn: turn,
            source_card_number: None,
            source_instance_id: None,
            battle_scoped: None,
        };
        if instance_id == leader_id {
            state
                .players
                .get_mut(player)
                .leader_power_modifiers
                .push(modifier);
        } else if let Some(bc) = state
            .players
            .get_mut(player)
            .board
            .iter_mut()
            .find(|c| c.instance_id == instance_id)
        {
            bc.power_modifiers
                .get_or_insert_with(Vec::new)
                .push(modifier);
        }
    }
}

fn advance_to(
    state: &mut GameState,
    turn: u32,
    turn_player: PlayerId,
    db: &CardDb,
) -> Result<(), String> {
    let mut guard = 0u32;
    while state.turn < turn || state.active_player != turn_player {
        if guard > 4 * turn + 8 {
            return Err(format!("could not reach turn {turn}"));
        }
        guard += 1;
        let active = state.active_player;
        let legal = rich_legal_actions(state, active, db);
        let picked = legal
            .iter()
            .find(|a| {
                matches!(
                    a,
                    open_optcg_compact::types::RichLegalAction::Pass { .. }
                        | open_optcg_compact::types::RichLegalAction::MulliganDecision {
                            keep: true,
                            ..
                        }
                )
            })
            .ok_or_else(|| format!("no pass on the way to turn {turn}"))?;
        let aid = picked.action_id().to_string();
        apply_action_id(state, db, &aid).map_err(|e| format!("advance_to error: {e:?}"))?;
    }
    Ok(())
}

pub fn import_position(
    raw_snapshot: &TableSnapshot,
    db: &CardDb,
    assets: &CompactAssets,
) -> Result<ImportedPosition, String> {
    let snapshot = normalized_snapshot(raw_snapshot, db)?;
    let list_p1 = deck_list_for(&snapshot.players.p1, db, assets);
    let list_p2 = deck_list_for(&snapshot.players.p2, db, assets);
    let res_p1 = ResolvedDeck {
        leader: snapshot.players.p1.leader.card_number.clone(),
        cards: list_p1.clone(),
        seed_key: None,
    };
    let res_p2 = ResolvedDeck {
        leader: snapshot.players.p2.leader.card_number.clone(),
        cards: list_p2.clone(),
        seed_key: None,
    };
    let starting_player = snapshot.first.unwrap_or_else(|| {
        if snapshot.turn % 2 == 1 {
            snapshot.turn_player
        } else {
            snapshot.turn_player.opponent()
        }
    });
    let mut state = create_game_with_db(
        db,
        &CreateGameInput {
            game_id: "optcgsim",
            p1: &res_p1,
            p2: &res_p2,
            seed: "optcgsim",
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(starting_player),
            time_limit: None,
            recorded_shuffles: None,
        },
    );
    let is_mulligan = matches!(snapshot.step, SimStep::Mulligan);
    if !is_mulligan {
        advance_to(&mut state, snapshot.turn, snapshot.turn_player, db)?;
    }

    let mut sim_ids: FxHashMap<String, String> = FxHashMap::default();
    let trigger_card_spec: Option<&SimCard> = match &snapshot.step {
        SimStep::Trigger { card, .. } => card.as_ref(),
        _ => None,
    };
    let mut trigger_card: Option<CardInstance> = None;
    let turn_offset = (state.turn as i64) - (snapshot.turn as i64);

    for player in SEATS {
        let side = snapshot.players.get(player);
        let list = if player == PlayerId::P1 {
            &list_p1
        } else {
            &list_p2
        };
        let trig_for_seat = if player == snapshot.seat {
            trigger_card_spec
        } else {
            None
        };
        let placed = place_side(
            &mut state,
            player,
            side,
            list,
            &mut sim_ids,
            is_mulligan,
            snapshot.seat,
            turn_offset,
            trig_for_seat,
        );
        if placed.is_some() {
            trigger_card = placed;
        }
    }

    state.pending_effect = None;
    state.pending_trigger = None;
    state.active_attack = None;
    state.turn_player_id = snapshot.turn_player;

    let mut active_battle_spec: Option<SimBattle> = None;
    let mut set_battle = |state: &mut GameState, battle: &SimBattle| -> Result<(), String> {
        let find_engine_id = |sim_id: &str| -> Result<String, String> {
            sim_ids
                .iter()
                .find(|(_, sim)| sim.as_str() == sim_id)
                .map(|(engine_id, _)| engine_id.clone())
                .ok_or_else(|| format!("the attack names {sim_id}, which is not on the table"))
        };
        let attacker = find_engine_id(&battle.attacker)?;
        let target = find_engine_id(&battle.target)?;
        let attacker_player = snapshot.turn_player;
        active_battle_spec = Some(battle.clone());
        state.active_attack = Some(ActiveAttack {
            attacker_player_id: attacker_player,
            defender_player_id: attacker_player.opponent(),
            attacker_instance_id: attacker,
            target_instance_id: target,
            battle_attack_bonus: 0,
            counter_power: battle.counter_power.unwrap_or(0),
            blockers_disabled: None,
            defender_leader_don_at_declaration: None,
            ko_replacement_offered: None,
            damage_replacement_offered: None,
            on_opponent_attack_offered: None,
            on_opponent_attack_pending: None,
            leader_watcher_offered: None,
            leader_watcher_pending: None,
        });
        Ok(())
    };

    match &snapshot.step {
        SimStep::Mulligan => {
            if state.active_player != snapshot.seat {
                let active = state.active_player;
                let legal = rich_legal_actions(&mut state, active, db);
                if let Some(keep) = legal.iter().find(|a| {
                    matches!(
                        a,
                        open_optcg_compact::types::RichLegalAction::MulliganDecision {
                            keep: true,
                            ..
                        }
                    )
                }) {
                    let aid = keep.action_id().to_string();
                    let _ = apply_action_id(&mut state, db, &aid);
                }
            }
        }
        SimStep::Trigger { battle, .. } if trigger_card.is_some() => {
            if let Some(ref b) = battle {
                set_battle(&mut state, b)?;
            }
            state.phase = Phase::Trigger;
            state.active_player = snapshot.seat;
            state.pending_trigger = Some(open_optcg_engine::model::PendingTrigger {
                player_id: snapshot.seat,
                card: trigger_card.unwrap(),
                resume: if battle.is_none() {
                    Some(open_optcg_engine::model::PendingEffectResume {
                        phase: Phase::Main,
                        player_id: snapshot.turn_player,
                    })
                } else {
                    None
                },
                from_effect: None,
            });
        }
        SimStep::Main | SimStep::Trigger { .. } => {
            state.phase = Phase::Main;
            state.active_player = snapshot.turn_player;
        }
        SimStep::Effect { battle, .. } => {
            if let Some(ref b) = battle {
                if snapshot.turn_player != snapshot.seat {
                    set_battle(&mut state, b)?;
                    state.phase = Phase::Block;
                    state.active_player = snapshot.seat;
                } else {
                    state.phase = Phase::Main;
                    state.active_player = snapshot.turn_player;
                }
            } else {
                state.phase = Phase::Main;
                state.active_player = snapshot.turn_player;
            }
        }
        SimStep::Block(b) => {
            state.phase = Phase::Block;
            state.active_player = snapshot.turn_player.opponent();
            set_battle(&mut state, b)?;
        }
        SimStep::Counter(b) => {
            state.phase = Phase::Counter;
            state.active_player = snapshot.turn_player.opponent();
            set_battle(&mut state, b)?;
        }
    }

    for player in SEATS {
        let side = snapshot.players.get(player);
        carry_turn_history(&mut state, player, side);
        carry_activations(&mut state, player, side, &sim_ids);
        carry_cost(&mut state, player, side, &sim_ids, db);
    }
    for player in [snapshot.turn_player.opponent(), snapshot.turn_player] {
        carry_power(
            &mut state,
            player,
            snapshot.players.get(player),
            &sim_ids,
            db,
        );
    }
    if let (Some(ref mut atk), Some(ref battle_spec)) =
        (&mut state.active_attack, &active_battle_spec)
    {
        let attacker_player = atk.attacker_player_id;
        let attacker_id = atk.attacker_instance_id.clone();
        let board_power = current_power(&state, attacker_player, &attacker_id, true, db);
        if let Some(ref mut a) = state.active_attack {
            a.battle_attack_bonus = battle_spec.attack_power - board_power;
        }
    }

    assert_game_state_invariants(&state, false, true, db).map_err(|e| e.to_string())?;

    let own_decks = [
        snapshot
            .players
            .p1
            .deck_list
            .as_deref()
            .filter(|l| !l.is_empty())
            .map(count_cards_slice)
            .unwrap_or_else(|| deck_counts_from_state(&state, PlayerId::P1)),
        snapshot
            .players
            .p2
            .deck_list
            .as_deref()
            .filter(|l| !l.is_empty())
            .map(count_cards_slice)
            .unwrap_or_else(|| deck_counts_from_state(&state, PlayerId::P2)),
    ];

    Ok(ImportedPosition {
        state,
        starting: starting_player,
        own_decks,
    })
}

fn collect_json_strings(value: &Value, out: &mut FxHashSet<String>) {
    match value {
        Value::String(s) => {
            out.insert(s.clone());
        }
        Value::Array(arr) => {
            for item in arr {
                collect_json_strings(item, out);
            }
        }
        Value::Object(map) => {
            for v in map.values() {
                collect_json_strings(v, out);
            }
        }
        _ => {}
    }
}

pub fn determinize_snapshot_state(
    state: &mut GameState,
    seed: &str,
    db: &CardDb,
) -> Result<(), String> {
    let viewer = state.active_player;
    let opp = viewer.opponent();
    let legal = rich_legal_actions(state, viewer, db);

    let mut pinned: FxHashSet<String> = FxHashSet::default();
    if let Some(ref pe) = state.pending_effect {
        if let Ok(v) = serde_json::to_value(pe) {
            collect_json_strings(&v, &mut pinned);
        }
    }
    if let Some(ref pt) = state.pending_trigger {
        if let Ok(v) = serde_json::to_value(pt) {
            collect_json_strings(&v, &mut pinned);
        }
    }
    for act in &legal {
        for part in act.action_id().split(':') {
            pinned.insert(part.to_string());
        }
        pinned.insert(act.action_id().to_string());
    }
    {
        let me = state.players.get(viewer);
        if let Some(ref top) = me.known_own_deck_top {
            pinned.insert(top.instance_id.clone());
        }
        if let Some(ref top) = me.known_opponent_deck_top {
            pinned.insert(top.instance_id.clone());
        }
    }

    let mut rng = seed_rng(seed);

    // Shuffle viewer's unpinned deck + face-down life together
    {
        let me = state.players.get_mut(viewer);
        let mut deck_idx = Vec::new();
        let mut life_idx = Vec::new();
        let mut pool = Vec::new();
        for (i, c) in me.deck.iter().enumerate() {
            if !pinned.contains(&c.instance_id) {
                deck_idx.push(i);
                pool.push(CardInstance {
                    instance_id: c.instance_id.clone(),
                    card_number: c.card_number.clone(),
                    face_up: None,
                });
            }
        }
        for (i, c) in me.life.iter().enumerate() {
            if c.face_up != Some(true) && !pinned.contains(&c.instance_id) {
                life_idx.push(i);
                pool.push(CardInstance {
                    instance_id: c.instance_id.clone(),
                    card_number: c.card_number.clone(),
                    face_up: None,
                });
            }
        }
        let (shuffled, next_r) = shuffle(&pool, rng);
        rng = next_r;
        let mut cursor = 0usize;
        for i in deck_idx {
            me.deck[i] = shuffled[cursor].clone();
            cursor += 1;
        }
        for i in life_idx {
            me.life[i] = shuffled[cursor].clone();
            cursor += 1;
        }
    }

    // Pin known opponent hand cards from public history, then shuffle remaining opp hand + deck + face-down life
    let known_opp_hand = history_facts(&state.history, viewer).known;
    {
        let them = state.players.get_mut(opp);
        let mut pinned_opp_hand_idx: FxHashSet<usize> = FxHashSet::default();
        for cn in &known_opp_hand {
            if let Some(pos) = them.hand.iter().enumerate().position(|(idx, c)| {
                !pinned_opp_hand_idx.contains(&idx)
                    && !pinned.contains(&c.instance_id)
                    && c.card_number == *cn
            }) {
                pinned_opp_hand_idx.insert(pos);
            }
        }

        let mut hand_idx = Vec::new();
        let mut deck_idx = Vec::new();
        let mut life_idx = Vec::new();
        let mut pool = Vec::new();

        for (i, c) in them.hand.iter().enumerate() {
            if !pinned_opp_hand_idx.contains(&i) && !pinned.contains(&c.instance_id) {
                hand_idx.push(i);
                pool.push(CardInstance {
                    instance_id: c.instance_id.clone(),
                    card_number: c.card_number.clone(),
                    face_up: None,
                });
            }
        }
        for (i, c) in them.deck.iter().enumerate() {
            if !pinned.contains(&c.instance_id) {
                deck_idx.push(i);
                pool.push(CardInstance {
                    instance_id: c.instance_id.clone(),
                    card_number: c.card_number.clone(),
                    face_up: None,
                });
            }
        }
        for (i, c) in them.life.iter().enumerate() {
            if c.face_up != Some(true) && !pinned.contains(&c.instance_id) {
                life_idx.push(i);
                pool.push(CardInstance {
                    instance_id: c.instance_id.clone(),
                    card_number: c.card_number.clone(),
                    face_up: None,
                });
            }
        }
        let (shuffled, next_r) = shuffle(&pool, rng);
        rng = next_r;
        let mut cursor = 0usize;
        for i in hand_idx {
            them.hand[i] = shuffled[cursor].clone();
            cursor += 1;
        }
        for i in deck_idx {
            them.deck[i] = shuffled[cursor].clone();
            cursor += 1;
        }
        for i in life_idx {
            them.life[i] = shuffled[cursor].clone();
            cursor += 1;
        }
        them.known_own_deck_top = None;
        them.known_opponent_deck_top = None;
    }

    state.rng_state = rng;
    assert_game_state_invariants(state, true, true, db).map_err(|e| e.to_string())?;
    Ok(())
}

fn counts_to_list(counts: &FxHashMap<String, i32>) -> Vec<String> {
    let mut keys: Vec<&String> = counts.keys().collect();
    keys.sort();
    let mut out = Vec::new();
    for k in keys {
        let n = counts[k].max(0) as usize;
        for _ in 0..n {
            out.push(k.clone());
        }
    }
    out
}

fn export_side(
    state: &GameState,
    player: PlayerId,
    own_counts: &FxHashMap<String, i32>,
    db: &CardDb,
) -> SimSide {
    let p = state.players.get(player);
    let turn = state.turn;
    let p_str = player.as_str();
    let don_active = don_power_applies(state, player);
    let list = counts_to_list(own_counts);

    let mut leader_keywords = Vec::new();
    if p.leader_blocker_until_turn.unwrap_or(0) >= turn {
        leader_keywords.push("Blocker".to_string());
    }
    if p.leader_double_attack_until_turn.unwrap_or(0) >= turn {
        leader_keywords.push("Double Attack".to_string());
    }
    if p.leader_banish_until_turn.unwrap_or(0) >= turn {
        leader_keywords.push("Banish".to_string());
    }
    if p.leader_unblockable_until_turn.unwrap_or(0) >= turn {
        leader_keywords.push("Unblockable".to_string());
    }

    let leader_id = format!("{p_str}-leader");
    let leader_prefix = format!("{turn}:{p_str}:{leader_id}:");
    let enel_key = format!("{turn}:{p_str}:enel-leader");
    let leader_activated = state.once_per_turn.iter().any(|k| {
        k.starts_with(&leader_prefix) || (p.leader_card_number == "OP15-058" && k == &enel_key)
    });

    let leader_power_mods: Vec<SimModifier> = p
        .leader_power_modifiers
        .iter()
        .filter(|m| m.expires_at_turn >= turn)
        .map(|m| SimModifier {
            amount: m.amount,
            expires_at_turn: Some(m.expires_at_turn),
            battle_scoped: if m.battle_scoped == Some(true) {
                Some(true)
            } else {
                None
            },
        })
        .collect();
    let leader_base_overrides: Vec<SimBasePower> = p
        .leader_base_powers
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|b| b.expires_at_turn >= turn)
        .map(|b| SimBasePower {
            value: b.value,
            expires_at_turn: Some(b.expires_at_turn),
        })
        .collect();

    let leader = SimFieldCard {
        id: leader_id.clone(),
        card_number: p.leader_card_number.clone(),
        rested: p.leader_rested,
        don: p.leader_attached_don.len(),
        power: Some(current_power(state, player, &leader_id, don_active, db)),
        cost: None,
        power_modifiers: (!leader_power_mods.is_empty()).then_some(leader_power_mods),
        base_power_overrides: (!leader_base_overrides.is_empty()).then_some(leader_base_overrides),
        cost_modifiers: None,
        keywords: (!leader_keywords.is_empty()).then_some(leader_keywords),
        keyword_expiries: None,
        played_this_turn: None,
        activated_this_turn: leader_activated.then_some(true),
        cannot_attack: None,
        cannot_attack_until_turn: p.leader_cannot_attack_until_turn.filter(|&t| t >= turn),
        cannot_rest_until_turn: None,
        cannot_refresh: (p.leader_cannot_refresh_until_turn.unwrap_or(0) >= turn).then_some(true),
        cannot_block: None,
        attacks_active: (p.leader_attacks_active_until_turn.unwrap_or(0) >= turn).then_some(true),
        effects_negated: None,
    };

    let characters: Vec<SimFieldCard> = p
        .board
        .iter()
        .map(|c| {
            let mut kw = Vec::new();
            let mut kw_exp = BTreeMap::new();
            let mut add_kw = |name: &str, until: Option<u32>| {
                if let Some(u) = until {
                    if u >= turn {
                        kw.push(name.to_string());
                        kw_exp.insert(name.to_string(), u);
                    }
                }
            };
            add_kw("Blocker", c.blocker_until_turn);
            add_kw("Rush", c.rush_until_turn);
            add_kw("Rush: Character", c.rush_character_until_turn);
            add_kw("Double Attack", c.double_attack_until_turn);
            add_kw("Banish", c.banish_until_turn);
            add_kw("Unblockable", c.unblockable_until_turn);

            let prefix = format!("{turn}:{p_str}:{}:", c.instance_id);
            let activated = state.once_per_turn.iter().any(|k| k.starts_with(&prefix));
            let negated = state
                .negated_effects
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .any(|n| n.instance_id == c.instance_id && n.expires_at_turn >= turn);

            let ci = CardInstance {
                instance_id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
                face_up: c.face_up,
            };
            let power_mods: Vec<SimModifier> = c
                .power_modifiers
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .filter(|m| m.expires_at_turn >= turn)
                .map(|m| SimModifier {
                    amount: m.amount,
                    expires_at_turn: Some(m.expires_at_turn),
                    battle_scoped: if m.battle_scoped == Some(true) {
                        Some(true)
                    } else {
                        None
                    },
                })
                .collect();
            let base_overrides: Vec<SimBasePower> = c
                .base_power_overrides
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .filter(|b| b.expires_at_turn >= turn)
                .map(|b| SimBasePower {
                    value: b.value,
                    expires_at_turn: Some(b.expires_at_turn),
                })
                .collect();
            let cost_mods: Vec<SimModifier> = c
                .cost_modifiers
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .filter(|m| m.expires_at_turn >= turn)
                .map(|m| SimModifier {
                    amount: m.amount,
                    expires_at_turn: Some(m.expires_at_turn),
                    battle_scoped: None,
                })
                .collect();

            SimFieldCard {
                id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
                rested: c.rested,
                don: c.attached_don.as_ref().map_or(0, Vec::len),
                power: Some(current_power(state, player, &c.instance_id, don_active, db)),
                cost: Some(cost_of(state, player, &ci, Some(c), db)),
                power_modifiers: (!power_mods.is_empty()).then_some(power_mods),
                base_power_overrides: (!base_overrides.is_empty()).then_some(base_overrides),
                cost_modifiers: (!cost_mods.is_empty()).then_some(cost_mods),
                keywords: (!kw.is_empty()).then_some(kw),
                keyword_expiries: (!kw_exp.is_empty()).then_some(kw_exp),
                played_this_turn: (c.played_turn == Some(turn)).then_some(true),
                activated_this_turn: activated.then_some(true),
                cannot_attack: None,
                cannot_attack_until_turn: c.cannot_attack_until_turn.filter(|&t| t >= turn),
                cannot_rest_until_turn: c.cannot_rest_until_turn.filter(|&t| t >= turn),
                cannot_refresh: (c.cannot_refresh_until_turn.unwrap_or(0) >= turn).then_some(true),
                cannot_block: (c.blocker_disabled_until_turn.unwrap_or(0) >= turn).then_some(true),
                attacks_active: (c.attacks_active_until_turn.unwrap_or(0) >= turn).then_some(true),
                effects_negated: negated.then_some(true),
            }
        })
        .collect();

    let face_up_life: Vec<FaceUpLifeEntry> = p
        .life
        .iter()
        .enumerate()
        .filter(|(_, c)| c.face_up == Some(true))
        .map(|(index, c)| FaceUpLifeEntry {
            index,
            card: SimCard {
                id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
            },
        })
        .collect();
    let known_deck_top = match (&p.known_own_deck_top, p.deck.first()) {
        (Some(k), Some(top)) if k.instance_id == top.instance_id => Some(SimCard {
            id: top.instance_id.clone(),
            card_number: top.card_number.clone(),
        }),
        _ => None,
    };
    let stage = p.stage.as_ref().map(|st| {
        let prefix = format!("{turn}:{p_str}:{}:", st.instance_id);
        let activated = state.once_per_turn.iter().any(|k| k.starts_with(&prefix));
        SimStageCard {
            id: st.instance_id.clone(),
            card_number: st.card_number.clone(),
            rested: st.rested,
            activated_this_turn: activated.then_some(true),
        }
    });
    let hand = if player == state.active_player {
        SimHand::Cards(
            p.hand
                .iter()
                .map(|c| SimCard {
                    id: c.instance_id.clone(),
                    card_number: c.card_number.clone(),
                })
                .collect(),
        )
    } else {
        SimHand::Count(p.hand.len())
    };
    let trash = p
        .trash
        .iter()
        .map(|c| SimCard {
            id: c.instance_id.clone(),
            card_number: c.card_number.clone(),
        })
        .collect();

    let hand_trashed_this_turn = state
        .hand_trashed_by_effect_on_turn
        .as_ref()
        .and_then(|c| match player {
            PlayerId::P1 => c.p1,
            PlayerId::P2 => c.p2,
        })
        .is_some_and(|t| t == turn as i64)
        .then_some(true);
    let character_koed_this_turn = state
        .character_koed_on_turn
        .as_ref()
        .and_then(|c| match player {
            PlayerId::P1 => c.p1,
            PlayerId::P2 => c.p2,
        })
        .is_some_and(|t| t == turn as i64)
        .then_some(true);
    let max_event_cost_this_turn = state.events_activated_on_turn.as_ref().and_then(|e| {
        if e.turn != turn {
            return None;
        }
        let val = match player {
            PlayerId::P1 => e.p1,
            PlayerId::P2 => e.p2,
        };
        val.filter(|&v| v > 0)
    });

    SimSide {
        deck_list: Some(list),
        leader,
        hand,
        characters,
        stage,
        trash,
        life: p.life.len(),
        face_up_life: (!face_up_life.is_empty()).then_some(face_up_life),
        known_deck_top,
        deck_count: p.deck.len(),
        deck: None,
        life_cards: None,
        don: SimDon {
            active: p.active_don.len(),
            rested: p.rested_don.len(),
        },
        on_play_negated: (p.on_play_negated_until_turn.unwrap_or(0) >= turn).then_some(true),
        hand_trashed_this_turn,
        character_koed_this_turn,
        max_event_cost_this_turn,
    }
}

pub fn export_main_snapshot(
    state: &GameState,
    starting: PlayerId,
    own_decks: &[FxHashMap<String, i32>; 2],
    db: &CardDb,
    assets: &CompactAssets,
) -> Option<String> {
    let snap = TableSnapshot {
        version: SNAPSHOT_VERSION,
        turn: state.turn,
        turn_player: state.turn_player_id,
        seat: state.active_player,
        step: SimStep::Main,
        first: Some(starting),
        players: PlayersPair {
            p1: export_side(state, PlayerId::P1, &own_decks[0], db),
            p2: export_side(state, PlayerId::P2, &own_decks[1], db),
        },
    };
    let check = import_position(&snap, db, assets).ok()?;
    assert_game_state_invariants(&check.state, false, true, db).ok()?;
    serde_json::to_string(&snap).ok()
}
