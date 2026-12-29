use crate::action_costs::{
    cost_of_effect, cost_of_program, don_added_by_optional_payoff, don_added_by_program,
    payoff_of_effect, program_buffs_own_power_for_the_turn, program_changes_nothing,
    program_keyword_grant, program_rested_don_gift, program_selects_nothing,
};
use crate::effect_semantics::{
    activation_semantics, block_semantics, counter_event_semantics, counter_semantics,
    hidden_pick_position, pending_option_semantics, play_card_semantics, trigger_semantics,
};
use crate::types::{
    card_zone_str, ActionCost, EffectOption, ExtendedActionCost, RichLegalAction,
};
use open_optcg_engine::ability_availability::activate_main_available;
use open_optcg_engine::battle::eligible_when_attacking_program;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::don::{active_don_owner, don_pool_size};
use open_optcg_engine::engine::legal_action_ids;
use open_optcg_engine::mechanic_conditions::{
    condition_matches, don_power_applies, SOURCE_BINDING,
};
use open_optcg_engine::mechanic_dsl::{
    Keyword, MechanicContext, MechanicEffect, MechanicPendingChoice, MechanicProgram, PlayerId,
};
use open_optcg_engine::model::{
    ActiveAttack, BoardCard, CardInstance, GameState, PendingEffect, StageCard,
};
use open_optcg_engine::program_analysis::{
    counter_event_forecast_power, program_battle_power, program_turn_power,
};
use open_optcg_engine::static_dsl::CardCategory;
use open_optcg_engine::static_eval::{
    current_power, effects_negated, hand_counter_power, has_keyword, on_play_effects_negated,
    play_cost_from_hand,
};
use std::collections::BTreeMap;

fn payoff_names_binding_val(node: &serde_json::Value, bind: &str) -> bool {
    match node {
        serde_json::Value::String(s) => s == bind,
        serde_json::Value::Array(arr) => arr.iter().any(|e| payoff_names_binding_val(e, bind)),
        serde_json::Value::Object(map) => map.iter().any(|(k, v)| {
            k != "perCard" && k != "perCards" && payoff_names_binding_val(v, bind)
        }),
        _ => false,
    }
}

fn payoff_names_binding_eff(eff: &MechanicEffect, bind: &str) -> bool {
    serde_json::to_value(eff).is_ok_and(|v| payoff_names_binding_val(&v, bind))
}

fn counter_shortfall(attack_power: i64, defense_power: i64) -> i64 {
    (attack_power - defense_power + 1).max(0)
}

fn can_block_board(state: &GameState, player_id: PlayerId, card: &BoardCard, db: &CardDb) -> bool {
    if card.rested
        || card
            .cannot_rest_until_turn
            .is_some_and(|t| t >= state.turn)
        || card
            .blocker_disabled_until_turn
            .is_some_and(|t| t >= state.turn)
        || state
            .active_attack
            .as_ref()
            .is_some_and(|a| a.blockers_disabled == Some(true))
    {
        return false;
    }
    card.blocker_until_turn.is_some_and(|t| t >= state.turn)
        || has_keyword(state, player_id, card, Keyword::Blocker, db)
}

