use crate::action_costs::has_on_ko_clause;
use crate::assets::CompactAssets;
use crate::history::{history_facts, last_turn};
use crate::observe::{BoardCardView, LeaderView, ObservationView, StageView};
use crate::types::{
    card_zone_index, category_index, keyword_index, keyword_str, kind_index, semantic_zone_index,
    type_index, ActionCost, CompactEncoded, CompactFeatures, EffectOption, RichLegalAction,
    GRANTABLE_KEYWORDS, PAYOFF_KINDS, PHASES, RESTRICTION_TAGS, SEMANTIC_ZONES,
    TIME_LIMIT_ADDITIONAL_TURNS,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::model::{GameState, Phase};

const CARD_COUNTER_COLUMN: usize = 26;
const CARD_LIFE_TOP_COLUMN: usize = 27;
const CARD_PRINTED_COLUMN: usize = 28;
const CARD_REST_LOCK_COLUMN: usize = 35;
const CARD_REFRESH_LOCK_COLUMN: usize = 36;
const CARD_ON_KO_COLUMN: usize = 37;
const CARD_LIFE_ORDER_COLUMN: usize = 38;

const OPTION_COST_COLUMN: usize = 28;
const OPTION_PAYOFF_COLUMN: usize = 31;
const OPTION_MODE_COLUMN: usize = 47;
const MODE_BITS: usize = 8;
const OPTION_TRIGGER_COLUMN: usize = 55;
const OPTION_V10_PAYOFF_COLUMN: usize = 56;
const OPTION_V10_KEYWORD_COLUMN: usize = 56 + PAYOFF_KINDS.len(); // 72
const OPTION_V10_ATTACK_ACTIVE_COLUMN: usize = OPTION_V10_KEYWORD_COLUMN + GRANTABLE_KEYWORDS.len(); // 78
const OPTION_V10_DURATION_COLUMN: usize = OPTION_V10_ATTACK_ACTIVE_COLUMN + 1; // 79
const OPTION_V10_POWER_COLUMN: usize = OPTION_V10_DURATION_COLUMN + 3; // 82
const OPTION_V10_DON_COLUMN: usize = OPTION_V10_POWER_COLUMN + 3; // 85
const OPTION_V10_COST_COLUMN: usize = OPTION_V10_DON_COLUMN + 4; // 89
const OPTION_V10_DEST_ZONE_COLUMN: usize = OPTION_V10_COST_COLUMN + 7; // 96
const OPTION_V10_DEST_META_COLUMN: usize = OPTION_V10_DEST_ZONE_COLUMN + SEMANTIC_ZONES.len(); // 104
const OPTION_V10_SOURCE_ZONE_COLUMN: usize = OPTION_V10_DEST_META_COLUMN + 3; // 107
const OPTION_V10_RESTRICTION_COLUMN: usize = OPTION_V10_SOURCE_ZONE_COLUMN + SEMANTIC_ZONES.len(); // 115
const OPTION_V10_SIGNALS_COLUMN: usize = OPTION_V10_RESTRICTION_COLUMN + RESTRICTION_TAGS.len(); // 122
const OPTION_ROW_COLUMN: usize = 22;

#[inline]
fn k(n: i64) -> f32 {
    (n as f64 / 1000.0) as f32
}

#[inline]
fn lock_remaining(until: Option<u32>, turn: u32) -> f32 {
    let u = until.map(|v| v as i64).unwrap_or(turn as i64 - 1);
    (u - turn as i64 + 1).clamp(0, 4) as f32
}

fn bucket(text: &str, size: u32) -> u32 {
    let mut hash: u32 = 7;
    for ch in text.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(ch as u32);
    }
    hash % size
}

fn mode_bits(text: &str) -> [f32; MODE_BITS] {
    let mut hash: u32 = 2166136261;
    for ch in text.encode_utf16() {
        hash = (hash ^ (ch as u32)).wrapping_mul(16777619);
    }
    let mut bits = [0.0f32; MODE_BITS];
    for (bit, slot) in bits.iter_mut().enumerate() {
        *slot = if ((hash >> bit) & 1) != 0 { 1.0 } else { -1.0 };
    }
    bits
}

fn mode_parts(mode: &str) -> (&str, Option<&str>) {
    match mode.find(':') {
        None => (mode, None),
        Some(at) => (&mode[..at], Some(&mode[at + 1..])),
    }
}

fn phase_str(phase: Phase) -> &'static str {
    match phase {
        Phase::Mulligan => "mulligan",
        Phase::Main => "main",
        Phase::Block => "block",
        Phase::Counter => "counter",
        Phase::Trigger => "trigger",
        Phase::Finished => "finished",
    }
}

fn write_printed(row: &mut [f32], number: &str, db: &CardDb, features: CompactFeatures) {
    let base = 2 + CARD_PRINTED_COLUMN;
    if let Some(def) = db.get(number) {
        row[base] = def.cost.unwrap_or(0) as f32;
        row[base + 1] = k(def.power.unwrap_or(0));
        row[base + 2] = k(def.counter.unwrap_or(0));
        row[base + 3 + category_index(def.category)] = 1.0;
    }
    row[2 + CARD_ON_KO_COLUMN] = if features.v8_inputs {
        0.0
    } else if has_on_ko_clause(db, number) {
        1.0
    } else {
        0.0
    };
}

