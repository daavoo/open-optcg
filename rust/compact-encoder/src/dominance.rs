use crate::assets::CompactAssets;
use crate::history::turn_start;
use crate::observe::ObservationView;
use crate::types::{EffectDuration, EffectOption, RichLegalAction};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::history::HistoryEvent;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{GameState, Phase};
use open_optcg_engine::static_dsl::CardCategory;

pub fn is_aside_counter(action: &RichLegalAction) -> bool {
    matches!(
        action,
        RichLegalAction::Counter {
            target_instance_id: Some(_),
            ..
        }
    )
}

fn is_legacy_rest_attack_trigger(cn: &str) -> bool {
    matches!(cn, "ST32-003" | "EB04-026")
}

fn leader_base_power_payment(cn: &str) -> Option<i64> {
    if cn == "ST26-005" {
        Some(7000)
    } else {
        None
    }
}

fn defending_leader_debuff(cn: &str) -> Option<i64> {
    if cn == "OP17-058" {
        Some(2000)
    } else {
        None
    }
}

fn has_when_attacking(db: &CardDb, cn: &str) -> bool {
    db.get(cn)
        .is_some_and(|d| d.rules.clauses.iter().any(|c| c.contains("When Attacking")))
}

pub(crate) fn is_doomed_attack(
    action: &RichLegalAction,
    obs: &ObservationView,
    db: &CardDb,
    assets: &CompactAssets,
) -> bool {
    let RichLegalAction::Attack {
        attacker_instance_id,
        counter_shortfall,
        attacker_is_leader,
        when_attacking_inert,
        ..
    } = action
    else {
        return false;
    };
    if *counter_shortfall != 0 {
        return false;
    }
    if *attacker_is_leader {
        let leader_num = &obs.self_leader.card_number;
        if leader_num == "OP11-062" {
            return false;
        }
        if let Some(def) = db.get(leader_num) {
            if def.colors.iter().any(|c| c == "Green") {
                return false;
            }
        }
        if !*when_attacking_inert && has_when_attacking(db, leader_num) {
            return false;
        }
        let own_lw = &assets.dominance.leader_watcher_cards;
        if obs
            .self_board
            .iter()
            .any(|c| !c.negated && own_lw.contains(&c.card_number))
            || obs
                .self_stage
                .as_ref()
                .is_some_and(|s| own_lw.contains(&s.card_number))
        {
            return false;
        }
        let opp_ar = &assets.dominance.on_opponent_attack_cards;
        return opp_ar.contains(&obs.opp_leader.card_number)
            || obs
                .opp_board
                .iter()
                .any(|c| !c.negated && opp_ar.contains(&c.card_number))
            || obs
                .opp_stage
                .as_ref()
                .is_some_and(|s| opp_ar.contains(&s.card_number));
    }
    let Some(attacker) = obs
        .self_board
        .iter()
        .find(|c| &c.instance_id == attacker_instance_id)
    else {
        return false;
    };
    if attacker.negated {
        return true;
    }
    if assets
        .dominance
        .self_when_rested_cards
        .contains(&attacker.card_number)
        || is_legacy_rest_attack_trigger(&attacker.card_number)
    {
        return false;
    }
    *when_attacking_inert || !has_when_attacking(db, &attacker.card_number)
}

pub(crate) fn is_wasted_counter(action: &RichLegalAction, offered: &[RichLegalAction], obs: &ObservationView) -> bool {
    if !matches!(action, RichLegalAction::Counter { .. }) {
        return false;
    }
    let Some(battle) = &obs.active_battle else {
        return false;
    };
    if battle.counter_shortfall == 0 {
        return false;
    }
    let mut reachable = 0i64;
    for o in offered {
        if matches!(o, RichLegalAction::Pass { .. }) || is_aside_counter(o) {
            continue;
        }
        match o {
            RichLegalAction::Counter { counter_power, .. } => reachable += *counter_power,
            _ => return false,
        }
    }
    reachable < battle.counter_shortfall
}

