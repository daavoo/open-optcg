use crate::assets::CompactAssets;
use crate::types::{ActionCost, PAYOFF_KINDS};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::mechanic_conditions::{
    base_card_power, condition_matches, resolve_player_or_either, select_cards, SOURCE_BINDING,
};
use open_optcg_engine::mechanic_dsl::{
    AttachDonFrom, CardZone, EndOfTurnAction, GiveDonFrom, Keyword, MechanicContext,
    MechanicEffect, MechanicProgram, OneOrManyZones, PlayerRefOrEither, PlayerRefOrOwner,
};
use open_optcg_engine::model::GameState;
use std::collections::{BTreeMap, HashSet};

pub fn step_is_price_only(
    context: &MechanicContext,
    effect: &MechanicEffect,
    db: &CardDb,
) -> bool {
    match effect {
        MechanicEffect::ReturnDon { player, .. } | MechanicEffect::RestDon { player, .. } => {
            *player == PlayerRefOrEither::Self_
        }
        MechanicEffect::AttachDon { player, from, .. } => {
            *player == PlayerRefOrEither::Self_ && *from == AttachDonFrom::Active
        }
        MechanicEffect::GiveRestedDon { player, from, .. } => {
            *player == PlayerRefOrEither::Self_ && *from == Some(GiveDonFrom::Active)
        }
        MechanicEffect::Rest { binding } => {
            binding == SOURCE_BINDING && !db.when_rested.contains_key(&context.source.card_number)
        }
        MechanicEffect::Move { binding, to, .. } => {
            binding == SOURCE_BINDING
                && matches!(to.player, PlayerRefOrOwner::Self_ | PlayerRefOrOwner::Owner)
                && matches!(to.zone, CardZone::Trash | CardZone::Hand | CardZone::Deck)
        }
        _ => false,
    }
}

fn hand_cards_trashed_by(effect: &MechanicEffect) -> Option<i64> {
    let MechanicEffect::Choose {
        selector,
        bind,
        min,
        chooser,
        effect: inner_eff,
        ..
    } = effect
    else {
        return None;
    };
    if selector.player != Some(PlayerRefOrEither::Self_) {
        return None;
    }
    if !matches!(selector.zone, Some(OneOrManyZones::One(CardZone::Hand))) {
        return None;
    }
    if chooser.is_some() && *chooser != Some(PlayerRefOrEither::Self_) {
        return None;
    }
    let inner = match inner_eff.as_ref() {
        MechanicEffect::Sequence { effects } => effects.first()?,
        other => other,
    };
    if let MechanicEffect::Move {
        binding, to, ..
    } = inner
    {
        if binding == bind && to.zone == CardZone::Trash {
            return Some(*min);
        }
    }
    None
}