fn pending_defense_boost(
    state: &GameState,
    defender_id: PlayerId,
    target_id: &str,
    attacker_id: &str,
    db: &CardDb,
) -> (i64, i64) {
    let target_is_leader = target_id == format!("{}-leader", defender_id.as_str());
    let target_cn = if target_is_leader {
        state.players.get(defender_id).leader_card_number.clone()
    } else if let Some(c) = state
        .players
        .get(defender_id)
        .board
        .iter()
        .find(|c| c.instance_id == target_id)
    {
        c.card_number.clone()
    } else {
        return (0, 0);
    };
    let target_bp = open_optcg_engine::mechanic_conditions::BattleParticipant {
        instance_id: target_id.to_string(),
        card_number: target_cn,
        is_leader: target_is_leader,
    };
    let att_pid = defender_id.opponent();
    let att_is_leader = attacker_id == format!("{}-leader", att_pid.as_str());
    let att_bp = if att_is_leader {
        Some(open_optcg_engine::mechanic_conditions::BattleParticipant {
            instance_id: attacker_id.to_string(),
            card_number: state.players.get(att_pid).leader_card_number.clone(),
            is_leader: true,
        })
    } else {
        state
            .players
            .get(att_pid)
            .board
            .iter()
            .find(|c| c.instance_id == attacker_id)
            .map(|c| open_optcg_engine::mechanic_conditions::BattleParticipant {
                instance_id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
                is_leader: false,
            })
    };

    let def_p = state.players.get(defender_id);
    let mut cands: Vec<(CardInstance, bool)> = Vec::new();
    cands.push((
        CardInstance {
            instance_id: format!("{}-leader", defender_id.as_str()),
            card_number: def_p.leader_card_number.clone(),
            face_up: None,
        },
        !def_p.leader_rested,
    ));
    for c in &def_p.board {
        cands.push((
            CardInstance {
                instance_id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
                face_up: c.face_up,
            },
            !c.rested,
        ));
    }
    if let Some(ref st) = def_p.stage {
        cands.push((
            CardInstance {
                instance_id: st.instance_id.clone(),
                card_number: st.card_number.clone(),
                face_up: st.face_up,
            },
            !st.rested,
        ));
    }

    let mut battle_total = 0i64;
    let mut turn_total = 0i64;
    for (src, is_active) in cands {
        let Some(prog) = db.on_opponent_attack.get(&src.card_number) else {
            continue;
        };
        if effects_negated(state, &src.instance_id, db) {
            continue;
        }
        let key = match &prog.once_per_turn_key {
            Some(custom) => format!("{}:{}:{custom}", state.turn, defender_id.as_str()),
            None => format!(
                "{}:{}:{}:on-opponent-attack",
                state.turn,
                defender_id.as_str(),
                src.instance_id
            ),
        };
        if prog.once_per_turn && state.once_per_turn.iter().any(|k| k == &key) {
            continue;
        }
        if let Some(ref req) = prog.requires {
            if let Some(hc) = req.hand_cards {
                if (def_p.hand.len() as i64) < hc {
                    continue;
                }
            }
            if req.source_active.unwrap_or(false) && !is_active {
                continue;
            }
            if let Some(ld) = req.leader_don {
                if (def_p.leader_attached_don.len() as i64) < ld {
                    continue;
                }
            }
            if let Some(ad) = req.active_don {
                if (def_p.active_don.len() as i64) < ad {
                    continue;
                }
            }
            if let Some(dc) = req.field_don {
                if (open_optcg_engine::don::field_don_count(state, defender_id) as i64) < dc {
                    continue;
                }
            }
            if let Some(ref hoc) = req.hand_cards_of_category {
                let have = def_p
                    .hand
                    .iter()
                    .filter(|h| {
                        let cat = CardDb::category_str(db.require(&h.card_number).category);
                        hoc.categories.iter().any(|want| want == cat)
                    })
                    .count() as i64;
                if have < hoc.count {
                    continue;
                }
            }
        }
        let self_bp = program_battle_power(
            &prog.program,
            open_optcg_engine::mechanic_dsl::PlayerRefOrEither::Self_,
            &target_bp,
            db,
        );
        let opp_bp = att_bp.as_ref().map_or(0, |a| {
            program_battle_power(
                &prog.program,
                open_optcg_engine::mechanic_dsl::PlayerRefOrEither::Opponent,
                a,
                db,
            )
        });
        let net = self_bp - opp_bp;
        let turn_inc = program_turn_power(&prog.program, &target_bp, &src.instance_id);
        if net == 0 && turn_inc == 0 {
            continue;
        }
        battle_total += net;
        turn_total += turn_inc;
    }
    (battle_total, turn_total)
}

#[allow(clippy::too_many_arguments)]
fn don_needed_to_reach(
    state: &mut GameState,
    player_id: PlayerId,
    attacker_id: &str,
    target_id: &str,
    attack_power: i64,
    board_target: i64,
    effective_target: i64,
    db: &CardDb,
) -> (Option<i64>, Option<i64>) {
    let divided = |target: i64, from: i64, spent: i64| -> i64 {
        spent + ((target - from + 999) / 1000)
    };
    let answer = |target: i64, reached: Option<i64>, at: i64, spent: i64| -> Option<i64> {
        if attack_power >= target {
            None
        } else {
            Some(reached.unwrap_or_else(|| divided(target, at, spent)))
        }
    };
    let is_leader = attacker_id == format!("{}-leader", player_id.as_str());
    let board_pos = if is_leader {
        None
    } else {
        state
            .players
            .get(player_id)
            .board
            .iter()
            .position(|c| c.instance_id == attacker_id)
    };
    if !is_leader && board_pos.is_none() {
        return (
            answer(board_target, None, attack_power, 0),
            answer(effective_target, None, attack_power, 0),
        );
    }
    if attack_power >= effective_target && attack_power >= board_target {
        return (None, None);
    }

    let active_before = state.players.get(player_id).active_don.clone();
    let attached_before = if is_leader {
        Some(state.players.get(player_id).leader_attached_don.clone())
    } else {
        state.players.get(player_id).board[board_pos.unwrap()]
            .attached_don
            .clone()
    };
    let attack_before = state.active_attack.take();
    state.active_attack = Some(ActiveAttack {
        attacker_player_id: player_id,
        defender_player_id: player_id.opponent(),
        attacker_instance_id: attacker_id.to_string(),
        target_instance_id: target_id.to_string(),
        battle_attack_bonus: 0,
        counter_power: 0,
        blockers_disabled: None,
        defender_leader_don_at_declaration: None,
        ko_replacement_offered: None,
        damage_replacement_offered: None,
        on_opponent_attack_offered: None,
        on_opponent_attack_pending: None,
        leader_watcher_offered: None,
        leader_watcher_pending: None,
    });
    let mut reached_board: Option<i64> = None;
    let mut reached_eff: Option<i64> = None;
    let mut power = attack_power;
    let mut spent = 0i64;
    for given in 1..=active_before.len() {
        let Some(moved) = state.players.get_mut(player_id).active_don.pop() else {
            break;
        };
        if is_leader {
            state
                .players
                .get_mut(player_id)
                .leader_attached_don
                .push(moved);
        } else {
            state.players.get_mut(player_id).board[board_pos.unwrap()]
                .attached_don
                .get_or_insert_with(Vec::new)
                .push(moved);
        }
        power = current_power(state, player_id, attacker_id, true, db);
        spent = given as i64;
        if reached_board.is_none() && power >= board_target {
            reached_board = Some(spent);
        }
        if reached_eff.is_none() && power >= effective_target {
            reached_eff = Some(spent);
        }
        if reached_board.is_some() && reached_eff.is_some() {
            break;
        }
    }
    state.active_attack = attack_before;
    state.players.get_mut(player_id).active_don = active_before;
    if is_leader {
        state.players.get_mut(player_id).leader_attached_don = attached_before.unwrap();
    } else {
        state.players.get_mut(player_id).board[board_pos.unwrap()].attached_don = attached_before;
    }
    (
        answer(board_target, reached_board, power, spent),
        answer(effective_target, reached_eff, power, spent),
    )
}

