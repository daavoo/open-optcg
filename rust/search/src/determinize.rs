use open_optcg_compact::types::{EffectOption, RichLegalAction};
use open_optcg_compact::CompactAssets;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::fx::{FxHashMap, FxHashSet};
use open_optcg_engine::history::HistoryEvent;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{CardInstance, GameState, PendingEffect};
use open_optcg_engine::rng::{next_int, seed_rng, shuffle, RngState};
use open_optcg_engine::static_dsl::CardCategory;

/// Extract `(instance_id, card_number)` pairs of opponent hand cards that were
/// publicly revealed to `viewer` in `history` and have not yet left hand.
fn known_opponent_hand_with_ids(
    history: &[HistoryEvent],
    viewer: PlayerId,
) -> FxHashMap<String, String> {
    let opponent = viewer.opponent();
    let mut known: Vec<(String, String)> = Vec::new();
    for ev in history {
        match ev {
            HistoryEvent::CardMoved {
                player_id,
                card_instance_id,
                card_number,
                from,
                to,
                identity_visible_to,
            } if *player_id == opponent => {
                let redacted = identity_visible_to.is_some_and(|v| v != viewer);
                let vis_id = if redacted {
                    None
                } else {
                    card_instance_id.as_deref()
                };
                let vis_cn = if redacted {
                    None
                } else {
                    card_number.as_deref()
                };
                if let (true, None, Some(id), Some(cn)) =
                    (to == "hand", identity_visible_to, vis_id, vis_cn)
                {
                    if let Some((_, slot)) = known.iter_mut().find(|(k, _)| k == id) {
                        slot.clear();
                        slot.push_str(cn);
                    } else {
                        known.push((id.to_string(), cn.to_string()));
                    }
                } else if from == "hand" {
                    if let Some(id) = vis_id {
                        known.retain(|(k, _)| k != id);
                    }
                }
            }
            HistoryEvent::CardPlayed {
                player_id,
                card_instance_id,
                ..
            } if *player_id == opponent => {
                known.retain(|(k, _)| k != card_instance_id);
            }
            HistoryEvent::CounterUsed {
                player_id,
                card_number,
            }
            | HistoryEvent::EventActivated {
                player_id,
                card_number,
            } if *player_id == opponent => {
                if let Some(pos) = known.iter().position(|(_, held)| held == card_number) {
                    known.remove(pos);
                }
            }
            _ => {}
        }
    }
    known.into_iter().collect()
}

fn collect_json_strings(val: &serde_json::Value, out: &mut FxHashSet<String>) {
    match val {
        serde_json::Value::String(s) => {
            out.insert(s.clone());
        }
        serde_json::Value::Array(arr) => {
            for item in arr {
                collect_json_strings(item, out);
            }
        }
        serde_json::Value::Object(map) => {
            for v in map.values() {
                collect_json_strings(v, out);
            }
        }
        _ => {}
    }
}

/// Collect all instance IDs referenced by public zones, active effects/triggers,
/// once-per-turn markers, or offered root action IDs so determinization never
/// invalidates an offered root `action_id` or creates duplicate instance IDs.
fn collect_referenced_instance_ids(
    state: &GameState,
    viewer: PlayerId,
    offered: &[&RichLegalAction],
) -> FxHashSet<String> {
    let mut refs = FxHashSet::default();
    let me = state.players.get(viewer);
    for c in &me.hand {
        refs.insert(c.instance_id.clone());
    }
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        for c in &p.board {
            refs.insert(c.instance_id.clone());
        }
        if let Some(ref st) = p.stage {
            refs.insert(st.instance_id.clone());
        }
        for c in &p.trash {
            refs.insert(c.instance_id.clone());
        }
        for c in &p.life {
            if c.face_up == Some(true) {
                refs.insert(c.instance_id.clone());
            }
        }
    }
    if let Some(ref pe) = state.pending_effect {
        if let Ok(v) = serde_json::to_value(pe) {
            collect_json_strings(&v, &mut refs);
        }
    }
    if let Some(ref pt) = state.pending_trigger {
        if pt.player_id == viewer {
            refs.insert(pt.card.instance_id.clone());
        }
    }
    if let Some(ref atk) = state.active_attack {
        refs.insert(atk.attacker_instance_id.clone());
        refs.insert(atk.target_instance_id.clone());
    }
    if let Some(ref negs) = state.negated_effects {
        for n in negs {
            refs.insert(n.instance_id.clone());
        }
    }
    for opt in &state.once_per_turn {
        for part in opt.split(':') {
            refs.insert(part.to_string());
        }
    }
    for act in offered {
        refs.insert(act.action_id().to_string());
        for part in act.action_id().split(':') {
            refs.insert(part.to_string());
        }
        if let RichLegalAction::ResolveEffect {
            option: EffectOption::Card { instance_id, .. },
            ..
        } = act
        {
            refs.insert(instance_id.clone());
        }
    }
    refs
}