pub(crate) fn is_lethal_counter_pass(
    action: &RichLegalAction,
    offered: &[RichLegalAction],
    state: &GameState,
    obs: &ObservationView,
    assets: &CompactAssets,
) -> bool {
    if !matches!(action, RichLegalAction::Pass { .. }) || state.phase != Phase::Counter {
        return false;
    }
    if obs.self_life_count > 0 {
        return false;
    }
    let Some(battle) = &obs.active_battle else {
        return false;
    };
    if battle.counter_shortfall == 0
        || battle.target_instance_id != format!("{}-leader", obs.viewer.as_str())
    {
        return false;
    }
    if obs
        .self_board
        .iter()
        .any(|c| !c.negated && assets.dominance.damage_replacement_cards.contains(&c.card_number))
    {
        return false;
    }
    let mut char_reachable = 0i64;
    for o in offered {
        if matches!(o, RichLegalAction::Pass { .. }) || is_aside_counter(o) {
            continue;
        }
        match o {
            RichLegalAction::Counter { counter_power, .. } => char_reachable += *counter_power,
            RichLegalAction::ActivateCounterEvent {
                counter_power: Some(cp),
                ..
            } if *cp >= battle.counter_shortfall => return true,
            _ => {}
        }
    }
    char_reachable >= battle.counter_shortfall
}

pub(crate) fn is_spent_leader_override(
    action: &RichLegalAction,
    state: &GameState,
    obs: &ObservationView,
    assets: &CompactAssets,
) -> bool {
    let RichLegalAction::ResolveEffect {
        source_card_number,
        option: EffectOption::Confirm { choice: "apply" },
        cost: Some(cost),
        ..
    } = action
    else {
        return false;
    };
    let Some(value) = leader_base_power_payment(source_card_number) else {
        return false;
    };
    let Some(returned) = cost.returns_don else {
        return false;
    };
    if returned == 0 || obs.turn_player != obs.viewer {
        return false;
    }
    let leader_id = format!("{}-leader", obs.viewer.as_str());
    let start = turn_start(&state.history, obs.viewer);
    let already_paid = state.history[start..].iter().any(|ev| {
        matches!(
            ev,
            HistoryEvent::BasePowerSet {
                target_instance_id,
                source_card_number: scn,
                base_power,
            } if target_instance_id == &leader_id
                && scn == source_card_number
                && *base_power == value
        )
    });
    if !already_paid {
        return false;
    }
    if ((obs.self_active_don + obs.self_rested_don) as i64) < returned {
        return false;
    }
    let readers = &assets.dominance.don_count_readers;
    if readers.reactions.contains(&obs.self_leader.card_number)
        && !obs.self_leader.leader_reaction_spent
    {
        return false;
    }
    let in_play_matches = |set: &open_optcg_engine::fx::FxHashSet<String>| {
        obs.self_board.iter().any(|c| set.contains(&c.card_number))
            || obs
                .self_stage
                .as_ref()
                .is_some_and(|s| set.contains(&s.card_number))
    };
    if in_play_matches(&readers.reactions) {
        return false;
    }
    if readers.ceilings.contains(&obs.self_leader.card_number)
        || in_play_matches(&readers.ceilings)
        || obs
            .self_hand
            .iter()
            .any(|c| readers.ceilings.contains(&c.card_number))
    {
        return false;
    }
    let mut ramp_demand = *readers.ramps.get(&obs.self_leader.card_number).unwrap_or(&0);
    for c in &obs.self_board {
        ramp_demand += *readers.ramps.get(&c.card_number).unwrap_or(&0);
    }
    if let Some(ref st) = obs.self_stage {
        ramp_demand += *readers.ramps.get(&st.card_number).unwrap_or(&0);
    }
    for c in &obs.self_hand {
        ramp_demand += *readers.ramps.get(&c.card_number).unwrap_or(&0);
    }
    if ramp_demand > obs.self_don_deck_count as i64 {
        return false;
    }
    let opp_watching = readers.opponent.contains(&obs.opp_leader.card_number)
        || obs
            .opp_board
            .iter()
            .any(|c| readers.opponent.contains(&c.card_number))
        || obs
            .opp_stage
            .as_ref()
            .is_some_and(|s| readers.opponent.contains(&s.card_number));
    !opp_watching
}

