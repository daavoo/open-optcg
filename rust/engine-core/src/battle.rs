use crate::bundle::{AttackRequires, OnOpponentAttackProgram, WhenAttackingProgram};
use crate::card_db::CardDb;
use crate::card_mechanics::{
    dispatch_mechanic_invocations, get_mechanic_signal_invocations, get_when_attacking_program,
    on_block_invocation, when_rested_invocation,
};
use crate::don::field_don_count;
use crate::effects::{create_on_ko_result, mechanic_pending_effect};
use crate::life::bank_damaged_life_card;
use crate::mechanic_conditions::{
    battle_participant, board_card_attributes, condition_matches, leader_battled_character_key,
    select_cards,
};
use crate::mechanic_dsl::{
    CardZone, ChoiceBranch, MechanicCondition, MechanicContext, MechanicEffect,
    MechanicInvocation, MechanicProgram, MechanicSignal, MoveDestination, OneOrManyZones,
    PlayerId, PlayerRefOrEither, PlayerRefOrOwner,
};
use crate::model::{
    retarget_attack, ActiveAttack, AttackPendingOpt, CardInstance, GameResultReason, GameState,
    PendingBattleDamage, PendingEffect, PendingEffectResume, PendingTrigger, Phase, PowerModifier,
    TurnPlayerCounter,
};
use crate::pending::{hand_over_pending_effect, opens_trigger_window, resume_main_after_battle};
use crate::program_analysis::{
    program_battle_power, program_redirect_selectors, program_uses_battle_power,
};
use crate::replacement_eligibility::{damage_replacement_protectors, registered_replacement_options};
use crate::static_eval::{
    current_power, effects_negated, hand_counter_power, has_keyword, has_leader_keyword,
    leader_effects_negated, survives_battle_ko, wins_on_opponent_block, StaticBattleKoAttacker,
};
use crate::mechanic_dsl::Keyword;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn battle_attack_power(state: &GameState, db: &CardDb) -> i64 {
    let Some(ref attack) = state.active_attack else {
        return 0;
    };
    let attacker_is_leader =
        attack.attacker_instance_id == format!("{}-leader", attack.attacker_player_id.as_str());
    let on_field = attacker_is_leader
        || state
            .players
            .get(attack.attacker_player_id)
            .board
            .iter()
            .any(|c| c.instance_id == attack.attacker_instance_id);
    if !on_field {
        return attack.battle_attack_bonus;
    }
    current_power(
        state,
        attack.attacker_player_id,
        &attack.attacker_instance_id,
        true,
        db,
    ) + attack.battle_attack_bonus
}

fn attacking_card_number(state: &GameState, attack: &ActiveAttack) -> String {
    if attack.attacker_instance_id == format!("{}-leader", attack.attacker_player_id.as_str()) {
        return state
            .players
            .get(attack.attacker_player_id)
            .leader_card_number
            .clone();
    }
    state
        .players
        .get(attack.attacker_player_id)
        .board
        .iter()
        .find(|c| c.instance_id == attack.attacker_instance_id)
        .map(|c| c.card_number.clone())
        .unwrap_or_else(|| {
            state
                .players
                .get(attack.attacker_player_id)
                .leader_card_number
                .clone()
        })
}

fn hand_has_category(
    state: &GameState,
    player_id: PlayerId,
    categories: &[String],
    count: i64,
    db: &CardDb,
) -> bool {
    let found = state
        .players
        .get(player_id)
        .hand
        .iter()
        .filter(|c| categories.iter().any(|cat| cat == CardDb::category_str(db.require(&c.card_number).category)))
        .count() as i64;
    found >= count
}

pub fn attack_requires_met(
    state: &GameState,
    player_id: PlayerId,
    source: &CardInstance,
    requires: &AttackRequires,
    source_active: bool,
    is_defender: bool,
    db: &CardDb,
) -> bool {
    let player = state.players.get(player_id);
    if requires.hand_cards.is_some_and(|h| (player.hand.len() as i64) < h) {
        return false;
    }
    if requires.field_don.is_some_and(|f| (field_don_count(state, player_id) as i64) < f) {
        return false;
    }
    if requires.active_don.is_some_and(|a| (player.active_don.len() as i64) < a) {
        return false;
    }
    if is_defender {
        if let Some(ld) = requires.leader_don {
            let at_decl = state
                .active_attack
                .as_ref()
                .and_then(|a| a.defender_leader_don_at_declaration)
                .unwrap_or(player.leader_attached_don.len()) as i64;
            if at_decl < ld || (player.leader_attached_don.len() as i64) < ld {
                return false;
            }
        }
        if requires.source_active.unwrap_or(false) && !source_active {
            return false;
        }
    }
    if let Some(ref hoc) = requires.hand_cards_of_category {
        if !hand_has_category(state, player_id, &hoc.categories, hoc.count, db) {
            return false;
        }
    }
    let ctx = MechanicContext {
        source_player_id: player_id,
        source: source.clone(),
        via_trigger: None,
            source_snapshot: None,
    };
    let empty = BTreeMap::new();
    if let Some(ref hcm) = requires.hand_cards_matching {
        let mut sel = hcm.card_match.clone();
        sel.player = Some(PlayerRefOrEither::Self_);
        sel.zone = Some(OneOrManyZones::One(CardZone::Hand));
        if (select_cards(state, &ctx, &sel, &empty, db).len() as i64) < hcm.count {
            return false;
        }
    }
    if let Some(ref bcm) = requires.board_cards_matching {
        let mut sel = bcm.card_match.clone();
        sel.player = Some(PlayerRefOrEither::Self_);
        sel.zone = Some(OneOrManyZones::One(CardZone::Board));
        if bcm.include_leader.unwrap_or(false) {
            sel.include_leader = Some(true);
        }
        if (select_cards(state, &ctx, &sel, &empty, db).len() as i64) < bcm.count {
            return false;
        }
    }
    if let Some(ref lcm) = requires.life_cards_matching {
        let mut sel = lcm.card_match.clone();
        sel.player = Some(PlayerRefOrEither::Self_);
        sel.zone = Some(OneOrManyZones::One(CardZone::Life));
        if (select_cards(state, &ctx, &sel, &empty, db).len() as i64) < lcm.count {
            return false;
        }
    }
    if let Some(ref ecm) = requires.every_character_matches {
        let cond = MechanicCondition::EveryCharacterMatches {
            player: PlayerRefOrEither::Self_,
            selector: ecm.clone(),
        };
        if !condition_matches(state, &ctx, &cond, &empty, db) {
            return false;
        }
    }
    if let Some(ref ba) = requires.battle_attacker {
        let cond = MechanicCondition::BattleAttacker {
            filter: ba.filter.clone(),
            attribute: ba.attribute.clone(),
        };
        if !condition_matches(state, &ctx, &cond, &empty, db) {
            return false;
        }
    }
    if let Some(ref lti) = requires.leader_type_including {
        let cond = MechanicCondition::LeaderTypeIncluding {
            player: PlayerRefOrEither::Self_,
            text: lti.clone(),
        };
        if !condition_matches(state, &ctx, &cond, &empty, db) {
            return false;
        }
    }
    true
}