fn fresh_det_id(prefix: &str, slot: usize, used: &mut FxHashSet<String>) -> String {
    let base = format!("{prefix}-{slot}");
    if used.insert(base.clone()) {
        return base;
    }
    let mut salt = 1usize;
    loop {
        let candidate = format!("{prefix}-{slot}-{salt}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        salt += 1;
    }
}

fn sample_opponent_unknown_cards(
    opp_leader: &str,
    needed: usize,
    already_seen: &FxHashMap<String, i32>,
    db: &CardDb,
    assets: &CompactAssets,
    mut rng: RngState,
) -> (Vec<String>, RngState) {
    if needed == 0 {
        return (Vec::new(), rng);
    }
    let mut counts = already_seen.clone();
    let mut weighted_tickets: Vec<(String, u32)> = Vec::new();

    if let Some(priors) = assets.leader_priors.get(opp_leader) {
        let mut sorted_priors: Vec<(&str, f32)> =
            priors.iter().map(|(c, w)| (c.as_str(), *w)).collect();
        sorted_priors.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        for (cn, avg_copies) in sorted_priors {
            let Some(def) = db.cards.get(cn) else {
                continue;
            };
            if def.category == CardCategory::Leader {
                continue;
            }
            let seen = counts.get(cn).copied().unwrap_or(0);
            let avail = (4 - seen).max(0);
            if avail == 0 {
                continue;
            }
            let rem_expect = (avg_copies - seen as f32).max(0.15);
            let weight = ((rem_expect * 100.0).round() as u32).max(1);
            for _ in 0..avail {
                weighted_tickets.push((cn.to_string(), weight));
            }
        }
    }

    let mut sampled = Vec::with_capacity(needed);
    while sampled.len() < needed && !weighted_tickets.is_empty() {
        let total_w: u64 = weighted_tickets.iter().map(|(_, w)| *w as u64).sum();
        if total_w == 0 {
            break;
        }
        let max_u32 = total_w.min(u32::MAX as u64) as u32;
        let (next_r, roll) = next_int(rng, max_u32);
        rng = next_r;
        let mut acc = 0u64;
        let mut chosen_idx = weighted_tickets.len() - 1;
        for (idx, (_, w)) in weighted_tickets.iter().enumerate() {
            acc += *w as u64;
            if (roll as u64) < acc {
                chosen_idx = idx;
                break;
            }
        }
        let (cn, _) = weighted_tickets.swap_remove(chosen_idx);
        *counts.entry(cn.clone()).or_insert(0) += 1;
        sampled.push(cn);
    }

    // Fallback when leader_priors is absent or smaller than `needed`: fill with
    // color-matched (then any) non-Leader cards in deterministic card_number order.
    if sampled.len() < needed {
        let leader_colors: Vec<String> = db
            .cards
            .get(opp_leader)
            .map(|d| d.colors.clone())
            .unwrap_or_default();
        let mut all_codes: Vec<&str> = db
            .cards
            .iter()
            .filter(|(_, def)| def.category != CardCategory::Leader)
            .map(|(k, _)| k.as_str())
            .collect();
        all_codes.sort_unstable();

        for pass in 0..2 {
            for cn in &all_codes {
                if sampled.len() >= needed {
                    break;
                }
                if pass == 0 && !leader_colors.is_empty() {
                    let def = &db.cards[*cn];
                    if !def.colors.iter().any(|c| leader_colors.contains(c)) {
                        continue;
                    }
                }
                let used = counts.get(*cn).copied().unwrap_or(0);
                let avail = (4 - used).max(0) as usize;
                let take = avail.min(needed - sampled.len());
                if take > 0 {
                    *counts.entry((*cn).to_string()).or_insert(0) += take as i32;
                    for _ in 0..take {
                        sampled.push((*cn).to_string());
                    }
                }
            }
        }
    }

    shuffle(&sampled, rng)
}

/// Produce a determinized `GameState` from `viewer`'s information set (`world_index`).
///
/// Never reads hidden information withheld by `observe(state, viewer)`:
/// - `state.seed`, `state.rng_state`, and `state.recorded_shuffles` are replaced
///   using a seed derived exclusively from observable state + `world_index`.
/// - Unrevealed opponent hand, deck, and face-down life cards are reconstructed
///   solely from `CompactAssets.leader_priors` + public board/trash/revealed history.
/// - Viewer's unpinned deck and face-down life cards are sorted before shuffling so
///   their true order in `state` cannot leak into search.
/// - Private opponent `HistoryEvent::CardMoved` entries in `history` are redacted.
pub fn determinize_for_viewer(
    state: &GameState,
    viewer: PlayerId,
    offered: &[&RichLegalAction],
    own_deck: Option<&FxHashMap<String, i32>>,
    db: &CardDb,
    assets: &CompactAssets,
    world_index: u64,
) -> GameState {
    let opp = viewer.opponent();
    let mut copy = state.clone();
    copy.fast_events = true;
    copy.events.clear();
    copy.recorded_shuffles = None;

    // Redact private history events not visible to `viewer`.
    for ev in &mut copy.history {
        if let HistoryEvent::CardMoved {
            identity_visible_to,
            card_instance_id,
            card_number,
            ..
        } = ev
        {
            if identity_visible_to.is_some_and(|v| v != viewer) {
                *card_instance_id = None;
                *card_number = None;
            }
        }
    }

    let observable_seed = format!(
        "det:{}:{}:{}:{}:{:?}:{}:{}:{}:{}:{}:{}:{}:{}:{}",
        viewer.as_str(),
        copy.turn,
        copy.turn_player_id.as_str(),
        copy.active_player.as_str(),
        copy.phase,
        copy.revision,
        copy.players.get(viewer).leader_card_number,
        copy.players.get(opp).leader_card_number,
        copy.players.get(viewer).hand.len(),
        copy.players.get(viewer).deck.len(),
        copy.players.get(viewer).life.len(),
        copy.players.get(opp).hand.len(),
        copy.players.get(opp).life.len(),
        world_index,
    );
    copy.seed = observable_seed.clone();
    let mut rng = seed_rng(&observable_seed);

    // Map of instance_id -> card_number explicitly revealed in current offered options.
    let mut revealed_in_offered: FxHashMap<String, String> = FxHashMap::default();
    for act in offered {
        if let RichLegalAction::ResolveEffect {
            option:
                EffectOption::Card {
                    instance_id,
                    card_number,
                    ..
                },
            ..
        } = act
        {
            revealed_in_offered.insert(instance_id.clone(), card_number.clone());
        }
    }

    let known_opp_hand = known_opponent_hand_with_ids(&copy.history, viewer);
    let referenced_ids = collect_referenced_instance_ids(&copy, viewer, offered);
    let mut used_ids = referenced_ids.clone();

    // Validate top-of-deck knowledge strictly against current top card (matching observe()).
    let valid_own_top: Option<String> = {
        let me = copy.players.get(viewer);
        match (&me.known_own_deck_top, me.deck.first()) {
            (Some(k), Some(top)) if k.instance_id == top.instance_id => Some(k.card_number.clone()),
            _ => None,
        }
    };
    let valid_opp_top: Option<String> = {
        let me = copy.players.get(viewer);
        let them = copy.players.get(opp);
        match (&me.known_opponent_deck_top, them.deck.first()) {
            (Some(k), Some(top)) if k.instance_id == top.instance_id => Some(k.card_number.clone()),
            _ => None,
        }
    };

    // --- 1. Viewer's own hidden zones (deck + face-down life) ---
    {
        // Count viewer's visible + pinned cards to reconstruct remaining pool from `own_deck` when available.
        let mut visible_self_counts: FxHashMap<String, i32> = FxHashMap::default();
        let mut bump = |cn: &str| {
            *visible_self_counts.entry(cn.to_string()).or_insert(0) += 1;
        };
        let me_ro = copy.players.get(viewer);
        for c in &me_ro.hand {
            bump(&c.card_number);
        }
        for c in &me_ro.board {
            bump(&c.card_number);
        }
        if let Some(ref st) = me_ro.stage {
            bump(&st.card_number);
        }
        for c in &me_ro.trash {
            bump(&c.card_number);
        }
        // Pending cards owned by viewer (CharacterAreaReplacement / PendingTrigger).
        let mut cur_pe = copy.pending_effect.as_ref();
        while let Some(pe) = cur_pe {
            match pe {
                PendingEffect::CharacterAreaReplacement {
                    player_id, card, ..
                } if *player_id == viewer => {
                    bump(&card.card_number);
                    cur_pe = None;
                }
                PendingEffect::ReturnDon { displaced, .. } => {
                    cur_pe = displaced.as_deref();
                }
                _ => cur_pe = None,
            }
        }
        if let Some(ref trig) = copy.pending_trigger {
            if trig.player_id == viewer {
                bump(&trig.card.card_number);
            }
        }

        let mut unpinned_deck_indices = Vec::new();
        let mut unpinned_life_indices = Vec::new();
        let mut fallback_pool = Vec::new();

        for (idx, c) in me_ro.deck.iter().enumerate() {
            if idx == 0 && valid_own_top.is_some() {
                bump(valid_own_top.as_deref().unwrap());
            } else if let Some(cn) = revealed_in_offered.get(&c.instance_id) {
                bump(cn);
            } else {
                unpinned_deck_indices.push(idx);
                fallback_pool.push(c.card_number.clone());
            }
        }
        for (idx, c) in me_ro.life.iter().enumerate() {
            if c.face_up == Some(true) {
                bump(&c.card_number);
            } else if let Some(cn) = revealed_in_offered.get(&c.instance_id) {
                bump(cn);
            } else {
                unpinned_life_indices.push(idx);
                fallback_pool.push(c.card_number.clone());
            }
        }

        let total_unpinned = unpinned_deck_indices.len() + unpinned_life_indices.len();
        let mut self_pool: Vec<String> = Vec::with_capacity(total_unpinned);
        if let Some(deck_map) = own_deck {
            let mut keys: Vec<&String> = deck_map.keys().collect();
            keys.sort_unstable();
            for k in keys {
                let total = deck_map[k];
                let vis = visible_self_counts.get(k).copied().unwrap_or(0);
                for _ in 0..(total - vis).max(0) {
                    self_pool.push(k.clone());
                }
            }
        }
        if self_pool.len() != total_unpinned {
            fallback_pool.sort_unstable();
            self_pool = fallback_pool;
        }
        let (shuffled_self, next_r) = shuffle(&self_pool, rng);
        rng = next_r;

        let me = copy.players.get_mut(viewer);
        if let Some(ref cn) = valid_own_top {
            if let Some(top) = me.deck.first_mut() {
                top.card_number = cn.clone();
                if !referenced_ids.contains(&top.instance_id) {
                    top.instance_id =
                        fresh_det_id(&format!("det-{}-top", viewer.as_str()), 0, &mut used_ids);
                }
                me.known_own_deck_top = Some(CardInstance {
                    instance_id: top.instance_id.clone(),
                    card_number: top.card_number.clone(),
                    face_up: None,
                });
            }
        } else {
            me.known_own_deck_top = None;
        }

        let mut cursor = 0usize;
        for idx in unpinned_deck_indices {
            let slot = &mut me.deck[idx];
            slot.card_number = shuffled_self[cursor].clone();
            cursor += 1;
            if !referenced_ids.contains(&slot.instance_id) {
                slot.instance_id =
                    fresh_det_id(&format!("det-{}-deck", viewer.as_str()), idx, &mut used_ids);
            }
        }
        for idx in unpinned_life_indices {
            let slot = &mut me.life[idx];
            slot.card_number = shuffled_self[cursor].clone();
            cursor += 1;
            slot.face_up = None;
            if !referenced_ids.contains(&slot.instance_id) {
                slot.instance_id =
                    fresh_det_id(&format!("det-{}-life", viewer.as_str()), idx, &mut used_ids);
            }
        }
    }

    // --- 2. Opponent's hidden zones (hand + deck + face-down life) ---
    {
        let mut opp_seen: FxHashMap<String, i32> = FxHashMap::default();
        let mut bump_opp = |cn: &str| {
            *opp_seen.entry(cn.to_string()).or_insert(0) += 1;
        };
        let them_ro = copy.players.get(opp);
        let opp_leader = them_ro.leader_card_number.clone();
        for c in &them_ro.board {
            bump_opp(&c.card_number);
        }
        if let Some(ref st) = them_ro.stage {
            bump_opp(&st.card_number);
        }
        for c in &them_ro.trash {
            bump_opp(&c.card_number);
        }
        let mut cur_pe = copy.pending_effect.as_ref();
        while let Some(pe) = cur_pe {
            match pe {
                PendingEffect::CharacterAreaReplacement {
                    player_id, card, ..
                } if *player_id == opp => {
                    bump_opp(&card.card_number);
                    cur_pe = None;
                }
                PendingEffect::ReturnDon { displaced, .. } => {
                    cur_pe = displaced.as_deref();
                }
                _ => cur_pe = None,
            }
        }
        // Note: if opponent has a hidden pending_trigger (`active_player == opp`),
        // `determinize_for_viewer` is called for `viewer`; if `pt.player_id == opp`,
        // we only pin it if `viewer == opp` (impossible here). Otherwise replace it too!
        let opp_hidden_trigger = copy
            .pending_trigger
            .as_ref()
            .is_some_and(|pt| pt.player_id == opp);

        let mut unpinned_hand_indices = Vec::new();
        let mut unpinned_deck_indices = Vec::new();
        let mut unpinned_life_indices = Vec::new();

        for (idx, c) in them_ro.hand.iter().enumerate() {
            if let Some(cn) = revealed_in_offered
                .get(&c.instance_id)
                .or_else(|| known_opp_hand.get(&c.instance_id))
            {
                bump_opp(cn);
            } else {
                unpinned_hand_indices.push(idx);
            }
        }
        for (idx, c) in them_ro.deck.iter().enumerate() {
            if idx == 0 && valid_opp_top.is_some() {
                bump_opp(valid_opp_top.as_deref().unwrap());
            } else if let Some(cn) = revealed_in_offered.get(&c.instance_id) {
                bump_opp(cn);
            } else {
                unpinned_deck_indices.push(idx);
            }
        }
        for (idx, c) in them_ro.life.iter().enumerate() {
            if c.face_up == Some(true) {
                bump_opp(&c.card_number);
            } else if let Some(cn) = revealed_in_offered.get(&c.instance_id) {
                bump_opp(cn);
            } else {
                unpinned_life_indices.push(idx);
            }
        }

        let unknown_needed = unpinned_hand_indices.len()
            + unpinned_deck_indices.len()
            + unpinned_life_indices.len()
            + usize::from(opp_hidden_trigger);

        let (sampled_opp, next_r) =
            sample_opponent_unknown_cards(&opp_leader, unknown_needed, &opp_seen, db, assets, rng);
        rng = next_r;

        let mut cursor = 0usize;
        let new_opp_top_card: Option<CardInstance>;
        {
            let them = copy.players.get_mut(opp);
            them.known_own_deck_top = None;
            them.known_opponent_deck_top = None;

            for slot in them.hand.iter_mut() {
                if let Some(cn) = revealed_in_offered
                    .get(&slot.instance_id)
                    .or_else(|| known_opp_hand.get(&slot.instance_id))
                {
                    slot.card_number = cn.clone();
                }
            }
            for idx in unpinned_hand_indices {
                let slot = &mut them.hand[idx];
                slot.card_number = sampled_opp[cursor].clone();
                cursor += 1;
                if !referenced_ids.contains(&slot.instance_id) {
                    slot.instance_id =
                        fresh_det_id(&format!("det-{}-hand", opp.as_str()), idx, &mut used_ids);
                }
            }

            if let Some(ref cn) = valid_opp_top {
                if let Some(top) = them.deck.first_mut() {
                    top.card_number = cn.clone();
                    if !referenced_ids.contains(&top.instance_id) {
                        top.instance_id =
                            fresh_det_id(&format!("det-{}-top", opp.as_str()), 0, &mut used_ids);
                    }
                    new_opp_top_card = Some(CardInstance {
                        instance_id: top.instance_id.clone(),
                        card_number: top.card_number.clone(),
                        face_up: None,
                    });
                } else {
                    new_opp_top_card = None;
                }
            } else {
                new_opp_top_card = None;
            }

            for idx in unpinned_deck_indices {
                let slot = &mut them.deck[idx];
                slot.card_number = sampled_opp[cursor].clone();
                cursor += 1;
                if !referenced_ids.contains(&slot.instance_id) {
                    slot.instance_id =
                        fresh_det_id(&format!("det-{}-deck", opp.as_str()), idx, &mut used_ids);
                }
            }

            for idx in unpinned_life_indices {
                let slot = &mut them.life[idx];
                slot.card_number = sampled_opp[cursor].clone();
                cursor += 1;
                slot.face_up = None;
                if !referenced_ids.contains(&slot.instance_id) {
                    slot.instance_id =
                        fresh_det_id(&format!("det-{}-life", opp.as_str()), idx, &mut used_ids);
                }
            }
        }

        copy.players.get_mut(viewer).known_opponent_deck_top = new_opp_top_card;

        if opp_hidden_trigger {
            if let Some(ref mut trig) = copy.pending_trigger {
                trig.card.card_number = sampled_opp[cursor].clone();
                if !referenced_ids.contains(&trig.card.instance_id) {
                    trig.card.instance_id =
                        fresh_det_id(&format!("det-{}-trig", opp.as_str()), 0, &mut used_ids);
                }
            }
        }
    }

    copy.rng_state = rng;
    copy
}