pub(crate) fn is_debuff_for_a_decided_battle(
    action: &RichLegalAction,
    obs: &ObservationView,
    db: &CardDb,
) -> bool {
    let RichLegalAction::ResolveEffect {
        source_card_number,
        option: EffectOption::Confirm { choice: "apply" },
        ..
    } = action
    else {
        return false;
    };
    let Some(amount) = defending_leader_debuff(source_card_number) else {
        return false;
    };
    let Some(battle) = &obs.active_battle else {
        return false;
    };
    if obs.turn_player == obs.viewer {
        return false;
    }
    if battle.attacker_instance_id == format!("{}-leader", obs.turn_player.as_str()) {
        return true;
    }
    if obs
        .self_board
        .iter()
        .any(|c| !c.rested && c.effective_keywords[0])
    {
        return false;
    }
    if obs
        .self_hand
        .iter()
        .any(|c| db.get(&c.card_number).is_some_and(|d| d.category == CardCategory::Event))
    {
        return false;
    }
    let counters: i64 = obs.self_hand.iter().map(|c| c.current_counter).sum();
    battle.attack_power - amount >= battle.target_power + battle.counter_power + counters
}

pub(crate) fn is_no_op_activation(action: &RichLegalAction) -> bool {
    matches!(
        action,
        RichLegalAction::ActivateMain {
            changes_nothing: true,
            cost: None,
            ..
        }
    )
}

pub(crate) fn is_redundant_modal_keyword_grant(action: &RichLegalAction, obs: &ObservationView) -> bool {
    let RichLegalAction::ResolveEffect {
        option: EffectOption::Mode { .. },
        semantics: Some(sem),
        ..
    } = action
    else {
        return false;
    };
    if sem.keywords == 0 {
        return false;
    }
    let Some(ref target_id) = sem.target_instance_id else {
        return false;
    };
    if matches!(
        sem.duration,
        Some(EffectDuration::MultiTurn | EffectDuration::Permanent)
    ) {
        return false;
    }
    if sem.power_delta.is_some()
        || sem.sets_base_power
        || sem.cost_delta.is_some()
        || sem.ramps.is_some()
        || sem.don_gift.is_some()
        || sem.cost.as_ref().is_some_and(|c| !c.is_empty())
        || sem.denies_opponent_don != 0
        || sem.deals_life_damage != 0
        || sem.destination.is_some()
        || sem.restrictions != 0
        || sem.replacement_polarity != 0
        || sem.counter_protects_target != 0
        || sem.extra_turn
        || sem.redirects_attack
        || sem.plays_rested
        || sem.has_non_keyword_payoff()
    {
        return false;
    }
    let is_own_leader = target_id == &format!("{}-leader", obs.viewer.as_str());
    let board_card = if is_own_leader {
        None
    } else {
        obs.self_board.iter().find(|c| &c.instance_id == target_id)
    };
    if !is_own_leader && board_card.is_none() {
        return false;
    }
    let effective = if is_own_leader {
        obs.self_leader.effective_keywords
    } else {
        board_card.unwrap().effective_keywords
    };
    let not_sick = is_own_leader || board_card.unwrap().played_turn < obs.turn;
    for i in 0..6 {
        if (sem.keywords & (1 << i)) == 0 {
            continue;
        }
        let satisfied = match i {
            1 => not_sick || effective[1],
            2 => not_sick || effective[1] || effective[2],
            idx => effective[idx],
        };
        if !satisfied {
            return false;
        }
    }
    true
}

pub fn filter_pruned_actions<'a>(
    actions: &'a [RichLegalAction],
    state: &GameState,
    obs: &ObservationView,
    db: &CardDb,
    assets: &CompactAssets,
) -> Vec<&'a RichLegalAction> {
    let mut kept = Vec::with_capacity(actions.len());
    for a in actions {
        let pruned = is_aside_counter(a)
            || is_doomed_attack(a, obs, db, assets)
            || is_wasted_counter(a, actions, obs)
            || is_lethal_counter_pass(a, actions, state, obs, assets)
            || is_spent_leader_override(a, state, obs, assets)
            || is_debuff_for_a_decided_battle(a, obs, db)
            || is_no_op_activation(a)
            || is_redundant_modal_keyword_grant(a, obs);
        if !pruned {
            kept.push(a);
        }
    }
    if kept.is_empty() {
        actions.iter().collect()
    } else {
        kept
    }
}

pub fn _unused(_p: PlayerId) {}