fn when_attacking_inert(
    state: &mut GameState,
    player_id: PlayerId,
    board_pos: usize,
    db: &CardDb,
) -> bool {
    let (inst_id, card_num, face_up, tax_until, rested_before) = {
        let bc = &state.players.get(player_id).board[board_pos];
        (
            bc.instance_id.clone(),
            bc.card_number.clone(),
            bc.face_up,
            bc.attack_tax_until_turn,
            bc.rested,
        )
    };
    if effects_negated(state, &inst_id, db) {
        return false;
    }
    if tax_until.is_some_and(|t| t >= state.turn) {
        return false;
    }
    let inst = CardInstance {
        instance_id: inst_id.clone(),
        card_number: card_num,
        face_up,
    };
    let Some((prog, _)) = eligible_when_attacking_program(state, player_id, &inst, db) else {
        return false;
    };
    let MechanicEffect::If {
        condition,
        else_branch: None,
        ..
    } = &prog.program.effect
    else {
        return false;
    };
    state.players.get_mut(player_id).board[board_pos].rested = true;
    let ctx = MechanicContext::from_card(player_id, inst);
    let mut bindings = BTreeMap::new();
    bindings.insert(SOURCE_BINDING.to_string(), vec![inst_id]);
    let met = condition_matches(state, &ctx, condition, &bindings, db);
    state.players.get_mut(player_id).board[board_pos].rested = rested_before;
    !met
}

struct LocatedCard {
    card: CardInstance,
    owner: PlayerId,
    zone: &'static str,
    rested: bool,
}

fn locate(state: &GameState, instance_id: &str) -> Option<LocatedCard> {
    for owner in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(owner);
        if instance_id == format!("{}-leader", owner.as_str()) {
            return Some(LocatedCard {
                card: CardInstance {
                    instance_id: instance_id.to_string(),
                    card_number: p.leader_card_number.clone(),
                    face_up: None,
                },
                owner,
                zone: "leader",
                rested: p.leader_rested,
            });
        }
        if let Some(c) = p.hand.iter().find(|c| c.instance_id == instance_id) {
            return Some(LocatedCard {
                card: c.clone(),
                owner,
                zone: "hand",
                rested: false,
            });
        }
        if let Some(c) = p.board.iter().find(|c| c.instance_id == instance_id) {
            return Some(LocatedCard {
                card: CardInstance {
                    instance_id: c.instance_id.clone(),
                    card_number: c.card_number.clone(),
                    face_up: c.face_up,
                },
                owner,
                zone: "board",
                rested: c.rested,
            });
        }
        if let Some(c) = p.trash.iter().find(|c| c.instance_id == instance_id) {
            return Some(LocatedCard {
                card: c.clone(),
                owner,
                zone: "trash",
                rested: false,
            });
        }
        if let Some(c) = p.deck.iter().find(|c| c.instance_id == instance_id) {
            return Some(LocatedCard {
                card: c.clone(),
                owner,
                zone: "deck",
                rested: false,
            });
        }
        if let Some(c) = p.life.iter().find(|c| c.instance_id == instance_id) {
            return Some(LocatedCard {
                card: c.clone(),
                owner,
                zone: "life",
                rested: false,
            });
        }
        if let Some(ref st) = p.stage {
            if st.instance_id == instance_id {
                return Some(LocatedCard {
                    card: CardInstance {
                        instance_id: st.instance_id.clone(),
                        card_number: st.card_number.clone(),
                        face_up: st.face_up,
                    },
                    owner,
                    zone: "stage",
                    rested: st.rested,
                });
            }
        }
    }
    None
}