pub fn end_battle_if_target_left_field(state: &mut GameState) {
    if state.pending_effect.is_some() || state.pending_trigger.is_some() {
        return;
    }
    let Some(ref attack) = state.active_attack else {
        return;
    };
    let attacker_on_field = attack.attacker_instance_id
        == format!("{}-leader", attack.attacker_player_id.as_str())
        || state
            .players
            .get(attack.attacker_player_id)
            .board
            .iter()
            .any(|c| c.instance_id == attack.attacker_instance_id);
    let target_on_field = attack.target_instance_id
        == format!("{}-leader", attack.defender_player_id.as_str())
        || state
            .players
            .get(attack.defender_player_id)
            .board
            .iter()
            .any(|c| c.instance_id == attack.target_instance_id);
    if !attacker_on_field || !target_on_field {
        resume_main_after_battle(state);
    }
}

pub fn eligible_when_attacking_program(
    state: &GameState,
    active_player: PlayerId,
    attacker_card: &CardInstance,
    db: &CardDb,
) -> Option<(WhenAttackingProgram, String)> {
    let prog = get_when_attacking_program(&attacker_card.card_number, db)?;
    let key = match &prog.once_per_turn_key {
        Some(custom) => format!("{}:{}:{custom}", state.turn, active_player.as_str()),
        None => format!(
            "{}:{}:{}:on-opponent-attack",
            state.turn,
            active_player.as_str(),
            attacker_card.instance_id
        ),
    };
    if prog.once_per_turn && state.once_per_turn.iter().any(|k| k == &key) {
        return None;
    }
    if let Some(ref req) = prog.requires {
        if !attack_requires_met(state, active_player, attacker_card, req, false, false, db) {
            return None;
        }
    }
    Some((prog, key))
}

fn declined_by_skip(effect: &MechanicEffect) -> bool {
    match effect {
        MechanicEffect::Optional { .. } => true,
        MechanicEffect::If { then, else_branch, .. } => {
            declined_by_skip(then) && else_branch.as_deref().is_none_or(declined_by_skip)
        }
        _ => false,
    }
}

fn next_leader_watcher_source(
    state: &GameState,
    controller_id: PlayerId,
    offered: &[String],
    db: &CardDb,
) -> Option<(CardInstance, crate::bundle::LeaderWatcherProgram, String)> {
    let target = battle_participant(state, controller_id);
    let controller = state.players.get(controller_id);
    let mut candidates: Vec<CardInstance> = controller
        .board
        .iter()
        .map(|c| CardInstance {
            instance_id: c.instance_id.clone(),
            card_number: c.card_number.clone(),
            face_up: c.face_up,
        })
        .collect();
    if let Some(ref st) = controller.stage {
        candidates.push(CardInstance {
            instance_id: st.instance_id.clone(),
            card_number: st.card_number.clone(),
            face_up: st.face_up,
        });
    }
    for source in candidates {
        let Some(prog) = db.leader_watcher.get(&source.card_number) else {
            continue;
        };
        if offered.iter().any(|o| o == &source.instance_id) {
            continue;
        }
        if effects_negated(state, &source.instance_id, db) {
            continue;
        }
        let key = format!(
            "{}:{}:{}:leader-watcher",
            state.turn,
            controller_id.as_str(),
            source.instance_id
        );
        if prog.once_per_turn && state.once_per_turn.iter().any(|k| k == &key) {
            continue;
        }
        if program_uses_battle_power(&prog.program)
            && target
                .as_ref()
                .is_none_or(|t| program_battle_power(&prog.program, PlayerRefOrEither::Self_, t, db) == 0)
        {
            continue;
        }
        if let Some(ref req) = prog.requires {
            if req.hand_cards.is_some_and(|h| (controller.hand.len() as i64) < h) {
                continue;
            }
            if req
                .leader_type_including
                .as_deref()
                .is_some_and(|t| !db.has_card_type_including(&controller.leader_card_number, t))
            {
                continue;
            }
        }
        return Some((source, prog.clone(), key));
    }
    None
}