#[allow(clippy::too_many_arguments)]
fn push_plain(
    cards: &mut Vec<f32>,
    card_w: usize,
    number: &str,
    zone_idx: usize,
    count: f32,
    mine: bool,
    cost_delta: f32,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
) -> usize {
    let start = cards.len();
    cards.resize(start + card_w, 0.0);
    let row = &mut cards[start..start + card_w];
    row[0] = assets.card_row(number) as f32;
    row[1] = zone_idx as f32;
    row[2 + 7] = cost_delta;
    row[2 + 8] = count;
    row[2 + 12] = if mine { 1.0 } else { 0.0 };
    write_printed(row, number, db, features);
    start / card_w
}

#[allow(clippy::too_many_arguments)]
fn push_leader(
    cards: &mut Vec<f32>,
    card_w: usize,
    leader: &LeaderView,
    instance_id: &str,
    zone_idx: usize,
    battle: Option<&crate::observe::ActiveBattleView>,
    mine: bool,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
) -> usize {
    let start = cards.len();
    cards.resize(start + card_w, 0.0);
    let row = &mut cards[start..start + card_w];
    row[0] = assets.card_row(&leader.card_number) as f32;
    row[1] = zone_idx as f32;
    row[2] = k(leader.current_power);
    row[2 + 1] = leader.attached_don as f32;
    row[2 + 2] = k(leader.power_modifier_total);
    row[2 + 3] = if leader.rested { 1.0 } else { 0.0 };
    row[2 + 8] = 1.0;
    row[2 + 9] = if leader.dormant_ability { 1.0 } else { 0.0 };
    row[2 + 10] = if battle.is_some_and(|b| b.attacker_instance_id == instance_id) {
        1.0
    } else {
        0.0
    };
    row[2 + 11] = if battle.is_some_and(|b| b.target_instance_id == instance_id) {
        1.0
    } else {
        0.0
    };
    row[2 + 12] = if mine { 1.0 } else { 0.0 };
    row[2 + 13] = if leader.has_lasting_modifier { 1.0 } else { 0.0 };
    for i in 0..6 {
        if leader.effective_keywords[i] {
            row[2 + 14 + i] = 1.0;
        }
        if leader.conditional_keywords[i] {
            row[2 + 20 + i] = 1.0;
        }
    }
    write_printed(row, &leader.card_number, db, features);
    start / card_w
}

#[allow(clippy::too_many_arguments)]
fn push_board(
    cards: &mut Vec<f32>,
    card_w: usize,
    bc: &BoardCardView,
    zone_idx: usize,
    turn: u32,
    battle: Option<&crate::observe::ActiveBattleView>,
    mine: bool,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
) -> usize {
    let start = cards.len();
    cards.resize(start + card_w, 0.0);
    let row = &mut cards[start..start + card_w];
    row[0] = assets.card_row(&bc.card_number) as f32;
    row[1] = zone_idx as f32;
    row[2] = k(bc.current_power);
    row[2 + 1] = bc.attached_don as f32;
    row[2 + 2] = k(bc.power_modifier_total);
    row[2 + 3] = if bc.rested { 1.0 } else { 0.0 };
    row[2 + 4] = if bc.summoning_sick { 1.0 } else { 0.0 };
    row[2 + 5] = if bc.cannot_attack_until_turn.is_some_and(|t| t >= turn) {
        1.0
    } else {
        0.0
    };
    row[2 + 6] = if bc.negated { 1.0 } else { 0.0 };
    row[2 + 7] = (bc.current_cost - bc.cost) as f32;
    row[2 + 8] = 1.0;
    row[2 + 9] = if bc.dormant_ability { 1.0 } else { 0.0 };
    row[2 + 10] = if battle.is_some_and(|b| b.attacker_instance_id == bc.instance_id) {
        1.0
    } else {
        0.0
    };
    row[2 + 11] = if battle.is_some_and(|b| b.target_instance_id == bc.instance_id) {
        1.0
    } else {
        0.0
    };
    row[2 + 12] = if mine { 1.0 } else { 0.0 };
    row[2 + 13] = if bc.has_lasting_modifier { 1.0 } else { 0.0 };
    for i in 0..6 {
        if bc.effective_keywords[i] {
            row[2 + 14 + i] = 1.0;
        }
        if bc.conditional_keywords[i] {
            row[2 + 20 + i] = 1.0;
        }
    }
    write_printed(row, &bc.card_number, db, features);
    row[2 + CARD_REST_LOCK_COLUMN] = lock_remaining(bc.cannot_rest_until_turn, turn);
    row[2 + CARD_REFRESH_LOCK_COLUMN] = lock_remaining(bc.cannot_refresh_until_turn, turn);
    start / card_w
}