fn describe_card(
    state: &GameState,
    deciding_pid: PlayerId,
    loc: LocatedCard,
    via: Option<&str>,
    amount: Option<i64>,
    db: &CardDb,
) -> EffectOption {
    let via_loc = via.and_then(|v| locate(state, v));
    let rested = match loc.zone {
        "board" | "stage" => Some(loc.rested),
        _ => None,
    };
    let current_pow = match loc.zone {
        "board" | "leader" => Some(current_power(
            state,
            loc.owner,
            &loc.card.instance_id,
            don_power_applies(state, loc.owner),
            db,
        )),
        _ => None,
    };
    EffectOption::Card {
        instance_id: loc.card.instance_id,
        card_number: loc.card.card_number,
        owner: if loc.owner == deciding_pid {
            "self"
        } else {
            "opponent"
        },
        zone: loc.zone,
        amount,
        current_power: current_pow,
        rested,
        via_instance_id: via_loc.as_ref().map(|v| v.card.instance_id.clone()),
        via_card_number: via_loc.map(|v| v.card.card_number),
    }
}

fn describe_effect_option(
    state: &GameState,
    deciding_pid: PlayerId,
    option_id: &str,
    db: &CardDb,
) -> EffectOption {
    if option_id == "skip" || option_id == "none" {
        return EffectOption::Skip;
    }
    match option_id {
        "apply" => return EffectOption::Confirm { choice: "apply" },
        "done" => return EffectOption::Confirm { choice: "done" },
        "activate" => return EffectOption::Confirm { choice: "activate" },
        "top" => return EffectOption::Position { position: "top" },
        "bottom" => return EffectOption::Position { position: "bottom" },
        "leader" => return EffectOption::Resource { resource: "leader" },
        "don" => return EffectOption::Resource { resource: "don" },
        _ => {}
    }
    let pending = state.pending_effect.as_ref();
    let pending_choice = pending.and_then(|p| match p {
        PendingEffect::MechanicChoice { choice, .. } => Some(choice.as_ref()),
        _ => None,
    });
    if let Some(MechanicPendingChoice::Choice { branches, .. }) = pending_choice {
        if branches.iter().any(|b| b.id == option_id) {
            if let Some(rest) = option_id.strip_prefix("cost-") {
                if let Ok(n) = rest.parse::<i64>() {
                    return EffectOption::Cost { cost: n };
                }
            }
            return EffectOption::Mode {
                mode: option_id.to_string(),
            };
        }
    }
    if let Some(MechanicPendingChoice::BlindHandPick {
        target_player_id, ..
    }) = pending_choice
    {
        return EffectOption::FaceDown {
            owner: if *target_player_id == deciding_pid {
                "self"
            } else {
                "opponent"
            },
            zone: "hand",
        };
    }
    if let Some(MechanicPendingChoice::OrderToBottom { instance_ids, .. }) = pending_choice {
        if option_id.starts_with("order:") {
            return EffectOption::Order {
                count: instance_ids.len(),
            };
        }
    }
    if let Some(PendingEffect::ReturnDon {
        player_id,
        origins,
        on_field_at_payment,
        ..
    }) = pending
    {
        if let Some(pool) = option_id.strip_prefix("return-don:") {
            let matching_origins = origins.iter().filter(|o| o.as_str() == pool).count() as i64;
            let available = don_pool_size(
                state,
                *player_id,
                pool,
                on_field_at_payment.as_deref(),
            ) as i64
                + matching_origins;
            if pool == "active" {
                return EffectOption::DonReturn {
                    pool: "active",
                    card_instance_id: None,
                    available,
                    remaining: origins.len() as i64,
                };
            }
            if pool == "rested" {
                return EffectOption::DonReturn {
                    pool: "rested",
                    card_instance_id: None,
                    available,
                    remaining: origins.len() as i64,
                };
            }
            if let Some(attached) = locate(state, pool) {
                return EffectOption::DonReturn {
                    pool: "attached",
                    card_instance_id: Some(attached.card.instance_id),
                    available,
                    remaining: origins.len() as i64,
                };
            }
        }
    }
    if let Some(MechanicPendingChoice::ReturnDonChoice { .. }) = pending_choice {
        if let Some(rest) = option_id.strip_prefix("return:") {
            if let Ok(n) = rest.parse::<i64>() {
                return EffectOption::DonReturnCount { count: n };
            }
        }
    }
    if active_don_owner(state, option_id).is_some() {
        return EffectOption::Resource { resource: "don" };
    }
    let raw_id = option_id.rsplit(':').next().unwrap_or(option_id);
    if let Some((_, Some(pos))) = hidden_pick_position(state, raw_id) {
        if let Some(MechanicPendingChoice::Cards { selector, .. }) = pending_choice {
            if selector.position.is_some() {
                return EffectOption::Position { position: pos };
            }
        }
    }
    if let Some(loc) = locate(state, option_id) {
        return describe_card(state, deciding_pid, loc, None, None, db);
    }
    let parts: Vec<&str> = option_id.split(':').collect();
    if parts.len() < 2 {
        return EffectOption::Other;
    }
    if parts[0] == "cost" {
        if let Ok(c) = parts[1].parse::<i64>() {
            return EffectOption::Cost { cost: c };
        }
        return EffectOption::Other;
    }
    if parts[1] == "skip" || parts[1] == "none" {
        return EffectOption::Skip;
    }
    let Some(loc) = locate(state, parts[1]) else {
        return EffectOption::Other;
    };
    let tail = parts.get(2).copied();
    let amount = tail.and_then(|t| t.parse::<i64>().ok());
    let via = if amount.is_none() { tail } else { None };
    describe_card(state, deciding_pid, loc, via, amount, db)
}