fn offer_leader_watcher_effect(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) -> bool {
    let (att_pid, def_pid, att_is_leader, tgt_is_leader, offered) = {
        let Some(ref attack) = state.active_attack else {
            return false;
        };
        (
            attack.attacker_player_id,
            attack.defender_player_id,
            attack.attacker_instance_id == format!("{}-leader", attack.attacker_player_id.as_str()),
            attack.target_instance_id == format!("{}-leader", attack.defender_player_id.as_str()),
            attack.leader_watcher_offered.clone().unwrap_or_default(),
        )
    };
    let found = (if att_is_leader {
        next_leader_watcher_source(state, att_pid, &offered, db).map(|(s, p, k)| (att_pid, s, p, k))
    } else {
        None
    })
    .or_else(|| {
        if tgt_is_leader {
            next_leader_watcher_source(state, def_pid, &offered, db).map(|(s, p, k)| (def_pid, s, p, k))
        } else {
            None
        }
    });
    let Some((controller_id, source, prog, once_key)) = found else {
        return false;
    };
    let src_id = source.instance_id.clone();
    if let Some(ref mut a) = state.active_attack {
        a.leader_watcher_offered
            .get_or_insert_with(Vec::new)
            .push(src_id.clone());
    }
    let snap = crate::card_mechanics::source_snapshot_for(state, controller_id, &source.instance_id);
    let inv = MechanicInvocation {
        context: MechanicContext {
            source_player_id: controller_id,
            source,
            via_trigger: None,
            source_snapshot: snap,
        },
        program: prog.program,
        bindings: None,
        automatic: None,
        declinable: None,
        order_group: None,
        on_field: None,
        during_effect: None,
        answers_own_exit: None,
    };
    let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
    events.extend(dispatched.events);
    state.pending_effect = match (dispatched.pending, dispatched.invocation) {
        (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
            &inv,
            choice,
            dispatched.continuations,
            false,
            None,
        )),
        _ => None,
    };
    if prog.once_per_turn {
        if state.pending_effect.is_some() {
            if let Some(ref mut a) = state.active_attack {
                a.leader_watcher_pending = Some(AttackPendingOpt {
                    source_instance_id: src_id,
                    once_per_turn_key: once_key,
                });
            }
        } else {
            state.once_per_turn.push(once_key);
        }
    }
    state.phase = Phase::Block;
    state.active_player = controller_id;
    state.pending_effect.is_some()
}

fn next_on_opponent_attack_source(
    state: &GameState,
    defender_id: PlayerId,
    offered: &[String],
    db: &CardDb,
) -> Option<(CardInstance, OnOpponentAttackProgram, String)> {
    let target = battle_participant(state, defender_id);
    let attacker = state
        .active_attack
        .as_ref()
        .and_then(|a| battle_participant(state, a.attacker_player_id));
    let defender = state.players.get(defender_id);
    let mut candidates: Vec<(CardInstance, bool)> = vec![(
        CardInstance {
            instance_id: format!("{}-leader", defender_id.as_str()),
            card_number: defender.leader_card_number.clone(),
            face_up: None,
        },
        true,
    )];
    for card in &defender.board {
        let locked = card
            .cannot_rest_until_turn
            .is_some_and(|t| t >= state.turn);
        candidates.push((
            CardInstance {
                instance_id: card.instance_id.clone(),
                card_number: card.card_number.clone(),
                face_up: card.face_up,
            },
            !card.rested && !locked,
        ));
    }
    if let Some(ref st) = defender.stage {
        candidates.push((
            CardInstance {
                instance_id: st.instance_id.clone(),
                card_number: st.card_number.clone(),
                face_up: st.face_up,
            },
            !st.rested,
        ));
    }
    for (source, active) in candidates {
        let Some(prog) = db.on_opponent_attack.get(&source.card_number) else {
            continue;
        };
        if offered.iter().any(|o| o == &source.instance_id) {
            continue;
        }
        if effects_negated(state, &source.instance_id, db) {
            continue;
        }
        let once_key = match &prog.once_per_turn_key {
            Some(custom) => format!("{}:{}:{custom}", state.turn, defender_id.as_str()),
            None => format!(
                "{}:{}:{}:on-opponent-attack",
                state.turn,
                defender_id.as_str(),
                source.instance_id
            ),
        };
        if prog.once_per_turn && state.once_per_turn.iter().any(|k| k == &once_key) {
            continue;
        }
        if !prog.offer_regardless_of_battle_target.unwrap_or(false)
            && program_uses_battle_power(&prog.program)
        {
            let net = match &target {
                None => 0,
                Some(t) => {
                    program_battle_power(&prog.program, PlayerRefOrEither::Self_, t, db)
                        - attacker
                            .as_ref()
                            .map_or(0, |a| program_battle_power(&prog.program, PlayerRefOrEither::Opponent, a, db))
                }
            };
            if net == 0 {
                continue;
            }
        }
        let redirect_sels = program_redirect_selectors(&prog.program);
        if !redirect_sels.is_empty() {
            let ctx = MechanicContext {
                source_player_id: defender_id,
                source: source.clone(),
                via_trigger: None,
            source_snapshot: None,
            };
            let empty = BTreeMap::new();
            if redirect_sels
                .iter()
                .all(|sel| select_cards(state, &ctx, sel, &empty, db).is_empty())
            {
                continue;
            }
        }
        if let Some(ref req) = prog.requires {
            if !attack_requires_met(state, defender_id, &source, req, active, true, db) {
                continue;
            }
        }
        return Some((source, prog.clone(), once_key));
    }
    None
}

