use crate::card_db::CardDb;
use crate::mechanic_conditions::{battle_participant, battle_target_matches, condition_matches, BattleParticipant, SOURCE_BINDING};
use crate::mechanic_dsl::{CardSelector, MechanicEffect, MechanicProgram, PlayerId, PlayerRefOrEither};
use crate::model::GameState;
use std::collections::BTreeMap;

pub fn program_uses_battle_power(program: &MechanicProgram) -> bool {
    fn visit(effect: &MechanicEffect) -> bool {
        match effect {
            MechanicEffect::BattlePower { .. } => true,
            MechanicEffect::Sequence { effects } => effects.iter().any(visit),
            MechanicEffect::Optional { effect, .. }
            | MechanicEffect::Select { effect, .. }
            | MechanicEffect::Choose { effect, .. } => visit(effect),
            MechanicEffect::If { then, else_branch, .. } => {
                visit(then) || else_branch.as_deref().is_some_and(visit)
            }
            MechanicEffect::Choice { branches, .. } => branches
                .iter()
                .any(|b| b.effect.as_ref().is_some_and(visit)),
            _ => false,
        }
    }
    visit(&program.effect)
}

pub fn program_redirect_selectors(program: &MechanicProgram) -> Vec<CardSelector> {
    fn redirects(effect: &MechanicEffect) -> bool {
        match effect {
            MechanicEffect::RedirectAttack { .. } => true,
            MechanicEffect::Sequence { effects } => effects.iter().any(redirects),
            _ => false,
        }
    }
    fn visit(effect: &MechanicEffect, out: &mut Vec<CardSelector>) {
        match effect {
            MechanicEffect::Choose { selector, effect, .. }
            | MechanicEffect::Select { selector, effect, .. } => {
                if redirects(effect) {
                    out.push(selector.clone());
                }
                visit(effect, out);
            }
            MechanicEffect::Sequence { effects } => {
                for e in effects {
                    visit(e, out);
                }
            }
            MechanicEffect::Optional { effect, .. } => visit(effect, out),
            MechanicEffect::If { then, else_branch, .. } => {
                visit(then, out);
                if let Some(ref e) = else_branch {
                    visit(e, out);
                }
            }
            MechanicEffect::Choice { branches, .. } => {
                for b in branches {
                    if let Some(ref e) = b.effect {
                        visit(e, out);
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    visit(&program.effect, &mut out);
    out
}

pub fn program_battle_power(
    program: &MechanicProgram,
    player_ref: PlayerRefOrEither,
    participant: &BattleParticipant,
    db: &CardDb,
) -> i64 {
    fn visit(
        effect: &MechanicEffect,
        player_ref: PlayerRefOrEither,
        participant: &BattleParticipant,
        db: &CardDb,
    ) -> i64 {
        match effect {
            MechanicEffect::BattlePower { player, target, amount, .. } => {
                if *player == player_ref && battle_target_matches(target.as_ref(), participant, db) {
                    *amount
                } else {
                    0
                }
            }
            MechanicEffect::Sequence { effects } => effects
                .iter()
                .map(|c| visit(c, player_ref, participant, db))
                .sum(),
            MechanicEffect::Optional { effect, .. }
            | MechanicEffect::Select { effect, .. }
            | MechanicEffect::Choose { effect, .. } => visit(effect, player_ref, participant, db),
            MechanicEffect::If { then, else_branch, .. } => {
                let t = visit(then, player_ref, participant, db);
                let e = else_branch
                    .as_deref()
                    .map_or(0, |b| visit(b, player_ref, participant, db));
                t.max(e)
            }
            MechanicEffect::Choice { branches, .. } => branches
                .iter()
                .map(|b| {
                    b.effect
                        .as_ref()
                        .map_or(0, |e| visit(e, player_ref, participant, db))
                })
                .max()
                .unwrap_or(0)
                .max(0),
            _ => 0,
        }
    }
    visit(&program.effect, player_ref, participant, db)
}

pub fn program_turn_power(
    program: &MechanicProgram,
    target: &BattleParticipant,
    source_instance_id: &str,
) -> i64 {
    fn visit(effect: &MechanicEffect, target: &BattleParticipant, source_id: &str) -> i64 {
        match effect {
            MechanicEffect::ModifyPower {
                expires_after_turns,
                binding,
                amount,
                ..
            } => {
                if *expires_after_turns == 0
                    && binding == SOURCE_BINDING
                    && target.instance_id == source_id
                {
                    *amount
                } else {
                    0
                }
            }
            MechanicEffect::Sequence { effects } => effects.iter().map(|c| visit(c, target, source_id)).sum(),
            MechanicEffect::Optional { effect, .. }
            | MechanicEffect::Select { effect, .. }
            | MechanicEffect::Choose { effect, .. } => visit(effect, target, source_id),
            MechanicEffect::If { then, else_branch, .. } => {
                let t = visit(then, target, source_id);
                let e = else_branch.as_deref().map_or(0, |b| visit(b, target, source_id));
                t.max(e)
            }
            MechanicEffect::Choice { branches, .. } => branches
                .iter()
                .map(|b| b.effect.as_ref().map_or(0, |e| visit(e, target, source_id)))
                .max()
                .unwrap_or(0)
                .max(0),
            _ => 0,
        }
    }
    visit(&program.effect, target, source_instance_id)
}

pub fn counter_event_power(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    db: &CardDb,
) -> Option<i64> {
    let Some(program) = db.counter_event.get(card_number) else {
        return Some(3_000);
    };
    if let Some(ref power_when) = program.power_when {
        let ctx = crate::mechanic_dsl::MechanicContext {
            source_player_id: player_id,
            source: crate::model::CardInstance {
                instance_id: format!("{}-counter-event", player_id.as_str()),
                card_number: card_number.to_string(),
                face_up: None,
            },
            via_trigger: None,
            source_snapshot: None,
        };
        if !condition_matches(state, &ctx, power_when, &BTreeMap::new(), db) {
            return Some(0);
        }
    }
    if program.target.is_none() {
        if program.power == 0 {
            if let Some(ref prog) = program.program {
                let mut effect = &prog.effect;
                while let MechanicEffect::If { then, .. } = effect {
                    effect = then;
                }
                if matches!(effect, MechanicEffect::Optional { .. } | MechanicEffect::Choice { .. }) {
                    return None;
                }
            }
        }
        return Some(program.power);
    }
    let Some(participant) = battle_participant(state, player_id) else {
        return Some(0);
    };
    if battle_target_matches(program.target.as_ref(), &participant, db) {
        Some(program.power)
    } else {
        Some(0)
    }
}

pub fn counter_event_forecast_power(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    db: &CardDb,
) -> Option<i64> {
    let base = counter_event_power(state, player_id, card_number, db);
    if base != Some(0) {
        return base;
    }
    let Some(program) = db.counter_event.get(card_number) else {
        return base;
    };
    let mut as_played = state.clone();
    let instance_id = state
        .players
        .get(player_id)
        .hand
        .iter()
        .find(|c| c.card_number == card_number)
        .map(|c| c.instance_id.clone());
    if let Some(id) = instance_id {
        let p = as_played.players.get_mut(player_id);
        if let Some(idx) = p.hand.iter().position(|c| c.instance_id == id) {
            let card = p.hand.remove(idx);
            p.trash.push(card);
        }
    }
    if program.power_when.is_some() {
        return counter_event_power(&as_played, player_id, card_number, db);
    }
    let (Some(ref prog), None) = (&program.program, &program.target) else {
        return base;
    };
    let Some(participant) = battle_participant(&as_played, player_id) else {
        return Some(0);
    };
    resolved_program_power(&prog.effect, &as_played, player_id, card_number, &participant, db)
}

fn resolved_program_power(
    effect: &MechanicEffect,
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    participant: &BattleParticipant,
    db: &CardDb,
) -> Option<i64> {
    match effect {
        MechanicEffect::BattlePower { player, target, amount, .. } => {
            if *player == PlayerRefOrEither::Self_
                && battle_target_matches(target.as_ref(), participant, db)
            {
                Some(*amount)
            } else {
                Some(0)
            }
        }
        MechanicEffect::Sequence { effects } => {
            let mut total = 0;
            for child in effects {
                total += resolved_program_power(child, state, player_id, card_number, participant, db)?;
            }
            Some(total)
        }
        MechanicEffect::If { condition, then, else_branch } => {
            let ctx = crate::mechanic_dsl::MechanicContext {
                source_player_id: player_id,
                source: crate::model::CardInstance {
                    instance_id: format!("{}-counter-event", player_id.as_str()),
                    card_number: card_number.to_string(),
                    face_up: None,
                },
                via_trigger: None,
            source_snapshot: None,
            };
            let held = condition_matches(state, &ctx, condition, &BTreeMap::new(), db);
            let branch = if held {
                Some(then.as_ref())
            } else {
                else_branch.as_deref()
            };
            match branch {
                Some(b) => resolved_program_power(b, state, player_id, card_number, participant, db),
                None => Some(0),
            }
        }
        MechanicEffect::Optional { effect, .. } => {
            if let MechanicEffect::Choose {
                selector,
                chooser,
                min,
                effect: inner,
                ..
            } = effect.as_ref()
            {
                if selector.player == Some(PlayerRefOrEither::Self_)
                    && selector.zone == Some(crate::mechanic_dsl::OneOrManyZones::One(crate::mechanic_dsl::CardZone::Hand))
                    && (chooser.is_none() || *chooser == Some(PlayerRefOrEither::Self_))
                {
                    if (state.players.get(player_id).hand.len() as i64) < *min {
                        return Some(0);
                    }
                    return resolved_program_power(inner, state, player_id, card_number, participant, db);
                }
            }
            None
        }
        MechanicEffect::Select { .. }
        | MechanicEffect::Choose { .. }
        | MechanicEffect::Choice { .. } => None,
        _ => Some(0),
    }
}