#[derive(Default)]
struct PlayAnnotations {
    selects_nothing: bool,
    grants: Option<Keyword>,
    don_gift: Option<(i64, &'static str)>,
    cost: Option<ActionCost>,
    ramps: Option<(i64, i64)>,
    payoffs: u32,
    semantics: Option<crate::types::ActionSemantics>,
}

fn play_card_annotations(
    state: &GameState,
    player_id: PlayerId,
    instance: &CardInstance,
    cost: i64,
    category: CardCategory,
    db: &CardDb,
) -> PlayAnnotations {
    let mut post = state.clone();
    let cost_u = cost.max(0) as usize;
    {
        let p = post.players.get_mut(player_id);
        p.hand.retain(|c| c.instance_id != instance.instance_id);
        let split = cost_u.min(p.active_don.len());
        let spent: Vec<String> = p.active_don.drain(..split).collect();
        p.rested_don.extend(spent);
        if category == CardCategory::Stage {
            p.stage = Some(StageCard {
                instance_id: instance.instance_id.clone(),
                card_number: instance.card_number.clone(),
                face_up: instance.face_up,
                rested: false,
            });
        } else {
            p.board.push(BoardCard {
                instance_id: instance.instance_id.clone(),
                card_number: instance.card_number.clone(),
                face_up: instance.face_up,
                rested: false,
                played_turn: Some(state.turn),
                attached_don: Some(Vec::new()),
                power_modifiers: Some(Vec::new()),
                cost_modifiers: Some(Vec::new()),
                base_power_overrides: None,
                rush_until_turn: None,
                rush_character_until_turn: None,
                blocker_until_turn: None,
                blocker_disabled_until_turn: None,
                cannot_attack_until_turn: None,
                cannot_attack_source_card_number: None,
                cannot_rest_until_turn: None,
                cannot_rest_source_card_number: None,
                cannot_refresh_until_turn: None,
                attack_tax_until_turn: None,
                attack_tax_hand_cards: None,
                attack_tax_source_card_number: None,
                battle_ko_immune_until_turn: None,
                double_attack_until_turn: None,
                banish_until_turn: None,
                unblockable_until_turn: None,
                attacks_active_until_turn: None,
                ko_immune_to_effects_until_turn: None,
                ko_immune_to_opponent_effects_until_turn: None,
                granted_attributes: None,
                remembered_target: None,
            });
        }
    }
    let mut candidates: Vec<&MechanicProgram> = Vec::new();
    if !on_play_effects_negated(state, player_id, db) {
        if let Some(op) = db.on_play.get(&instance.card_number) {
            candidates.push(op);
        }
    }
    if let Some(am) = db.activate_main.get(&instance.card_number) {
        if activate_main_available(&post, player_id, instance, am, db) {
            candidates.push(&am.program);
        }
    }
    if candidates.is_empty() {
        return PlayAnnotations::default();
    }
    let ctx = MechanicContext::from_card(player_id, instance.clone());
    let live: Vec<MechanicProgram> = candidates
        .into_iter()
        .filter(|p| !program_selects_nothing(&post, &ctx, p, db))
        .cloned()
        .collect();
    if live.is_empty() {
        let semantics = play_card_semantics(&post, player_id, instance, &[], false, db);
        return PlayAnnotations {
            selects_nothing: true,
            semantics,
            ..Default::default()
        };
    }
    let mut out = PlayAnnotations::default();
    for p in &live {
        if out.grants.is_none() {
            out.grants = program_keyword_grant(p).map(|(k, _)| k);
        }
        if out.don_gift.is_none() {
            out.don_gift = program_rested_don_gift(&ctx, p, db);
        }
        if out.cost.is_none() {
            out.cost = cost_of_program(p);
        }
        if let Some((a, r)) = don_added_by_program(p) {
            let (ca, cr) = out.ramps.unwrap_or((0, 0));
            out.ramps = Some((ca + a, cr + r));
        }
        out.payoffs |= payoff_of_effect(&p.effect);
    }
    out.semantics = play_card_semantics(&post, player_id, instance, &live, false, db);
    out
}

pub fn rich_legal_actions(
    state: &mut GameState,
    player_id: PlayerId,
    db: &CardDb,
) -> Vec<RichLegalAction> {
    let ids = legal_action_ids(state, db, player_id);
    if ids.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(ids.len());
    let mut play_count = 0i64;
    let mut act_count = 0i64;
    let mut atk_count = 0i64;

    for aid in ids {
        let rest = match aid.split_once(':') {
            Some((_, r)) => r,
            None => continue,
        };
        if rest == "mulligan:keep" {
            out.push(RichLegalAction::MulliganDecision {
                action_id: aid,
                keep: true,
            });
            continue;
        }
        if rest == "mulligan:mulligan" {
            out.push(RichLegalAction::MulliganDecision {
                action_id: aid,
                keep: false,
            });
            continue;
        }
        if let Some(target_id) = rest.strip_prefix("attach:") {
            let tid = target_id.to_string();
            out.push(RichLegalAction::AttachDon {
                action_id: aid,
                target_instance_id: tid,
            });
            continue;
        }
        if let Some(play_tail) = rest.strip_prefix("play:") {
            if let Some((_, card_id)) = play_tail.split_once(':') {
                if let Some(inst) = state
                    .players
                    .get(player_id)
                    .hand
                    .iter()
                    .find(|c| c.instance_id == card_id)
                    .cloned()
                {
                    let def = db.require(&inst.card_number);
                    let cost = play_cost_from_hand(
                        state,
                        player_id,
                        &inst.card_number,
                        def.cost.unwrap_or(0),
                        db,
                    );
                    let ann = play_card_annotations(state, player_id, &inst, cost, def.category, db);
                    play_count += 1;
                    out.push(RichLegalAction::PlayCard {
                        action_id: aid,
                        card_instance_id: inst.instance_id,
                        selects_nothing: ann.selects_nothing,
                        grants: ann.grants,
                        don_gift: ann.don_gift,
                        cost: ann.cost,
                        ramps: ann.ramps,
                        payoffs: ann.payoffs,
                        semantics: ann.semantics,
                    });
                    continue;
                }
            }
        }
        if let Some(option_id) = rest.strip_prefix("activate:") {
            act_count += 1;
            if let Some(card_id) = option_id.strip_prefix("mechanic-event:") {
                if let Some(inst) = state
                    .players
                    .get(player_id)
                    .hand
                    .iter()
                    .find(|c| c.instance_id == card_id)
                    .cloned()
                {
                    let ep = db.event_main.get(&inst.card_number).unwrap();
                    let grant = program_keyword_grant(&ep.program).map(|(k, _)| k);
                    let cost = ActionCost {
                        returns_don: ep.don_minus.filter(|&v| v > 0),
                        rests_don: ep.rest_don.filter(|&v| v > 0),
                        trashes_from_hand: ep.trash_from_hand.filter(|&v| v > 0),
                    };
                    let cost_opt = if cost.is_empty() { None } else { Some(cost) };
                    let ext_cost = ExtendedActionCost {
                        returns_don: ep.don_minus.unwrap_or(0),
                        rests_don: ep.rest_don.unwrap_or(0),
                        trashes_from_hand: ep.trash_from_hand.unwrap_or(0),
                        ..Default::default()
                    };
                    let ramps = don_added_by_program(&ep.program);
                    let ctx = MechanicContext::from_card(player_id, inst.clone());
                    let sel_nothing = program_selects_nothing(state, &ctx, &ep.program, db);
                    let sem = activation_semantics(
                        state,
                        player_id,
                        &inst,
                        Some(&ep.program),
                        sel_nothing,
                        if ext_cost.is_empty() { None } else { Some(ext_cost) },
                        ramps,
                        None,
                        None,
                        db,
                    );
                    let oid = option_id.to_string();
                    out.push(RichLegalAction::ActivateMain {
                        action_id: aid,
                        option_id: oid,
                        source_card_number: inst.card_number,
                        source_instance_id: inst.instance_id,
                        target_instance_id: None,
                        amount: None,
                        position: None,
                        selects_nothing: sel_nothing,
                        changes_nothing: false,
                        grants: grant,
                        don_gift: None,
                        cost: cost_opt,
                        ramps,
                        semantics: sem,
                    });
                    continue;
                }
            }
            if let Some(src_id) = option_id.strip_prefix("mechanic-main:") {
                if let Some(loc) = locate(state, src_id) {
                    let am = db.activate_main.get(&loc.card.card_number).unwrap();
                    let grant = program_keyword_grant(&am.program).map(|(k, _)| k);
                    let ctx = MechanicContext::from_card(player_id, loc.card.clone());
                    let gift = program_rested_don_gift(&ctx, &am.program, db);
                    let cost = cost_of_program(&am.program);
                    let ramps = don_added_by_program(&am.program);
                    let sel_nothing = program_selects_nothing(state, &ctx, &am.program, db);
                    let chg_nothing = program_changes_nothing(state, &ctx, &am.program, db);
                    let sem = activation_semantics(
                        state,
                        player_id,
                        &loc.card,
                        Some(&am.program),
                        sel_nothing || chg_nothing,
                        None,
                        None,
                        None,
                        None,
                        db,
                    );
                    let oid = option_id.to_string();
                    out.push(RichLegalAction::ActivateMain {
                        action_id: aid,
                        option_id: oid,
                        source_card_number: loc.card.card_number,
                        source_instance_id: loc.card.instance_id,
                        target_instance_id: None,
                        amount: None,
                        position: None,
                        selects_nothing: sel_nothing,
                        changes_nothing: chg_nothing,
                        grants: grant,
                        don_gift: gift,
                        cost,
                        ramps,
                        semantics: sem,
                    });
                    continue;
                }
            }
        }
        if let Some(atk_tail) = rest.strip_prefix("attack:") {
            if let Some((att_id, tgt_id)) = atk_tail.split_once(':') {
                atk_count += 1;
                let def_pid = player_id.opponent();
                let att_is_leader = att_id == format!("{}-leader", player_id.as_str());
                let saved_atk = state.active_attack.take();
                state.active_attack = Some(ActiveAttack {
                    attacker_player_id: player_id,
                    defender_player_id: def_pid,
                    attacker_instance_id: att_id.to_string(),
                    target_instance_id: tgt_id.to_string(),
                    battle_attack_bonus: 0,
                    counter_power: 0,
                    blockers_disabled: None,
                    defender_leader_don_at_declaration: None,
                    ko_replacement_offered: None,
                    damage_replacement_offered: None,
                    on_opponent_attack_offered: None,
                    on_opponent_attack_pending: None,
                    leader_watcher_offered: None,
                    leader_watcher_pending: None,
                });
                let attack_power = current_power(state, player_id, att_id, true, db);
                let board_pos = state
                    .players
                    .get(player_id)
                    .board
                    .iter()
                    .position(|c| c.instance_id == att_id);
                let inert_wa = board_pos.is_some_and(|p| when_attacking_inert(state, player_id, p, db));
                state.active_attack = saved_atk;
                let target_power = current_power(state, def_pid, tgt_id, false, db);
                let attacker_is_blocker = board_pos
                    .is_some_and(|p| can_block_board(state, player_id, &state.players.get(player_id).board[p], db));
                let (p_battle, p_turn) = pending_defense_boost(state, def_pid, tgt_id, att_id, db);
                let eff_target = target_power + p_battle + p_turn;
                let (don_win, don_reach) = don_needed_to_reach(
                    state,
                    player_id,
                    att_id,
                    tgt_id,
                    attack_power,
                    target_power,
                    eff_target,
                    db,
                );
                let unspent = state.players.get(player_id).active_don.len() as i64;
                let attacker_s = att_id.to_string();
                let target_s = tgt_id.to_string();
                out.push(RichLegalAction::Attack {
                    action_id: aid,
                    attacker_instance_id: attacker_s,
                    target_instance_id: target_s,
                    attack_power,
                    target_power,
                    effective_target_power: eff_target,
                    counter_shortfall: counter_shortfall(attack_power, target_power),
                    don_to_reach: don_reach,
                    don_to_win_battle: don_win,
                    unspent_active_don: unspent,
                    attacker_is_blocker,
                    attacker_is_leader: att_is_leader,
                    when_attacking_inert: inert_wa,
                });
                continue;
            }
        }
        if let Some(blocker_id) = rest.strip_prefix("block:") {
            let sem = block_semantics(state, player_id);
            let bid = blocker_id.to_string();
            out.push(RichLegalAction::Block {
                action_id: aid,
                blocker_instance_id: bid,
                semantics: sem,
            });
            continue;
        }
        if let Some(ctr_tail) = rest.strip_prefix("counter:") {
            let (card_id, target_opt) = match ctr_tail.split_once(':') {
                Some((c, t)) => (c, Some(t)),
                None => (ctr_tail, None),
            };
            let cp = state
                .players
                .get(player_id)
                .hand
                .iter()
                .find(|c| c.instance_id == card_id)
                .map(|c| {
                    db.require(&c.card_number).counter.unwrap_or(0)
                        + hand_counter_power(state, player_id, &c.card_number, db)
                })
                .unwrap_or(0);
            let sem = counter_semantics(state, player_id, cp, target_opt);
            let cid = card_id.to_string();
            let tid = target_opt.map(str::to_string);
            out.push(RichLegalAction::Counter {
                action_id: aid,
                card_instance_id: cid,
                counter_power: cp,
                target_instance_id: tid,
                semantics: sem,
            });
            continue;
        }
        if let Some(ev_id) = rest.strip_prefix("counter-event:") {
            if let Some(ev_card) = state
                .players
                .get(player_id)
                .hand
                .iter()
                .find(|c| c.instance_id == ev_id)
                .cloned()
            {
                let cp = counter_event_forecast_power(state, player_id, &ev_card.card_number, db);
                let sem = counter_event_semantics(state, player_id, &ev_card, cp, db);
                out.push(RichLegalAction::ActivateCounterEvent {
                    action_id: aid,
                    event_instance_id: ev_card.instance_id,
                    source_card_number: ev_card.card_number,
                    counter_power: cp,
                    semantics: sem,
                });
                continue;
            }
        }
        if let Some(opt_id) = rest.strip_prefix("trigger:") {
            if let Some(ref trig) = state.pending_trigger {
                let trig_card = trig.card.clone();
                let trig_pid = trig.player_id;
                let prog = db.trigger.get(&trig_card.card_number);
                let is_activate = opt_id == "activate";
                let sel_nothing = is_activate
                    && prog.is_some_and(|p| {
                        let ctx = MechanicContext::from_card(trig_pid, trig_card.clone());
                        program_selects_nothing(state, &ctx, p, db)
                    });
                let self_pow_turn = is_activate
                    && prog.is_some_and(program_buffs_own_power_for_the_turn);
                let ramps = if is_activate {
                    prog.and_then(|p| {
                        let e = match &p.effect {
                            MechanicEffect::Optional { effect, .. } => effect.as_ref(),
                            other => other,
                        };
                        don_added_by_optional_payoff(e)
                    })
                } else {
                    None
                };
                let sem = trigger_semantics(
                    state,
                    trig_pid,
                    &trig_card,
                    opt_id,
                    None,
                    sel_nothing,
                    db,
                );
                let oid = opt_id.to_string();
                out.push(RichLegalAction::ResolveTrigger {
                    action_id: aid,
                    option_id: oid,
                    source_card_number: trig_card.card_number,
                    target_instance_id: None,
                    selects_nothing: sel_nothing,
                    self_power_for_the_turn: self_pow_turn,
                    ramps,
                    semantics: sem,
                });
                continue;
            }
        }
        if let Some(opt_id) = rest.strip_prefix("effect:") {
            if let Some(ref pending) = state.pending_effect {
                let scn = pending.source_card_number().to_string();
                let option = describe_effect_option(state, player_id, opt_id, db);
                let (grants, don_gift, destination, modifies_power, cost, payoffs, ramps) =
                    match pending {
                        PendingEffect::MechanicChoice { choice, .. } => match choice.as_ref() {
                            MechanicPendingChoice::Cards {
                                bind, effect, ..
                            } => {
                                let g = match effect.as_ref() {
                                    MechanicEffect::GrantKeyword { keyword, .. } => Some(*keyword),
                                    _ => None,
                                };
                                let mp = match effect.as_ref() {
                                    MechanicEffect::ModifyPower {
                                        binding,
                                        amount,
                                        expires_after_turns,
                                        ..
                                    } if binding == bind => {
                                        Some((*amount, *expires_after_turns == 0))
                                    }
                                    _ => None,
                                };
                                let dest_eff = match effect.as_ref() {
                                    MechanicEffect::Sequence { effects } => {
                                        match effects.first() {
                                            Some(first @ MechanicEffect::Move { binding, .. })
                                                if binding == bind
                                                    && !effects[1..]
                                                        .iter()
                                                        .any(|s| payoff_names_binding_eff(s, bind)) =>
                                            {
                                                Some(first)
                                            }
                                            _ => None,
                                        }
                                    }
                                    other => Some(other),
                                };
                                let dst = dest_eff.and_then(|de| {
                                    if let MechanicEffect::Move { binding, to, .. } = de {
                                        if binding == bind {
                                            let dp = match to.player {
                                                open_optcg_engine::mechanic_dsl::PlayerRefOrOwner::Owner => "owner",
                                                open_optcg_engine::mechanic_dsl::PlayerRefOrOwner::Self_ => {
                                                    if choice.execution().context.source_player_id == player_id { "self" } else { "opponent" }
                                                }
                                                open_optcg_engine::mechanic_dsl::PlayerRefOrOwner::Opponent => {
                                                    if choice.execution().context.source_player_id.opponent() == player_id { "self" } else { "opponent" }
                                                }
                                            };
                                            return Some((card_zone_str(to.zone), dp));
                                        }
                                    }
                                    None
                                });
                                let is_card = matches!(option, EffectOption::Card { .. });
                                (
                                    g,
                                    None,
                                    if is_card { dst } else { None },
                                    if is_card { mp } else { None },
                                    None,
                                    0,
                                    None,
                                )
                            }
                            MechanicPendingChoice::GiveRestedDon {
                                count, from, ..
                            } => {
                                let from_s = match from.as_deref() {
                                    Some("active") => "active",
                                    Some("cost-area") => "cost-area",
                                    _ => "rested",
                                };
                                let c = match option {
                                    EffectOption::Card {
                                        amount: Some(a), ..
                                    } => a,
                                    _ => *count,
                                };
                                (None, Some((c, from_s)), None, None, None, 0, None)
                            }
                            MechanicPendingChoice::Optional { effect, .. } => {
                                let is_confirm = matches!(option, EffectOption::Confirm { .. });
                                (
                                    None,
                                    None,
                                    None,
                                    None,
                                    if is_confirm { cost_of_effect(effect) } else { None },
                                    if is_confirm { payoff_of_effect(effect) } else { 0 },
                                    if is_confirm { don_added_by_optional_payoff(effect) } else { None },
                                )
                            }
                            _ => (None, None, None, None, None, 0, None),
                        },
                        _ => (None, None, None, None, None, 0, None),
                    };
                let sem = pending_option_semantics(state, player_id, pending, opt_id, &option, db);
                let oid = opt_id.to_string();
                out.push(RichLegalAction::ResolveEffect {
                    action_id: aid,
                    option_id: oid,
                    source_card_number: scn,
                    option,
                    grants,
                    don_gift,
                    destination,
                    modifies_power,
                    cost,
                    payoffs,
                    ramps,
                    semantics: sem,
                });
                continue;
            }
        }
        if rest == "pass" {
            let unspent = state.players.get(player_id).active_don.len() as i64;
            out.push(RichLegalAction::Pass {
                action_id: aid,
                unspent_active_don: unspent,
                available_play_count: play_count,
                available_activation_count: act_count,
                eligible_attack_count: atk_count,
            });
            continue;
        }
        out.push(RichLegalAction::Pass {
            action_id: aid,
            unspent_active_don: 0,
            available_play_count: 0,
            available_activation_count: 0,
            eligible_attack_count: 0,
        });
    }
    out
}