fn offer_on_opponent_attack_effect(
    state: &mut GameState,
    events: &mut Vec<Value>,
    db: &CardDb,
) -> bool {
    loop {
        let (def_pid, offered) = {
            let Some(ref attack) = state.active_attack else {
                return false;
            };
            (
                attack.defender_player_id,
                attack.on_opponent_attack_offered.clone().unwrap_or_default(),
            )
        };
        let Some((source, prog, once_key)) = next_on_opponent_attack_source(state, def_pid, &offered, db)
        else {
            return false;
        };
        let src_id = source.instance_id.clone();
        if let Some(ref mut a) = state.active_attack {
            a.on_opponent_attack_offered
                .get_or_insert_with(Vec::new)
                .push(src_id.clone());
        }
        let snap = crate::card_mechanics::source_snapshot_for(state, def_pid, &source.instance_id);
        let inv = MechanicInvocation {
            context: MechanicContext {
                source_player_id: def_pid,
                source,
                via_trigger: None,
                source_snapshot: snap,
            },
            program: prog.program,
            bindings: None,
            automatic: None,
            declinable: None,
            order_group: None,
            on_field: None,
            during_effect: None,
            answers_own_exit: None,
        };
        let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
        events.extend(dispatched.events);
        state.pending_effect = match (dispatched.pending, dispatched.invocation) {
            (Some(choice), Some(inv)) => Some(mechanic_pending_effect(
                &inv,
                choice,
                dispatched.continuations,
                false,
                None,
            )),
            _ => None,
        };
        if prog.once_per_turn {
            if state.pending_effect.is_some() {
                if let Some(ref mut a) = state.active_attack {
                    a.on_opponent_attack_pending = Some(AttackPendingOpt {
                        source_instance_id: src_id,
                        once_per_turn_key: once_key,
                    });
                }
            } else {
                state.once_per_turn.push(once_key);
            }
        }
        state.phase = Phase::Block;
        state.active_player = def_pid;
        if state.pending_effect.is_some() {
            return true;
        }
    }
}

pub fn offer_attack_reactions(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) -> bool {
    if state.active_attack.is_none() {
        return false;
    }
    if offer_leader_watcher_effect(state, events, db) {
        return true;
    }
    offer_on_opponent_attack_effect(state, events, db)
}