fn hand_payment(first: &MechanicEffect) -> Option<&MechanicEffect> {
    match first {
        MechanicEffect::Choose { .. } => Some(first),
        MechanicEffect::If {
            then,
            else_branch: Some(else_b),
            ..
        } => {
            if matches!(then.as_ref(), MechanicEffect::Choose { .. })
                && hand_cards_trashed_by(then).is_some()
                && hand_cards_trashed_by(else_b).is_some()
            {
                Some(then.as_ref())
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn cost_of_effect(effect: &MechanicEffect) -> Option<ActionCost> {
    let first = match effect {
        MechanicEffect::Sequence { effects } => effects.first()?,
        other => other,
    };
    if let MechanicEffect::ReturnDon { player, count, .. } = first {
        if *player == PlayerRefOrEither::Self_ {
            return Some(ActionCost {
                returns_don: Some(*count),
                ..Default::default()
            });
        }
    }
    if let MechanicEffect::RestDon { player, count } = first {
        if *player == PlayerRefOrEither::Self_ {
            return Some(ActionCost {
                rests_don: Some(*count),
                ..Default::default()
            });
        }
    }
    let payment = hand_payment(first)?;
    let trashed = hand_cards_trashed_by(payment)?;
    Some(ActionCost {
        trashes_from_hand: Some(trashed),
        ..Default::default()
    })
}

pub fn cost_of_program(program: &MechanicProgram) -> Option<ActionCost> {
    let mut effect = &program.effect;
    loop {
        match effect {
            MechanicEffect::If { then, .. } => effect = then.as_ref(),
            MechanicEffect::Optional { effect: inner, .. } => effect = inner.as_ref(),
            _ => break,
        }
    }
    cost_of_effect(effect)
}

pub fn don_added_by_program(program: &MechanicProgram) -> Option<(i64, i64)> {
    let mut active = 0i64;
    let mut rested = 0i64;
    fn walk(e: &MechanicEffect, active: &mut i64, rested: &mut i64) {
        match e {
            MechanicEffect::AddDon {
                player,
                count,
                rested: is_rested,
                ..
            } => {
                if *player != PlayerRefOrEither::Self_ {
                    return;
                }
                if *is_rested {
                    *rested += *count;
                } else {
                    *active += *count;
                }
            }
            MechanicEffect::Sequence { effects } => {
                for s in effects {
                    walk(s, active, rested);
                }
            }
            MechanicEffect::If { then, .. } => walk(then, active, rested),
            MechanicEffect::Optional { effect, .. }
            | MechanicEffect::Choose { effect, .. } => walk(effect, active, rested),
            _ => {}
        }
    }
    walk(&program.effect, &mut active, &mut rested);
    if active + rested > 0 {
        Some((active, rested))
    } else {
        None
    }
}

pub fn don_added_by_optional_payoff(effect: &MechanicEffect) -> Option<(i64, i64)> {
    let paid = if matches!(effect, MechanicEffect::Choose { .. })
        && hand_cards_trashed_by(effect).is_some()
    {
        if let MechanicEffect::Choose { effect: inner, .. } = effect {
            inner.as_ref()
        } else {
            effect
        }
    } else {
        effect
    };
    let single = [paid];
    let steps: Vec<&MechanicEffect> = match paid {
        MechanicEffect::Sequence { effects } => effects.iter().collect(),
        _ => single.to_vec(),
    };
    let mut active = 0i64;
    let mut rested = 0i64;
    for step in steps {
        match step {
            MechanicEffect::Move { to, .. } if to.zone == CardZone::Trash => continue,
            MechanicEffect::ReturnDon { player, .. } if *player == PlayerRefOrEither::Self_ => {
                continue
            }
            MechanicEffect::RestDon { player, .. } if *player == PlayerRefOrEither::Self_ => {
                continue
            }
            MechanicEffect::AddDon {
                player,
                count,
                rested: is_rested,
                ..
            } if *player == PlayerRefOrEither::Self_ => {
                if *is_rested {
                    rested += *count;
                } else {
                    active += *count;
                }
            }
            _ => return None,
        }
    }
    if active + rested > 0 {
        Some((active, rested))
    } else {
        None
    }
}

pub fn payoff_bit(name: &str) -> u32 {
    PAYOFF_KINDS
        .iter()
        .position(|&p| p == name)
        .map_or(0, |i| 1u32 << i)
}

fn collect_payoff(effect: &MechanicEffect, mask: &mut u32) {
    match effect {
        MechanicEffect::Sequence { effects } => {
            for s in effects {
                collect_payoff(s, mask);
            }
        }
        MechanicEffect::If {
            then, else_branch, ..
        } => {
            collect_payoff(then, mask);
            if let Some(eb) = else_branch {
                collect_payoff(eb, mask);
            }
        }
        MechanicEffect::Choice { branches, .. } => {
            for b in branches {
                if let Some(ref e) = b.effect {
                    collect_payoff(e, mask);
                }
            }
        }
        MechanicEffect::Optional { effect: inner, .. }
        | MechanicEffect::Select { effect: inner, .. }
        | MechanicEffect::Choose { effect: inner, .. }
        | MechanicEffect::PickFromHand { effect: inner, .. }
        | MechanicEffect::BindBattleTarget { effect: inner, .. }
        | MechanicEffect::ReturnDonChoice { effect: inner, .. }
        | MechanicEffect::AtEndOfTurnEffect { effect: inner, .. } => {
            collect_payoff(inner, mask);
        }
        MechanicEffect::RememberTarget { .. }
        | MechanicEffect::ShuffleDeck { .. }
        | MechanicEffect::SpendOncePerTurn { .. } => {}
        MechanicEffect::LookAt { .. }
        | MechanicEffect::Reveal { .. }
        | MechanicEffect::RevealDeckTop { .. }
        | MechanicEffect::OrderToBottom { .. } => *mask |= payoff_bit("search"),
        MechanicEffect::Draw { .. } => *mask |= payoff_bit("draw"),
        MechanicEffect::Play { .. } => *mask |= payoff_bit("play"),
        MechanicEffect::KnockOut { .. } => *mask |= payoff_bit("knock-out"),
        MechanicEffect::Update { rested, .. } => {
            *mask |= match rested {
                Some(false) => payoff_bit("set-active"),
                Some(true) => payoff_bit("rest"),
                None => payoff_bit("other"),
            };
        }
        MechanicEffect::AtEndOfTurn { action, .. } => {
            *mask |= if *action == EndOfTurnAction::SetActive {
                payoff_bit("set-active")
            } else {
                payoff_bit("to-deck")
            };
        }
        MechanicEffect::Rest { .. } | MechanicEffect::RestOpponentCards { .. } => {
            *mask |= payoff_bit("rest");
        }
        MechanicEffect::Move { to, .. } => {
            *mask |= match to.zone {
                CardZone::Hand => payoff_bit("to-hand"),
                CardZone::Life => payoff_bit("to-life"),
                CardZone::Deck => payoff_bit("to-deck"),
                CardZone::Trash => payoff_bit("trash"),
                _ => payoff_bit("other"),
            };
        }
        MechanicEffect::DeckTopToLifeAtEndOfTurn { .. } => *mask |= payoff_bit("to-life"),
        MechanicEffect::TrashTop { .. }
        | MechanicEffect::TrashHandDownTo { .. }
        | MechanicEffect::TrashLifeDownTo { .. } => *mask |= payoff_bit("trash"),
        MechanicEffect::ModifyPower { .. }
        | MechanicEffect::BattlePower { .. }
        | MechanicEffect::SetBasePower { .. }
        | MechanicEffect::SetLeaderBasePower { .. }
        | MechanicEffect::CopyPower { .. }
        | MechanicEffect::SwapBasePower { .. } => *mask |= payoff_bit("power"),
        MechanicEffect::ModifyCost { .. } | MechanicEffect::DiscountNextPlay { .. } => {
            *mask |= payoff_bit("cost");
        }
        MechanicEffect::GrantKeyword { .. }
        | MechanicEffect::GrantAttribute { .. }
        | MechanicEffect::GrantAttackActive { .. } => *mask |= payoff_bit("keyword"),
        MechanicEffect::AddDon { .. }
        | MechanicEffect::ActivateDon { .. }
        | MechanicEffect::AttachDon { .. }
        | MechanicEffect::GiveRestedDon { .. }
        | MechanicEffect::HoldDonFromRefresh { .. }
        | MechanicEffect::AddDonAtEndOfTurn { .. }
        | MechanicEffect::ActivateDonAtEndOfTurn { .. } => *mask |= payoff_bit("don"),
        MechanicEffect::Restrict { .. }
        | MechanicEffect::RestrictPlayer { .. }
        | MechanicEffect::Negate { .. }
        | MechanicEffect::DisableBlockers { .. } => *mask |= payoff_bit("restrict"),
        MechanicEffect::ReturnDon { .. }
        | MechanicEffect::ReturnGivenDon { .. }
        | MechanicEffect::RestDon { .. }
        | MechanicEffect::RestDonAtNextMain { .. }
        | MechanicEffect::EqualizeDonAtEndOfTurn { .. }
        | MechanicEffect::DealDamage { .. }
        | MechanicEffect::RedirectAttack { .. }
        | MechanicEffect::ExtraTurn { .. }
        | MechanicEffect::ActivateEvent { .. }
        | MechanicEffect::ActivateTrigger { .. }
        | MechanicEffect::InstallReplacement { .. } => *mask |= payoff_bit("other"),
    }
}

pub fn payoff_of_effect(effect: &MechanicEffect) -> u32 {
    let mut mask = 0u32;
    let has_cost = cost_of_effect(effect).is_some();
    match effect {
        MechanicEffect::Sequence { effects } => {
            if let Some((first, rest)) = effects.split_first() {
                if !has_cost {
                    for s in effects {
                        collect_payoff(s, &mut mask);
                    }
                } else if let Some(payment) = hand_payment(first) {
                    if let MechanicEffect::Choose { effect: inner, .. } = payment {
                        if let MechanicEffect::Sequence { effects: ie } = inner.as_ref() {
                            for s in ie.iter().skip(1) {
                                collect_payoff(s, &mut mask);
                            }
                        }
                    }
                    for s in rest {
                        collect_payoff(s, &mut mask);
                    }
                } else {
                    for s in rest {
                        collect_payoff(s, &mut mask);
                    }
                }
            }
        }
        _ => {
            if !has_cost {
                collect_payoff(effect, &mut mask);
            } else if let Some(MechanicEffect::Choose { effect: inner, .. }) = hand_payment(effect)
            {
                if let MechanicEffect::Sequence { effects: ie } = inner.as_ref() {
                    for s in ie.iter().skip(1) {
                        collect_payoff(s, &mut mask);
                    }
                }
            }
        }
    }
    mask
}

#[derive(Clone)]
pub struct Departed {
    pub instance_id: String,
    pub zone: CardZone,
}

fn remaining_candidates(
    state: &GameState,
    context: &MechanicContext,
    selector: &open_optcg_engine::mechanic_dsl::CardSelector,
    bindings: &BTreeMap<String, Vec<String>>,
    db: &CardDb,
    departed: Option<&Departed>,
) -> usize {
    let cards = select_cards(state, context, selector, bindings, db);
    let Some(dep) = departed else {
        return cards.len();
    };
    let in_dep_zone = match &selector.zone {
        Some(OneOrManyZones::One(z)) => *z == dep.zone,
        Some(OneOrManyZones::Many(zs)) => zs.contains(&dep.zone),
        None => false,
    };
    if in_dep_zone {
        return cards.len();
    }
    cards
        .iter()
        .filter(|c| c.instance_id != dep.instance_id)
        .count()
}

pub fn effect_selects_nothing(
    state: &GameState,
    context: &MechanicContext,
    effect: &MechanicEffect,
    bindings: &BTreeMap<String, Vec<String>>,
    db: &CardDb,
    departed: Option<&Departed>,
) -> bool {
    match effect {
        MechanicEffect::Choose { selector, min, .. } => {
            let c = remaining_candidates(state, context, selector, bindings, db, departed);
            c == 0 || (c as i64) < *min
        }
        MechanicEffect::Select { selector, .. } => {
            remaining_candidates(state, context, selector, bindings, db, departed) == 0
        }
        MechanicEffect::PickFromHand { player, .. } => {
            let pid = resolve_player_or_either(context, *player);
            state.players.get(pid).hand.is_empty()
        }
        MechanicEffect::Sequence { effects } => {
            let mut left = departed.cloned();
            let mut payoffs = 0usize;
            for step in effects {
                if step_is_price_only(context, step, db) {
                    if let MechanicEffect::Move { binding, to, .. } = step {
                        if binding == SOURCE_BINDING {
                            left = Some(Departed {
                                instance_id: context.source.instance_id.clone(),
                                zone: to.zone,
                            });
                        }
                    }
                    continue;
                }
                payoffs += 1;
                if !effect_selects_nothing(state, context, step, bindings, db, left.as_ref()) {
                    return false;
                }
            }
            payoffs > 0
        }
        MechanicEffect::Optional { effect: inner, .. } => {
            effect_selects_nothing(state, context, inner, bindings, db, departed)
        }
        MechanicEffect::Choice { branches, .. } => branches.iter().all(|b| {
            b.effect
                .as_ref()
                .is_none_or(|e| effect_selects_nothing(state, context, e, bindings, db, departed))
        }),
        MechanicEffect::If {
            condition,
            then,
            else_branch,
        } => {
            let taken = if condition_matches(state, context, condition, bindings, db) {
                Some(then.as_ref())
            } else {
                else_branch.as_deref()
            };
            taken.is_none_or(|t| effect_selects_nothing(state, context, t, bindings, db, departed))
        }
        _ => false,
    }
}

pub fn program_selects_nothing(
    state: &GameState,
    context: &MechanicContext,
    program: &MechanicProgram,
    db: &CardDb,
) -> bool {
    let mut bindings = BTreeMap::new();
    bindings.insert(
        SOURCE_BINDING.to_string(),
        vec![context.source.instance_id.clone()],
    );
    effect_selects_nothing(state, context, &program.effect, &bindings, db, None)
}

pub fn program_changes_nothing(
    state: &GameState,
    context: &MechanicContext,
    program: &MechanicProgram,
    db: &CardDb,
) -> bool {
    let mut bindings = BTreeMap::new();
    bindings.insert(
        SOURCE_BINDING.to_string(),
        vec![context.source.instance_id.clone()],
    );
    fn visit(
        state: &GameState,
        context: &MechanicContext,
        effect: &MechanicEffect,
        bindings: &BTreeMap<String, Vec<String>>,
        db: &CardDb,
    ) -> bool {
        match effect {
            MechanicEffect::Choose {
                selector,
                bind,
                min,
                effect: inner,
                ..
            } => {
                let candidates = select_cards(state, context, selector, bindings, db);
                if candidates.is_empty() || (candidates.len() as i64) < *min {
                    return true;
                }
                let MechanicEffect::SwapBasePower { first, second, .. } = inner.as_ref() else {
                    return false;
                };
                if first != bind || second.is_some() {
                    return false;
                }
                let mut powers: HashSet<Option<i64>> = HashSet::new();
                for c in &candidates {
                    powers.insert(base_card_power(state, &c.instance_id, db));
                }
                powers.len() == 1 && !powers.contains(&None)
            }
            MechanicEffect::Select { selector, .. } => {
                select_cards(state, context, selector, bindings, db).is_empty()
            }
            MechanicEffect::Sequence { effects } => {
                effects.iter().all(|s| visit(state, context, s, bindings, db))
            }
            MechanicEffect::If {
                condition,
                then,
                else_branch,
            } => {
                let taken = if condition_matches(state, context, condition, bindings, db) {
                    Some(then.as_ref())
                } else {
                    else_branch.as_deref()
                };
                taken.is_none_or(|t| visit(state, context, t, bindings, db))
            }
            _ => false,
        }
    }
    visit(state, context, &program.effect, &bindings, db)
}

pub fn program_buffs_own_power_for_the_turn(program: &MechanicProgram) -> bool {
    fn walk(e: &MechanicEffect, own: &HashSet<String>) -> bool {
        match e {
            MechanicEffect::ModifyPower {
                binding,
                amount,
                expires_after_turns,
                per_given_don_of,
                per_cards,
                per_cost_of,
                ..
            } => {
                *amount > 0
                    && *expires_after_turns == 0
                    && per_given_don_of.is_none()
                    && per_cards.is_none()
                    && per_cost_of.is_none()
                    && own.contains(binding)
            }
            MechanicEffect::Choose {
                selector,
                bind,
                effect,
                ..
            }
            | MechanicEffect::Select {
                selector,
                bind,
                effect,
                ..
            } => {
                if selector.player != Some(PlayerRefOrEither::Self_) {
                    return false;
                }
                let mut inner = own.clone();
                inner.insert(bind.clone());
                walk(effect, &inner)
            }
            MechanicEffect::Optional { effect, .. } => walk(effect, own),
            MechanicEffect::Sequence { effects } => effects.iter().all(|s| walk(s, own)),
            _ => false,
        }
    }
    walk(&program.effect, &HashSet::new())
}

pub fn program_keyword_grant(program: &MechanicProgram) -> Option<(Keyword, bool)> {
    let mut e = &program.effect;
    loop {
        match e {
            MechanicEffect::Optional { effect, .. } => e = effect.as_ref(),
            MechanicEffect::If {
                then,
                else_branch: None,
                ..
            } => e = then.as_ref(),
            MechanicEffect::If {
                else_branch: Some(_),
                ..
            } => return None,
            _ => break,
        }
    }
    let granted = match e {
        MechanicEffect::Choose { effect, .. } | MechanicEffect::Select { effect, .. } => {
            effect.as_ref()
        }
        _ => return None,
    };
    if let MechanicEffect::GrantKeyword {
        keyword,
        expires_after_turns,
        ..
    } = granted
    {
        return Some((*keyword, *expires_after_turns == 0));
    }
    None
}

pub fn program_rested_don_gift(
    context: &MechanicContext,
    program: &MechanicProgram,
    db: &CardDb,
) -> Option<(i64, &'static str)> {
    program_rested_don_gift_priced(context, program, db).map(|(c, f, _)| (c, f))
}

pub fn program_rested_don_gift_priced(
    context: &MechanicContext,
    program: &MechanicProgram,
    db: &CardDb,
) -> Option<(i64, &'static str, bool)> {
    let mut e = &program.effect;
    loop {
        match e {
            MechanicEffect::Optional { effect, .. } => e = effect.as_ref(),
            MechanicEffect::If {
                then,
                else_branch: None,
                ..
            } => e = then.as_ref(),
            MechanicEffect::If {
                else_branch: Some(_),
                ..
            } => return None,
            _ => break,
        }
    }
    let single = [e];
    let steps: Vec<&MechanicEffect> = match e {
        MechanicEffect::Sequence { effects } => effects.iter().collect(),
        _ => single.to_vec(),
    };
    let total_steps = steps.len();
    let payoffs: Vec<&MechanicEffect> = steps
        .into_iter()
        .filter(|s| !step_is_price_only(context, s, db))
        .collect();
    if payoffs.len() != 1 {
        return None;
    }
    if let MechanicEffect::GiveRestedDon {
        player,
        count,
        from,
        ..
    } = payoffs[0]
    {
        if *player != PlayerRefOrEither::Self_ {
            return None;
        }
        let from_str = match from {
            Some(GiveDonFrom::Active) => "active",
            Some(GiveDonFrom::CostArea) => "cost-area",
            _ => "rested",
        };
        return Some((*count, from_str, total_steps > payoffs.len()));
    }
    None
}

pub fn has_on_ko_clause(db: &CardDb, card_number: &str) -> bool {
    db.get(card_number)
        .is_some_and(|d| d.rules.clauses.iter().any(|c| c == "[On K.O.]"))
}

pub fn _unused(_a: &CompactAssets) {}