#[allow(clippy::too_many_arguments)]
fn push_stage(
    cards: &mut Vec<f32>,
    card_w: usize,
    st: &StageView,
    zone_idx: usize,
    mine: bool,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
) -> usize {
    let token = push_plain(cards, card_w, &st.card_number, zone_idx, 1.0, mine, 0.0, db, assets, features);
    let base = token * card_w;
    cards[base + 2 + 3] = if st.rested { 1.0 } else { 0.0 };
    cards[base + 2 + 9] = if st.dormant_ability { 1.0 } else { 0.0 };
    token
}

fn zone_idx_of(name: &str) -> usize {
    match name {
        "my-leader" => 0,
        "my-hand" => 1,
        "my-board" => 2,
        "my-stage" => 3,
        "op-leader" => 4,
        "op-board" => 5,
        "op-stage" => 6,
        "my-trash" => 7,
        "op-trash" => 8,
        "my-life-up" => 9,
        "op-life-up" => 10,
        "my-deck-top" => 11,
        "op-deck-top" => 12,
        "op-played" => 13,
        "op-used" => 14,
        "op-hand-known" => 15,
        "my-unseen" => 16,
        "op-unseen" => 17,
        "op-attacker" => 18,
        "my-ko" => 19,
        "my-removed" => 20,
        "op-activated" => 21,
        "op-don-target" => 22,
        "op-blocker" => 23,
        "my-played" => 24,
        "my-activated" => 25,
        "my-attacker" => 26,
        "my-don-returned" => 27,
        "my-life-order" => 28,
        "op-life-order" => 29,
        _ => 0,
    }
}

#[allow(clippy::too_many_arguments)]
fn push_counted<'a>(
    cards: &mut Vec<f32>,
    card_w: usize,
    iter: impl Iterator<Item = &'a str>,
    zone_idx: usize,
    mine: bool,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
) {
    let mut order: Vec<&'a str> = Vec::new();
    let mut counts: FxHashMap<&'a str, i32> = FxHashMap::default();
    for num in iter {
        if let Some(c) = counts.get_mut(num) {
            *c += 1;
        } else {
            counts.insert(num, 1);
            order.push(num);
        }
    }
    for num in order {
        let c = counts[num];
        push_plain(cards, card_w, num, zone_idx, c as f32, mine, 0.0, db, assets, features);
    }
}

#[allow(clippy::too_many_arguments)]
fn push_unseen(
    cards: &mut Vec<f32>,
    card_w: usize,
    obs: &ObservationView,
    own_deck: Option<&FxHashMap<String, i32>>,
    known: &[String],
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
) {
    if let Some(deck) = own_deck {
        let mut left: FxHashMap<&str, f64> = deck
            .iter()
            .map(|(k, &v)| (k.as_str(), v as f64))
            .collect();
        let mut sub = |cn: &str| {
            if let Some(v) = left.get_mut(cn) {
                *v -= 1.0;
            }
        };
        for h in &obs.self_hand {
            sub(&h.card_number);
        }
        for b in &obs.self_board {
            sub(&b.card_number);
        }
        if let Some(ref st) = obs.self_stage {
            sub(&st.card_number);
        }
        for t in &obs.self_trash {
            sub(t);
        }
        for l in &obs.self_life {
            if l.face_up {
                if let Some(ref cn) = l.card_number {
                    sub(cn);
                }
            }
        }
        let mut keys: Vec<&str> = left.keys().copied().collect();
        keys.sort_unstable();
        for num in keys {
            let copies = left[num];
            if copies >= 1.0 {
                push_plain(
                    cards, card_w, num, 16, copies as f32, true, 0.0, db, assets, features,
                );
            }
        }
    }

    if let Some(prior) = assets.leader_priors.get(&obs.opp_leader.card_number) {
        let mut left: FxHashMap<&str, f64> = prior
            .iter()
            .map(|(k, v)| (k.as_str(), *v as f64))
            .collect();
        let mut sub = |cn: &str| {
            if let Some(v) = left.get_mut(cn) {
                *v -= 1.0;
            }
        };
        for b in &obs.opp_board {
            sub(&b.card_number);
        }
        if let Some(ref st) = obs.opp_stage {
            sub(&st.card_number);
        }
        for t in &obs.opp_trash {
            sub(t);
        }
        for l in &obs.opp_life {
            if l.face_up {
                if let Some(ref cn) = l.card_number {
                    sub(cn);
                }
            }
        }
        for kn in known {
            sub(kn);
        }
        let mut keys: Vec<&str> = left.keys().copied().collect();
        keys.sort_unstable();
        for num in keys {
            let copies = left[num];
            if copies >= 0.25 {
                push_plain(
                    cards, card_w, num, 17, copies as f32, false, 0.0, db, assets, features,
                );
            }
        }
    }
}