pub fn apply_attack(
    state: &mut GameState,
    events: &mut Vec<Value>,
    active_player: PlayerId,
    attacker_instance_id: &str,
    target_instance_id: &str,
    db: &CardDb,
) {
    let defender_id = active_player.opponent();
    let leader_id = format!("{}-leader", active_player.as_str());
    let attacking_char = if attacker_instance_id == leader_id {
        state.players.get_mut(active_player).leader_rested = true;
        None
    } else if let Some(card) = state
        .players
        .get_mut(active_player)
        .board
        .iter_mut()
        .find(|c| c.instance_id == attacker_instance_id)
    {
        card.rested = true;
        Some(card.clone())
    } else {
        None
    };

    let attacker_card: Option<CardInstance> = if effects_negated(state, attacker_instance_id, db) {
        None
    } else if attacker_instance_id == leader_id {
        Some(CardInstance {
            instance_id: attacker_instance_id.to_string(),
            card_number: state.players.get(active_player).leader_card_number.clone(),
            face_up: None,
        })
    } else {
        attacking_char.as_ref().map(|c| CardInstance {
            instance_id: c.instance_id.clone(),
            card_number: c.card_number.clone(),
            face_up: c.face_up,
        })
    };

    let def_leader_don = state.players.get(defender_id).leader_attached_don.len();
    state.active_attack = Some(ActiveAttack {
        attacker_player_id: active_player,
        defender_player_id: defender_id,
        attacker_instance_id: attacker_instance_id.to_string(),
        target_instance_id: target_instance_id.to_string(),
        battle_attack_bonus: 0,
        counter_power: 0,
        blockers_disabled: None,
        defender_leader_don_at_declaration: Some(def_leader_don),
        ko_replacement_offered: None,
        damage_replacement_offered: None,
        on_opponent_attack_offered: None,
        on_opponent_attack_pending: None,
        leader_watcher_offered: None,
        leader_watcher_pending: None,
    });
    let power = battle_attack_power(state, db);
    events.push(json!({
        "type": "attack-declared",
        "playerId": active_player.as_str(),
        "attackerInstanceId": attacker_instance_id,
        "targetInstanceId": target_instance_id,
        "power": power,
    }));

    let taxed_attacker = attacking_char
        .as_ref()
        .filter(|c| c.attack_tax_until_turn.is_some_and(|t| t >= state.turn));

    if let Some(taxed) = taxed_attacker {
        let cost = taxed.attack_tax_hand_cards.unwrap_or(1);
        let when_attacking = attacker_card
            .as_ref()
            .and_then(|ac| eligible_when_attacking_program(state, active_player, ac, db));
        let mut queue = vec![MechanicInvocation {
            context: MechanicContext {
                source_player_id: active_player,
                source: CardInstance {
                    instance_id: taxed.instance_id.clone(),
                    card_number: taxed.card_number.clone(),
                    face_up: None,
                },
                via_trigger: None,
            source_snapshot: None,
            },
            program: MechanicProgram {
                effect: MechanicEffect::Choose {
                    selector: crate::mechanic_dsl::CardSelector {
                        player: Some(PlayerRefOrEither::Self_),
                        zone: Some(OneOrManyZones::One(CardZone::Hand)),
                        include_leader: None,
                        include_active_don: None,
                        position: None,
                        category: None,
                        card_type: None,
                        name: None,
                        type_including: None,
                        any_of: None,
                        keyword: None,
                        can_rest: None,
                        exclude_attack_target: None,
                        color: None,
                        attribute: None,
                        min_given_don: None,
                        max_cost_from_zone_count: None,
                        max_cost_from_field_don: None,
                        cost_equals_given_don: None,
                        remembered: None,
                        min_cost: None,
                        max_cost: None,
                        min_base_cost: None,
                        max_base_cost: None,
                        max_power: None,
                        min_power: None,
                        max_current_power: None,
                        min_current_power: None,
                        limit: None,
                        has_trigger: None,
                        no_base_effect: None,
                        lacks_clause: None,
                        has_clause: None,
                        exclude_name: None,
                        same_name_as_binding: None,
                        different_color_from_binding: None,
                        rested: None,
                        face_up: None,
                        exclude_source: None,
                        binding: None,
                        exclude_binding: None,
                        position_count: None,
                    },
                    bind: "attack-tax".to_string(),
                    min: cost,
                    max: cost,
                    chooser: None,
                    max_total_cost: None,
                    max_total_power: None,
                    distinct_names: None,
                    exhaustive: None,
                    already: None,
                    effect: Box::new(MechanicEffect::Move {
                        binding: "attack-tax".to_string(),
                        to: MoveDestination {
                            player: PlayerRefOrOwner::Self_,
                            zone: CardZone::Trash,
                            position: None,
                        },
                        face_up: None,
                        rested: None,
                        skip_replacements: None,
                        exclude_protectors: None,
                        source_binding: None,
                    }),
                },
                runs_on_play: None,
            },
            bindings: None,
            automatic: None,
            declinable: None,
            order_group: None,
            on_field: None,
            during_effect: None,
            answers_own_exit: None,
        }];
        let mut wa_key: Option<(bool, String)> = None;
        if let (Some((wa_prog, key)), Some(ac)) = (when_attacking, attacker_card.as_ref()) {
            wa_key = Some((wa_prog.once_per_turn, key));
            let snap = crate::card_mechanics::source_snapshot_for(state, active_player, &ac.instance_id);
            queue.push(MechanicInvocation {
                context: MechanicContext {
                    source_player_id: active_player,
                    source: ac.clone(),
                    via_trigger: None,
                    source_snapshot: snap,
                },
                program: wa_prog.program,
                bindings: None,
                automatic: None,
                declinable: None,
                order_group: None,
                on_field: None,
                during_effect: None,
                answers_own_exit: None,
            });
        }
        let dispatched = dispatch_mechanic_invocations(state, queue, db);
        events.extend(dispatched.events);
        if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
            state.pending_effect = Some(mechanic_pending_effect(
                &inv,
                choice,
                dispatched.continuations,
                false,
                None,
            ));
            state.pending_effect_resume = Some(PendingEffectResume {
                phase: Phase::Block,
                player_id: defender_id,
            });
            state.phase = Phase::Main;
            state.active_player = active_player;
        }
        if let Some((true, key)) = wa_key {
            state.once_per_turn.push(key);
        }
    } else if let Some((prog, once_key)) = attacker_card
        .as_ref()
        .and_then(|ac| eligible_when_attacking_program(state, active_player, ac, db))
    {
        let ac = attacker_card.unwrap();
        let gate_failed = match &prog.program.effect {
            MechanicEffect::If {
                condition,
                else_branch: None,
                ..
            } => {
                let mut b = BTreeMap::new();
                b.insert(
                    crate::mechanic_conditions::SOURCE_BINDING.to_string(),
                    vec![ac.instance_id.clone()],
                );
                let ctx = MechanicContext {
                    source_player_id: active_player,
                    source: ac.clone(),
                    via_trigger: None,
            source_snapshot: None,
                };
                !condition_matches(state, &ctx, condition, &b, db)
            }
            _ => false,
        };
        let snap = crate::card_mechanics::source_snapshot_for(state, active_player, &ac.instance_id);
        let inv = MechanicInvocation {
            context: MechanicContext {
                source_player_id: active_player,
                source: ac.clone(),
                via_trigger: None,
                source_snapshot: snap,
            },
            program: prog.program.clone(),
            bindings: None,
            automatic: None,
            declinable: None,
            order_group: None,
            on_field: None,
            during_effect: None,
            answers_own_exit: None,
        };
        let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
        events.extend(dispatched.events);
        if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
            state.pending_effect = Some(mechanic_pending_effect(
                &inv,
                choice,
                dispatched.continuations,
                false,
                None,
            ));
            state.pending_effect_resume = Some(PendingEffectResume {
                phase: Phase::Block,
                player_id: defender_id,
            });
            state.phase = Phase::Main;
            state.active_player = active_player;
            hand_over_pending_effect(state);
            if prog.once_per_turn && !declined_by_skip(&prog.program.effect) {
                state.once_per_turn.push(once_key);
            } else if prog.once_per_turn {
                if let Some(ref mut a) = state.active_attack {
                    a.on_opponent_attack_pending = Some(AttackPendingOpt {
                        source_instance_id: ac.instance_id,
                        once_per_turn_key: once_key,
                    });
                }
            }
        } else if prog.once_per_turn && !gate_failed {
            state.once_per_turn.push(once_key);
        }
    } else if let (Some(ref ch), Some(ref ac)) = (&attacking_char, &attacker_card) {
        let inst = CardInstance {
            instance_id: ch.instance_id.clone(),
            card_number: ch.card_number.clone(),
            face_up: ch.face_up,
        };
        if let Some(inv) = when_rested_invocation(state, active_player, &inst, None, db) {
            let _ = ac;
            let dispatched = dispatch_mechanic_invocations(state, vec![inv], db);
            events.extend(dispatched.events);
            if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
                state.pending_effect = Some(mechanic_pending_effect(
                    &inv,
                    choice,
                    dispatched.continuations,
                    false,
                    None,
                ));
                state.pending_effect_resume = Some(PendingEffectResume {
                    phase: Phase::Block,
                    player_id: defender_id,
                });
                state.phase = Phase::Main;
                state.active_player = active_player;
                hand_over_pending_effect(state);
            }
        }
    }

    if state.pending_effect.is_none() && !offer_attack_reactions(state, events, db) {
        state.phase = Phase::Block;
        state.active_player = defender_id;
    }
}