fn write_shared_opt(
    n: &mut [f32],
    ramps: Option<(i64, i64)>,
    don_gift: Option<(i64, &'static str)>,
    grants: Option<open_optcg_engine::mechanic_dsl::Keyword>,
    cost: Option<ActionCost>,
    payoffs: u32,
) {
    if let Some((a, r)) = ramps {
        n[10] = (a + r) as f32;
    }
    if let Some((c, _)) = don_gift {
        n[11] = c as f32;
    }
    if let Some(kw) = grants {
        if let Some(i) = keyword_index(keyword_str(kw)) {
            n[12] = (1 + i) as f32;
        }
    }
    if let Some(c) = cost {
        n[13] = 1.0;
        n[OPTION_COST_COLUMN] = c.returns_don.unwrap_or(0) as f32;
        n[OPTION_COST_COLUMN + 1] = c.trashes_from_hand.unwrap_or(0) as f32;
        n[OPTION_COST_COLUMN + 2] = c.rests_don.unwrap_or(0) as f32;
    }
    for i in 0..PAYOFF_KINDS.len() {
        if (payoffs & (1u32 << i)) != 0 {
            n[OPTION_PAYOFF_COLUMN + i] = 1.0;
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_semantics(
    n: &mut [f32],
    p1: &mut i32,
    p2: &mut i32,
    action_type: &str,
    kind: &str,
    sem: &crate::types::ActionSemantics,
    index: &FxHashMap<String, i32>,
    assets: &CompactAssets,
) {
    let ptr = |id: Option<&str>| -> i32 {
        id.and_then(|s| index.get(s).copied()).unwrap_or(-1)
    };
    if *p1 < 0
        && (action_type == "resolve-trigger"
            || (action_type == "resolve-effect"
                && matches!(kind, "confirm" | "position" | "order")))
    {
        *p1 = ptr(sem.source_instance_id.as_deref());
    }
    if *p2 < 0
        && (matches!(action_type, "block" | "counter" | "activate-counter-event")
            || (action_type == "resolve-effect" && kind != "card"))
    {
        *p2 = ptr(sem.target_instance_id.as_deref());
    }
    if n[OPTION_ROW_COLUMN] < 0.0 {
        if let Some(ref incoming) = sem.incoming_card_number {
            if action_type != "resolve-effect" || kind != "card" || *p1 >= 0 {
                n[OPTION_ROW_COLUMN] = assets.card_row(incoming) as f32;
            }
        }
    }
    for i in 0..PAYOFF_KINDS.len() {
        if (sem.payoffs & (1u32 << i)) != 0 {
            n[OPTION_V10_PAYOFF_COLUMN + i] = 1.0;
        }
    }
    for i in 0..GRANTABLE_KEYWORDS.len() {
        if (sem.keywords & (1u8 << i)) != 0 {
            n[OPTION_V10_KEYWORD_COLUMN + i] = 1.0;
        }
    }
    if sem.grants_attack_active {
        n[OPTION_V10_ATTACK_ACTIVE_COLUMN] = 1.0;
    }
    if let Some(d) = sem.duration {
        if let Some(i) = d.index_for_compact() {
            n[OPTION_V10_DURATION_COLUMN + i] = 1.0;
        }
    }
    if let Some(pd) = sem.power_delta {
        n[OPTION_V10_POWER_COLUMN] = k(pd);
    }
    if sem.sets_base_power {
        n[OPTION_V10_POWER_COLUMN + 1] = 1.0;
    }
    if let Some(cd) = sem.cost_delta {
        n[OPTION_V10_POWER_COLUMN + 2] = (cd as f64 / 10.0) as f32;
    }
    if let Some((ra, rr)) = sem.ramps {
        n[OPTION_V10_DON_COLUMN] = ra as f32;
        n[OPTION_V10_DON_COLUMN + 1] = rr as f32;
    }
    if let Some((gc, ga)) = sem.don_gift {
        n[OPTION_V10_DON_COLUMN + 2] = gc as f32;
        n[OPTION_V10_DON_COLUMN + 3] = if ga { 1.0 } else { 0.0 };
    }
    if let Some(ref c) = sem.cost {
        n[OPTION_V10_COST_COLUMN] = c.returns_don as f32;
        n[OPTION_V10_COST_COLUMN + 1] = c.rests_don as f32;
        n[OPTION_V10_COST_COLUMN + 2] = c.trashes_from_hand as f32;
        n[OPTION_V10_COST_COLUMN + 3] = c.rests_cards as f32;
        n[OPTION_V10_COST_COLUMN + 4] = c.bounces_own as f32;
        n[OPTION_V10_COST_COLUMN + 5] = c.takes_or_trashes_life as f32;
        n[OPTION_V10_COST_COLUMN + 6] = c.mills_deck as f32;
    }
    if let Some(ref dest) = sem.destination {
        if let Some(dz) = semantic_zone_index(dest.zone) {
            n[OPTION_V10_DEST_ZONE_COLUMN + dz] = 1.0;
        }
        n[OPTION_V10_DEST_META_COLUMN] = match dest.player {
            "self" => 1.0,
            "opponent" => -1.0,
            _ => 0.0,
        };
        n[OPTION_V10_DEST_META_COLUMN + 1] = match dest.position {
            Some("top") => 1.0,
            Some("bottom") => -1.0,
            _ => 0.0,
        };
        n[OPTION_V10_DEST_META_COLUMN + 2] = match dest.face_up {
            Some(true) => 1.0,
            Some(false) => -1.0,
            None => 0.0,
        };
    }
    for i in 0..RESTRICTION_TAGS.len() {
        if (sem.restrictions & (1u8 << i)) != 0 {
            n[OPTION_V10_RESTRICTION_COLUMN + i] = 1.0;
        }
    }
    n[OPTION_V10_SIGNALS_COLUMN] = sem.deals_life_damage as f32;
    n[OPTION_V10_SIGNALS_COLUMN + 1] = sem.denies_opponent_don as f32;
    n[OPTION_V10_SIGNALS_COLUMN + 2] = sem.replacement_polarity as f32;
    n[OPTION_V10_SIGNALS_COLUMN + 3] = sem.counter_protects_target as f32;
    n[OPTION_V10_SIGNALS_COLUMN + 4] = if sem.extra_turn { 1.0 } else { 0.0 };
    n[OPTION_V10_SIGNALS_COLUMN + 5] = if sem.redirects_attack { 1.0 } else { 0.0 };
    n[OPTION_V10_SIGNALS_COLUMN + 6] = if sem.plays_rested { 1.0 } else { 0.0 };
    n[OPTION_V10_SIGNALS_COLUMN + 7] = if sem.inert { 1.0 } else { 0.0 };
}

#[allow(clippy::too_many_arguments)]
pub fn encode_compact_decision(
    state: &GameState,
    obs: &ObservationView,
    offered: &[&RichLegalAction],
    own_deck: Option<&FxHashMap<String, i32>>,
    db: &CardDb,
    assets: &CompactAssets,
    features: CompactFeatures,
) -> CompactEncoded {
    let card_w = features.card_width();
    let opt_w = features.option_width();
    let global_w = features.global_width();
    let mut cards: Vec<f32> = Vec::with_capacity(64 * card_w);
    let mut index: FxHashMap<String, i32> = FxHashMap::default();

    let my_leader_id = format!("{}-leader", obs.viewer.as_str());
    let op_leader_id = format!("{}-leader", obs.viewer.opponent().as_str());
    let battle = obs.active_battle.as_ref();

    let tok = push_leader(
        &mut cards, card_w, &obs.self_leader, &my_leader_id, 0, battle, true, db, assets, features,
    );
    index.insert(my_leader_id, tok as i32);

    for h in &obs.self_hand {
        let tok = push_plain(
            &mut cards,
            card_w,
            &h.card_number,
            1,
            1.0,
            true,
            (h.current_cost - h.cost) as f32,
            db,
            assets,
            features,
        );
        cards[tok * card_w + 2 + CARD_COUNTER_COLUMN] = k(h.current_counter - h.counter);
        index.insert(h.instance_id.clone(), tok as i32);
    }

    for bc in &obs.self_board {
        let tok = push_board(
            &mut cards, card_w, bc, 2, obs.turn, battle, true, db, assets, features,
        );
        index.insert(bc.instance_id.clone(), tok as i32);
    }

    if let Some(ref st) = obs.self_stage {
        let tok = push_stage(&mut cards, card_w, st, 3, true, db, assets, features);
        index.insert(st.instance_id.clone(), tok as i32);
    }

    let tok = push_leader(
        &mut cards, card_w, &obs.opp_leader, &op_leader_id, 4, battle, false, db, assets, features,
    );
    index.insert(op_leader_id, tok as i32);

    for bc in &obs.opp_board {
        let tok = push_board(
            &mut cards, card_w, bc, 5, obs.turn, battle, false, db, assets, features,
        );
        index.insert(bc.instance_id.clone(), tok as i32);
    }

    if let Some(ref st) = obs.opp_stage {
        let tok = push_stage(&mut cards, card_w, st, 6, false, db, assets, features);
        index.insert(st.instance_id.clone(), tok as i32);
    }

    push_counted(
        &mut cards, card_w, obs.self_trash.iter().map(String::as_str), 7, true, db, assets, features,
    );
    push_counted(
        &mut cards, card_w, obs.opp_trash.iter().map(String::as_str), 8, false, db, assets, features,
    );

    let first_my_life = cards.len() / card_w;
    push_counted(
        &mut cards,
        card_w,
        obs.self_life
            .iter()
            .filter(|e| e.face_up)
            .filter_map(|e| e.card_number.as_deref()),
        9,
        true,
        db,
        assets,
        features,
    );
    if obs.self_life.first().is_some_and(|e| e.face_up) && first_my_life < cards.len() / card_w {
        cards[first_my_life * card_w + 2 + CARD_LIFE_TOP_COLUMN] = 1.0;
    }

    let first_op_life = cards.len() / card_w;
    push_counted(
        &mut cards,
        card_w,
        obs.opp_life
            .iter()
            .filter(|e| e.face_up)
            .filter_map(|e| e.card_number.as_deref()),
        10,
        false,
        db,
        assets,
        features,
    );
    if obs.opp_life.first().is_some_and(|e| e.face_up) && first_op_life < cards.len() / card_w {
        cards[first_op_life * card_w + 2 + CARD_LIFE_TOP_COLUMN] = 1.0;
    }

    if let Some(ref cn) = obs.own_deck_top {
        push_plain(&mut cards, card_w, cn, 11, 1.0, true, 0.0, db, assets, features);
    }
    if let Some(ref cn) = obs.opp_deck_top {
        push_plain(&mut cards, card_w, cn, 12, 1.0, false, 0.0, db, assets, features);
    }

    let history = history_facts(&state.history, obs.viewer);
    push_counted(
        &mut cards, card_w, history.played.iter().map(String::as_str), 13, false, db, assets, features,
    );
    push_counted(
        &mut cards, card_w, history.used.iter().map(String::as_str), 14, false, db, assets, features,
    );
    push_counted(
        &mut cards, card_w, history.known.iter().map(String::as_str), 15, false, db, assets, features,
    );

    push_unseen(&mut cards, card_w, obs, own_deck, &history.known, db, assets, features);

    for (z, num, entry) in last_turn(state, obs.viewer) {
        let tok = push_plain(
            &mut cards,
            card_w,
            &num,
            zone_idx_of(&z),
            entry.count as f32,
            z.starts_with("my-"),
            0.0,
            db,
            assets,
            features,
        );
        let base = tok * card_w;
        cards[base + 2] = k(entry.power);
        cards[base + 2 + 11] = entry.at_leader as f32;
    }

    if features.life_order {
        let my_len = obs.self_life.len() as f32;
        for (i, e) in obs.self_life.iter().enumerate() {
            if let (true, Some(ref cn)) = (e.face_up, &e.card_number) {
                let tok = push_plain(&mut cards, card_w, cn, 28, 1.0, true, 0.0, db, assets, features);
                cards[tok * card_w + 2 + CARD_LIFE_ORDER_COLUMN] = (i + 1) as f32 / my_len;
            }
        }
        let op_len = obs.opp_life.len() as f32;
        for (i, e) in obs.opp_life.iter().enumerate() {
            if let (true, Some(ref cn)) = (e.face_up, &e.card_number) {
                let tok = push_plain(&mut cards, card_w, cn, 29, 1.0, false, 0.0, db, assets, features);
                cards[tok * card_w + 2 + CARD_LIFE_ORDER_COLUMN] = (i + 1) as f32 / op_len;
            }
        }
    }

    let mut global = Vec::with_capacity(global_w);
    global.push(obs.turn as f32 / 10.0);
    global.push(if obs.turn_player == obs.viewer { 1.0 } else { 0.0 });
    let ps = phase_str(state.phase);
    for &p in &PHASES {
        global.push(if p == ps { 1.0 } else { 0.0 });
    }
    global.push(obs.self_life_count as f32);
    global.push(obs.self_deck_count as f32 / 10.0);
    global.push(obs.self_hand.len() as f32);
    global.push(obs.self_active_don as f32);
    global.push(obs.self_rested_don as f32);
    global.push(obs.self_don_deck_count as f32);
    global.push(obs.self_trash.len() as f32 / 10.0);

    global.push(obs.opp_life_count as f32);
    global.push(obs.opp_deck_count as f32 / 10.0);
    global.push(obs.opp_hand_count as f32);
    global.push(obs.opp_active_don as f32);
    global.push(obs.opp_rested_don as f32);
    global.push(obs.opp_don_deck_count as f32);
    global.push(obs.opp_trash.len() as f32 / 10.0);

    global.push(if battle.is_some() { 1.0 } else { 0.0 });
    global.push(battle.map_or(0.0, |b| k(b.attack_power)));
    global.push(battle.map_or(0.0, |b| k(b.target_power)));
    global.push(battle.map_or(0.0, |b| k(b.counter_power)));
    global.push(battle.map_or(0.0, |b| k(b.counter_shortfall)));
    global.push(battle.map_or(0.0, |b| b.life_cost as f32));
    global.push(offered.len() as f32 / 10.0);
    global.push(obs.self_board.len() as f32);
    global.push(obs.opp_board.len() as f32);
    global.push(history.known.len() as f32);

    global.push(k(obs.self_leader.base_power.unwrap_or(obs.self_leader.power)));
    global.push(if obs.self_leader.leader_reaction_spent { 1.0 } else { 0.0 });
    global.push(k(obs.opp_leader.base_power.unwrap_or(obs.opp_leader.power)));
    global.push(if obs.opp_leader.leader_reaction_spent { 1.0 } else { 0.0 });

    if let Some(ref lim) = obs.time_limit {
        global.push(1.0);
        global.push(if lim.called { 1.0 } else { 0.0 });
        global.push(if lim.called {
            lim.turns_left / TIME_LIMIT_ADDITIONAL_TURNS
        } else {
            0.0
        });
        global.push(if lim.called {
            0.0
        } else {
            lim.called_on_turn.saturating_sub(obs.turn) as f32 / 10.0
        });
    } else {
        global.extend_from_slice(&[0.0, 0.0, 0.0, 0.0]);
    }

    global.push(obs.self_don_held_from_refresh as f32);
    global.push(obs.self_extra_turns as f32);
    global.push(if obs.self_on_play_negated { 1.0 } else { 0.0 });

    global.push(obs.opp_don_held_from_refresh as f32);
    global.push(obs.opp_extra_turns as f32);
    global.push(if obs.opp_on_play_negated { 1.0 } else { 0.0 });

    global.push(if features.v8_inputs {
        0.0
    } else {
        1.0 / (obs.self_deck_count.max(1) as f32)
    });
    global.push(if features.v8_inputs {
        0.0
    } else {
        1.0 / (obs.opp_deck_count.max(1) as f32)
    });
    if features.next_don {
        global.push(obs.self_don_rested_at_next_main as f32);
        global.push(obs.opp_don_rested_at_next_main as f32);
    }
    if features.replacements {
        global.push(obs.self_installed_replacements as f32);
        global.push(obs.opp_installed_replacements as f32);
    }

    let mut options: Vec<f32> = vec![0.0; offered.len() * opt_w];
    let ptr = |id: &str| -> i32 { index.get(id).copied().unwrap_or(-1) };

    for (oi, action) in offered.iter().enumerate() {
        let base = oi * opt_w;
        let n = &mut options[base + 5..base + opt_w];
        n[OPTION_ROW_COLUMN] = -1.0;
        let mut kind = "none";
        let mut p1: i32 = -1;
        let mut p2: i32 = -1;
        let mut card_row: i32 = -1;
        let mut sem_ref: Option<&crate::types::ActionSemantics> = None;

        match action {
            RichLegalAction::MulliganDecision { keep, .. } => {
                n[0] = if *keep { 1.0 } else { 0.0 };
            }
            RichLegalAction::PlayCard {
                card_instance_id,
                selects_nothing,
                grants,
                don_gift,
                cost,
                ramps,
                payoffs,
                semantics,
                ..
            } => {
                p1 = ptr(card_instance_id);
                if !features.v8_inputs {
                    n[15] = if *selects_nothing { 1.0 } else { 0.0 };
                    write_shared_opt(n, *ramps, *don_gift, *grants, *cost, *payoffs);
                }
                sem_ref = semantics.as_ref();
            }
            RichLegalAction::AttachDon {
                target_instance_id, ..
            } => {
                p1 = ptr(target_instance_id);
            }
            RichLegalAction::Attack {
                attacker_instance_id,
                target_instance_id,
                attack_power,
                target_power,
                effective_target_power,
                counter_shortfall,
                don_to_reach,
                don_to_win_battle,
                unspent_active_don,
                attacker_is_blocker,
                attacker_is_leader,
                ..
            } => {
                p1 = ptr(attacker_instance_id);
                p2 = ptr(target_instance_id);
                n[1] = k(*attack_power);
                n[2] = k(*target_power);
                n[3] = k(*counter_shortfall);
                n[4] = don_to_reach.unwrap_or(0) as f32;
                n[5] = don_to_win_battle.unwrap_or(0) as f32;
                n[6] = *unspent_active_don as f32;
                n[7] = if *attacker_is_blocker { 1.0 } else { 0.0 };
                n[8] = if *attacker_is_leader { 1.0 } else { 0.0 };
                n[9] = k(*effective_target_power);
            }
            RichLegalAction::Block {
                blocker_instance_id,
                semantics,
                ..
            } => {
                p1 = ptr(blocker_instance_id);
                sem_ref = semantics.as_ref();
            }
            RichLegalAction::Counter {
                card_instance_id,
                counter_power,
                semantics,
                ..
            } => {
                p1 = ptr(card_instance_id);
                n[1] = k(*counter_power);
                sem_ref = semantics.as_ref();
            }
            RichLegalAction::ActivateCounterEvent {
                event_instance_id,
                source_card_number,
                counter_power,
                semantics,
                ..
            } => {
                p1 = ptr(event_instance_id);
                card_row = assets.card_row(source_card_number);
                n[1] = k(counter_power.unwrap_or(0));
                sem_ref = semantics.as_ref();
            }
            RichLegalAction::ActivateMain {
                source_card_number,
                source_instance_id,
                target_instance_id,
                amount,
                position,
                selects_nothing,
                grants,
                don_gift,
                cost,
                ramps,
                semantics,
                ..
            } => {
                p1 = ptr(source_instance_id);
                if let Some(ref tid) = target_instance_id {
                    p2 = ptr(tid);
                }
                card_row = assets.card_row(source_card_number);
                n[1] = amount.unwrap_or(0) as f32;
                n[14] = match *position {
                    Some("top") => 1.0,
                    Some("bottom") => -1.0,
                    _ => 0.0,
                };
                n[15] = if *selects_nothing { 1.0 } else { 0.0 };
                write_shared_opt(n, *ramps, *don_gift, *grants, *cost, 0);
                sem_ref = semantics.as_ref();
            }
            RichLegalAction::ResolveTrigger {
                option_id,
                source_card_number,
                target_instance_id,
                selects_nothing,
                self_power_for_the_turn,
                ramps,
                semantics,
                ..
            } => {
                if let Some(ref tid) = target_instance_id {
                    p2 = ptr(tid);
                }
                card_row = assets.card_row(source_card_number);
                if !features.v8_inputs {
                    n[OPTION_TRIGGER_COLUMN] = if option_id == "skip" { -1.0 } else { 1.0 };
                }
                n[15] = if *selects_nothing { 1.0 } else { 0.0 };
                n[16] = if *self_power_for_the_turn { 1.0 } else { 0.0 };
                write_shared_opt(n, *ramps, None, None, None, 0);
                sem_ref = semantics.as_ref();
            }
            RichLegalAction::ResolveEffect {
                source_card_number,
                option,
                grants,
                don_gift,
                destination,
                modifies_power,
                cost,
                payoffs,
                ramps,
                semantics,
                ..
            } => {
                kind = option.kind_str();
                card_row = assets.card_row(source_card_number);
                write_shared_opt(n, *ramps, *don_gift, *grants, *cost, *payoffs);
                if let Some((amt, exp_turn)) = modifies_power {
                    n[17] = k(*amt);
                    n[18] = if *exp_turn { 1.0 } else { 0.0 };
                }
                if let Some((dz, dp)) = destination {
                    if let Some(zi) = card_zone_index(dz) {
                        n[19] = (1 + zi) as f32;
                    }
                    n[20] = match *dp {
                        "self" => 1.0,
                        "opponent" => -1.0,
                        _ => 0.0,
                    };
                }
                match option {
                    EffectOption::Confirm { choice } => {
                        n[21] = match *choice {
                            "apply" => 1.0,
                            "done" => 2.0,
                            "activate" => 3.0,
                            _ => 0.0,
                        };
                    }
                    EffectOption::Cost { cost } => n[21] = *cost as f32,
                    EffectOption::Position { position } => {
                        n[21] = if *position == "top" { 1.0 } else { -1.0 };
                    }
                    EffectOption::Resource { resource } => {
                        n[21] = if *resource == "leader" { 1.0 } else { -1.0 };
                    }
                    EffectOption::DonReturnCount { count } => n[21] = *count as f32,
                    EffectOption::Mode { mode } => {
                        let (name, inst) = mode_parts(mode);
                        if let Some(id) = inst {
                            p1 = ptr(id);
                        }
                        n[21] = (1 + bucket(name, 32)) as f32;
                        let bits = mode_bits(name);
                        n[OPTION_MODE_COLUMN..OPTION_MODE_COLUMN + MODE_BITS].copy_from_slice(&bits);
                    }
                    EffectOption::FaceDown { owner, zone } => {
                        n[21] = if *owner == "self" { 1.0 } else { -1.0 };
                        if let Some(zi) = card_zone_index(zone) {
                            n[23] = (1 + zi) as f32;
                        }
                    }
                    EffectOption::Card {
                        instance_id,
                        card_number,
                        owner,
                        zone,
                        amount,
                        current_power,
                        rested,
                        via_instance_id,
                        ..
                    } => {
                        let own = ptr(instance_id);
                        if own >= 0 {
                            p1 = own;
                        } else {
                            n[22] = assets.card_row(card_number) as f32;
                        }
                        n[21] = if *owner == "self" { 1.0 } else { -1.0 };
                        if let Some(zi) = card_zone_index(zone) {
                            n[23] = (1 + zi) as f32;
                        }
                        n[24] = amount.unwrap_or(0) as f32;
                        n[25] = k(current_power.unwrap_or(0));
                        n[26] = if rested.unwrap_or(false) { 1.0 } else { 0.0 };
                        if let Some(ref vid) = via_instance_id {
                            p2 = ptr(vid);
                        }
                    }
                    EffectOption::DonReturn {
                        pool,
                        card_instance_id,
                        available,
                        remaining,
                    } => {
                        n[21] = match *pool {
                            "active" => 1.0,
                            "rested" => 2.0,
                            "attached" => 3.0,
                            _ => 0.0,
                        };
                        if let Some(ref cid) = card_instance_id {
                            p1 = ptr(cid);
                        }
                        n[24] = *available as f32;
                        n[25] = *remaining as f32;
                    }
                    EffectOption::Order { count } => n[21] = *count as f32,
                    EffectOption::Skip | EffectOption::Other => {}
                }
                sem_ref = semantics.as_ref();
            }
            RichLegalAction::Pass {
                unspent_active_don,
                available_play_count,
                available_activation_count,
                eligible_attack_count,
                ..
            } => {
                n[1] = *unspent_active_don as f32;
                n[2] = *available_play_count as f32;
                n[3] = *available_activation_count as f32;
                n[4] = *eligible_attack_count as f32;
            }
        }

        n[27] = 1.0;
        if !features.v8_inputs {
            if let RichLegalAction::ResolveEffect { option, .. } = action {
                let sz = match option {
                    EffectOption::Card { zone, .. } | EffectOption::FaceDown { zone, .. } => {
                        semantic_zone_index(zone)
                    }
                    _ => None,
                };
                if let Some(zi) = sz {
                    n[OPTION_V10_SOURCE_ZONE_COLUMN + zi] = 1.0;
                }
            }
            if let Some(sem) = sem_ref {
                apply_semantics(n, &mut p1, &mut p2, action.type_str(), kind, sem, &index, assets);
            }
        }

        options[base] = type_index(action.type_str()) as f32;
        options[base + 1] = kind_index(kind) as f32;
        options[base + 2] = p1 as f32;
        options[base + 3] = p2 as f32;
        options[base + 4] = card_row as f32;
    }

    CompactEncoded {
        cards_count: cards.len() / card_w,
        card_width: card_w,
        global,
        cards,
        options,
        options_count: offered.len(),
        option_width: opt_w,
    }
}