pub fn apply_block(
    state: &mut GameState,
    events: &mut Vec<Value>,
    active_player: PlayerId,
    blocker_instance_id: &str,
    db: &CardDb,
) {
    let Some(att_pid) = state.active_attack.as_ref().map(|a| a.attacker_player_id) else {
        panic!("NO_ACTIVE_ATTACK");
    };
    let leader_id = format!("{}-leader", active_player.as_str());
    let is_leader = blocker_instance_id == leader_id;
    let blocker_card = if is_leader {
        state.players.get_mut(active_player).leader_rested = true;
        None
    } else {
        let blocker = state
            .players
            .get_mut(active_player)
            .board
            .iter_mut()
            .find(|c| c.instance_id == blocker_instance_id)
            .unwrap_or_else(|| panic!("MISSING_BLOCKER: {blocker_instance_id}"));
        blocker.rested = true;
        Some(CardInstance {
            instance_id: blocker.instance_id.clone(),
            card_number: blocker.card_number.clone(),
            face_up: blocker.face_up,
        })
    };
    if let Some(ref mut attack) = state.active_attack {
        retarget_attack(attack, blocker_instance_id.to_string());
    }
    state.phase = Phase::Counter;
    events.push(json!({
        "type": "attack-blocked",
        "playerId": active_player.as_str(),
        "blockerInstanceId": blocker_instance_id,
    }));
    if wins_on_opponent_block(state, att_pid, db) {
        state.phase = Phase::Finished;
        state.winner = Some(att_pid);
        state.active_attack = None;
        events.push(json!({
            "type": "game-ended",
            "winner": att_pid.as_str(),
            "reason": "card-effect",
        }));
        return;
    }
    let watcher_sigs = [MechanicSignal::BlockerActivated {
        player_id: active_player,
    }];
    let watcher_invs = get_mechanic_signal_invocations(state, &watcher_sigs, true, db, true);
    let mut watchers = dispatch_mechanic_invocations(state, watcher_invs, db);
    events.extend(watchers.events);

    let on_block = blocker_card
        .as_ref()
        .and_then(|bc| on_block_invocation(state, active_player, bc, db));

    if let (Some(choice), Some(inv)) = (watchers.pending, watchers.invocation) {
        if let Some((ob_inv, ob_key)) = on_block {
            watchers.continuations.push(ob_inv);
            state.once_per_turn.push(ob_key);
        }
        state.pending_effect = Some(mechanic_pending_effect(
            &inv,
            choice,
            watchers.continuations,
            false,
            None,
        ));
        state.pending_effect_resume = Some(PendingEffectResume {
            phase: Phase::Counter,
            player_id: active_player,
        });
        state.phase = Phase::Main;
        state.active_player = att_pid;
        return;
    }
    if let Some((ob_inv, ob_key)) = on_block {
        let dispatched = dispatch_mechanic_invocations(state, vec![ob_inv], db);
        events.extend(dispatched.events);
        if let (Some(choice), Some(inv)) = (dispatched.pending, dispatched.invocation) {
            state.pending_effect = Some(mechanic_pending_effect(
                &inv,
                choice,
                dispatched.continuations,
                false,
                None,
            ));
            state.pending_effect_resume = Some(PendingEffectResume {
                phase: Phase::Counter,
                player_id: active_player,
            });
            state.phase = Phase::Main;
            state.active_player = active_player;
        }
        state.once_per_turn.push(ob_key);
    }
}

pub fn apply_counter(
    state: &mut GameState,
    events: &mut Vec<Value>,
    active_player: PlayerId,
    card_instance_id: &str,
    aside_target: Option<&str>,
    db: &CardDb,
) -> Result<(), String> {
    let idx = state
        .players
        .get(active_player)
        .hand
        .iter()
        .position(|c| c.instance_id == card_instance_id)
        .ok_or_else(|| "INVALID_COUNTER".to_string())?;
    let card = state.players.get_mut(active_player).hand.remove(idx);
    let power = db.require(&card.card_number).counter.unwrap_or(0)
        + hand_counter_power(state, active_player, &card.card_number, db);
    if let Some(target_id) = aside_target {
        let turn = state.turn;
        let modifier = PowerModifier {
            amount: power,
            expires_at_turn: turn,
            source_card_number: Some(card.card_number.clone()),
            source_instance_id: Some(card.instance_id.clone()),
            battle_scoped: Some(true),
        };
        let p = state.players.get_mut(active_player);
        if target_id == format!("{}-leader", active_player.as_str()) {
            p.leader_power_modifiers.push(modifier);
        } else if let Some(bc) = p.board.iter_mut().find(|c| c.instance_id == target_id) {
            bc.power_modifiers.get_or_insert_with(Vec::new).push(modifier);
        } else {
            return Err(format!("MISSING_POWER_TARGET: {target_id}"));
        }
    } else {
        let attack = state
            .active_attack
            .as_mut()
            .ok_or_else(|| "INVALID_COUNTER".to_string())?;
        attack.counter_power += power;
    }
    let cn = card.card_number.clone();
    state.players.get_mut(active_player).trash.push(card);
    let mut ev = json!({
        "type": "counter-used",
        "playerId": active_player.as_str(),
        "cardNumber": cn,
        "power": power,
    });
    if let Some(target_id) = aside_target {
        ev["targetInstanceId"] = json!(target_id);
    }
    events.push(ev);
    let _ = ChoiceBranch {
        id: String::new(),
        label: String::new(),
        effect: None,
    };
    Ok(())
}

pub fn resolve_battle(state: &mut GameState, events: &mut Vec<Value>, db: &CardDb) {
    let Some(attack) = state.active_attack.clone() else {
        panic!("NO_ACTIVE_ATTACK");
    };
    let attacker_leader_id = format!("{}-leader", attack.attacker_player_id.as_str());
    let defender_leader_id = format!("{}-leader", attack.defender_player_id.as_str());
    if !attack.ko_replacement_offered.unwrap_or(false)
        && attack.attacker_instance_id == attacker_leader_id
        && attack.target_instance_id != defender_leader_id
        && !leader_effects_negated(state, attack.attacker_player_id, db)
    {
        state
            .once_per_turn
            .push(leader_battled_character_key(state.turn, attack.attacker_player_id));
    }

    let offense = battle_attack_power(state, db);
    let defense = current_power(
        state,
        attack.defender_player_id,
        &attack.target_instance_id,
        false,
        db,
    ) + attack.counter_power;

    if offense < defense {
        events.push(json!({
            "type": "battle-resolved",
            "attackerPlayerId": attack.attacker_player_id.as_str(),
            "defenderPlayerId": attack.defender_player_id.as_str(),
            "targetInstanceId": attack.target_instance_id,
            "attackPower": offense,
            "defensePower": defense,
            "outcome": "defended",
        }));
        resume_main_after_battle(state);
        return;
    }

    if attack.target_instance_id != defender_leader_id {
        let attacker_cn = attacking_card_number(state, &attack);
        let attacker_is_leader = attack.attacker_instance_id == attacker_leader_id;
        let attacker_board = state
            .players
            .get(attack.attacker_player_id)
            .board
            .iter()
            .find(|c| c.instance_id == attack.attacker_instance_id);
        let attacker_attrs = match attacker_board {
            Some(bc) => board_card_attributes(state, bc, db),
            None => db.card_attributes(db.require(&attacker_cn)),
        };
        let threatened = state
            .players
            .get(attack.defender_player_id)
            .board
            .iter()
            .find(|c| c.instance_id == attack.target_instance_id)
            .cloned();
        if let Some(ref card) = threatened {
            let attacker = StaticBattleKoAttacker {
                is_leader: attacker_is_leader,
                card_number: &attacker_cn,
                attributes: attacker_attrs,
            };
            if survives_battle_ko(state, attack.defender_player_id, card, &attacker, db) {
                events.push(json!({
                    "type": "battle-resolved",
                    "attackerPlayerId": attack.attacker_player_id.as_str(),
                    "defenderPlayerId": attack.defender_player_id.as_str(),
                    "targetInstanceId": attack.target_instance_id,
                    "attackPower": offense,
                    "defensePower": defense,
                    "outcome": "defended",
                }));
                resume_main_after_battle(state);
                return;
            }
            if !attack.ko_replacement_offered.unwrap_or(false) {
                let mechanic_options = registered_replacement_options(
                    state,
                    attack.attacker_player_id,
                    attack.defender_player_id,
                    card,
                    &attack.target_instance_id,
                    db,
                    "battle",
                );
                if !mechanic_options.is_empty() {
                    if let Some(ref mut a) = state.active_attack {
                        a.ko_replacement_offered = Some(true);
                    }
                    state.pending_effect = Some(PendingEffect::BattleKoReplacement {
                        player_id: attack.defender_player_id,
                        target_instance_id: attack.target_instance_id,
                        source_card_number: attacker_cn,
                        source_instance_id: attack.attacker_instance_id,
                        mechanic_options: Some(mechanic_options),
                    });
                    state.active_player = attack.defender_player_id;
                    return;
                }
            }
        }
        let target = {
            let defender = state.players.get_mut(attack.defender_player_id);
            let idx = defender
                .board
                .iter()
                .position(|c| c.instance_id == attack.target_instance_id)
                .expect("MISSING_ATTACK_TARGET");
            let t = defender.board.remove(idx);
            if let Some(ref don) = t.attached_don {
                defender.rested_don.extend(don.iter().cloned());
            }
            defender.trash.push(CardInstance {
                instance_id: t.instance_id.clone(),
                card_number: t.card_number.clone(),
                face_up: None,
            });
            t
        };
        let counter = state
            .character_koed_on_turn
            .get_or_insert(TurnPlayerCounter { p1: None, p2: None });
        match attack.defender_player_id {
            PlayerId::P1 => counter.p1 = Some(state.turn as i64),
            PlayerId::P2 => counter.p2 = Some(state.turn as i64),
        }
        events.push(json!({
            "type": "battle-resolved",
            "attackerPlayerId": attack.attacker_player_id.as_str(),
            "defenderPlayerId": attack.defender_player_id.as_str(),
            "targetInstanceId": attack.target_instance_id,
            "attackPower": offense,
            "defensePower": defense,
            "outcome": "character-ko",
        }));
        events.push(json!({
            "type": "character-ko",
            "playerId": attack.defender_player_id.as_str(),
            "cardInstanceId": target.instance_id,
            "cardNumber": target.card_number,
            "sourceCardNumber": attacker_cn,
        }));
        let target_snap = Some(crate::mechanic_dsl::SourceSnapshot::Board(Box::new(target.clone())));
        let on_ko = create_on_ko_result(
            state,
            attack.defender_player_id,
            CardInstance {
                instance_id: target.instance_id,
                card_number: target.card_number,
                face_up: None,
            },
            target_snap,
            db,
            "battle",
        );
        events.extend(on_ko.events);
        if let Some(pending) = on_ko.pending {
            let pid = pending.player_id();
            state.active_attack = None;
            state.pending_effect = Some(pending);
            state.pending_effect_resume = Some(PendingEffectResume {
                phase: Phase::Main,
                player_id: attack.attacker_player_id,
            });
            state.phase = Phase::Main;
            state.active_player = pid;
        } else {
            resume_main_after_battle(state);
        }
        return;
    }

    if !attack.damage_replacement_offered.unwrap_or(false) {
        let prot_ids: Vec<String> = damage_replacement_protectors(state, attack.defender_player_id, db)
            .into_iter()
            .map(|c| c.instance_id.clone())
            .collect();
        if !prot_ids.is_empty() {
            let attacker_cn = attacking_card_number(state, &attack);
            if let Some(ref mut a) = state.active_attack {
                a.damage_replacement_offered = Some(true);
            }
            state.pending_effect = Some(PendingEffect::DamageReplacement {
                player_id: attack.defender_player_id,
                protector_instance_ids: prot_ids,
                source_card_number: attacker_cn,
                source_instance_id: attack.attacker_instance_id,
            });
            state.active_player = attack.defender_player_id;
            return;
        }
    }

    let life_opt = {
        let defender = state.players.get_mut(attack.defender_player_id);
        if defender.life.is_empty() {
            None
        } else {
            Some(defender.life.remove(0))
        }
    };
    let Some(life) = life_opt else {
        state.active_attack = None;
        state.phase = Phase::Finished;
        state.winner = Some(attack.attacker_player_id);
        state.result_reason = Some(GameResultReason::Life);
        events.push(json!({
            "type": "battle-resolved",
            "attackerPlayerId": attack.attacker_player_id.as_str(),
            "defenderPlayerId": attack.defender_player_id.as_str(),
            "targetInstanceId": attack.target_instance_id,
            "attackPower": offense,
            "defensePower": defense,
            "outcome": "game-win",
        }));
        events.push(json!({
            "type": "game-ended",
            "winner": attack.attacker_player_id.as_str(),
            "reason": "life",
        }));
        return;
    };

    let life_remaining = state.players.get(attack.defender_player_id).life.len();
    events.push(json!({
        "type": "battle-resolved",
        "attackerPlayerId": attack.attacker_player_id.as_str(),
        "defenderPlayerId": attack.defender_player_id.as_str(),
        "targetInstanceId": attack.target_instance_id,
        "attackPower": offense,
        "defensePower": defense,
        "outcome": "damage",
    }));
    events.push(json!({
        "type": "damage-taken",
        "playerId": attack.defender_player_id.as_str(),
        "lifeRemaining": life_remaining,
    }));

    let attacker_has_kw = |kw: Keyword| -> bool {
        if attack.attacker_instance_id == attacker_leader_id {
            has_leader_keyword(state, attack.attacker_player_id, kw, db)
        } else {
            state
                .players
                .get(attack.attacker_player_id)
                .board
                .iter()
                .find(|c| c.instance_id == attack.attacker_instance_id)
                .is_some_and(|c| has_keyword(state, attack.attacker_player_id, c, kw, db))
        }
    };

    let has_banish = attacker_has_kw(Keyword::Banish);
    if attacker_has_kw(Keyword::DoubleAttack) {
        state.pending_battle_damage = Some(PendingBattleDamage {
            player_id: attack.defender_player_id,
            remaining: 1,
            banish: if has_banish { Some(true) } else { None },
        });
    }

    let life_sigs = [MechanicSignal::CardMoved {
        card: life.clone(),
        card_snapshot: None,
        owner_id: attack.defender_player_id,
        from: CardZone::Life,
        to: CardZone::Hand,
        source_card_number: None,
        source_player_id: None,
        by_leader_attack: attack.attacker_instance_id == attacker_leader_id,
        ko: false,
    }];
    let life_watchers = get_mechanic_signal_invocations(state, &life_sigs, false, db, true);
    if !life_watchers.is_empty() {
        state
            .pending_damage_reactions
            .get_or_insert_with(Vec::new)
            .extend(life_watchers);
    }

    if has_banish {
        let iid = life.instance_id.clone();
        let cn = life.card_number.clone();
        state
            .players
            .get_mut(attack.defender_player_id)
            .trash
            .push(life);
        events.push(json!({
            "type": "card-moved",
            "playerId": attack.defender_player_id.as_str(),
            "cardInstanceId": iid,
            "cardNumber": cn,
            "from": "life",
            "to": "trash",
        }));
        resume_main_after_battle(state);
        return;
    }

    if opens_trigger_window(state, attack.defender_player_id, &life, db) {
        let mut ev = json!({
            "type": "card-revealed",
            "playerId": attack.defender_player_id.as_str(),
            "cardNumber": life.card_number,
            "sourceCardNumber": life.card_number,
        });
        if life.face_up != Some(true) {
            ev["visibleTo"] = json!(attack.defender_player_id.as_str());
        }
        events.push(ev);
        state.pending_trigger = Some(PendingTrigger {
            player_id: attack.defender_player_id,
            card: life,
            resume: None,
            from_effect: None,
        });
        state.phase = Phase::Trigger;
        state.active_player = attack.defender_player_id;
        return;
    }

    let move_events = bank_damaged_life_card(state, attack.defender_player_id, life, db);
    events.extend(move_events);
    resume_main_after_battle(state);
}
