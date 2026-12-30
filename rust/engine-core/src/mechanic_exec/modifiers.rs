use crate::don::active_don_owner;
use crate::life::flip_life;
use crate::mechanic_conditions::{
    add_base_power_setter, base_card_power, battle_participant, battle_target_matches,
    don_power_applies, given_don_of_binding, printed_cost_of_binding, resolve_player_or_either,
    select_cards, set_base_card_power,
};
use crate::mechanic_dsl::{
    CardRestrictionKind, CardZone, Keyword, MechanicEffect, MechanicPendingChoice, MechanicSignal,
    OneOrManyZones, PlayerId, PlayerRestriction, SwapScope,
};
use crate::mechanic_exec::helpers::{flatten, own_turn_expiry, ExecStepContext};
use crate::model::{retarget_attack, BasePowerSetter, CardInstance, CostModifier, GrantedAttributes, PowerModifier};
use crate::static_eval::{cost_of, current_power, is_rest_immune, negate_effects};
use serde_json::json;
use std::collections::HashSet;

fn kw_str(kw: Keyword) -> &'static str {
    match kw {
        Keyword::Blocker => "Blocker",
        Keyword::Rush => "Rush",
        Keyword::RushCharacter => "Rush: Character",
        Keyword::Unblockable => "Unblockable",
        Keyword::DoubleAttack => "Double Attack",
        Keyword::Banish => "Banish",
    }
}

fn restriction_str(r: PlayerRestriction) -> &'static str {
    match r {
        PlayerRestriction::CannotPlayCharacters => "cannot-play-characters",
        PlayerRestriction::CannotDrawByEffect => "cannot-draw-by-effect",
        PlayerRestriction::CannotPlayFromHand => "cannot-play-from-hand",
        PlayerRestriction::CannotActivateDonByCharacter => "cannot-activate-don-by-character",
        PlayerRestriction::OnPlayNegated => "on-play-negated",
        PlayerRestriction::LeaderCannotAttackCharacters => "leader-cannot-attack-characters",
        PlayerRestriction::CannotAttackLeaders => "cannot-attack-leaders",
        PlayerRestriction::CannotLifeToHand => "cannot-life-to-hand",
    }
}

fn add_power_mod(
    state: &mut crate::model::GameState,
    player_id: PlayerId,
    target_id: &str,
    modifier: PowerModifier,
) {
    let p = state.players.get_mut(player_id);
    if target_id == format!("{}-leader", player_id.as_str()) {
        p.leader_power_modifiers.push(modifier);
        return;
    }
    let target = p
        .board
        .iter_mut()
        .find(|c| c.instance_id == target_id)
        .unwrap_or_else(|| panic!("MISSING_POWER_TARGET: {target_id}"));
    target.power_modifiers.get_or_insert_with(Vec::new).push(modifier);
}

pub fn handle_modifiers(
    effect: MechanicEffect,
    ctx: &mut ExecStepContext<'_>,
) -> Option<MechanicPendingChoice> {
    match effect {
        MechanicEffect::RestOpponentCards {
            player,
            count,
            max_cost,
            don_only,
            card_match,
        } => {
            let target_pid = resolve_player_or_either(&ctx.execution.context, player);
            let eligible_set: Option<HashSet<String>> = card_match.as_ref().map(|m| {
                let mut sel = m.clone();
                sel.player = Some(player);
                sel.zone = Some(OneOrManyZones::One(CardZone::Board));
                select_cards(
                    ctx.state,
                    &ctx.execution.context,
                    &sel,
                    &ctx.execution.bindings,
                    ctx.db,
                )
                .into_iter()
                .map(|c| c.instance_id)
                .collect()
            });
            let target = ctx.state.players.get(target_pid);
            let eligible_ids: Vec<String> = if don_only.unwrap_or(false) {
                Vec::new()
            } else {
                target
                    .board
                    .iter()
                    .filter(|c| {
                        if c.rested
                            || c.cannot_rest_until_turn.is_some_and(|t| t >= ctx.state.turn)
                            || is_rest_immune(ctx.state, target_pid, c, ctx.db)
                        {
                            return false;
                        }
                        if let Some(mc) = max_cost {
                            let inst = CardInstance {
                                instance_id: c.instance_id.clone(),
                                card_number: c.card_number.clone(),
                                face_up: c.face_up,
                            };
                            if cost_of(ctx.state, target_pid, &inst, Some(c), ctx.db) > mc {
                                return false;
                            }
                        }
                        eligible_set
                            .as_ref()
                            .is_none_or(|s| s.contains(&c.instance_id))
                    })
                    .map(|c| c.instance_id.clone())
                    .collect()
            };
            if eligible_ids.is_empty() && target.active_don.is_empty() {
                return None;
            }
            Some(MechanicPendingChoice::RestOpponentCards {
                execution: Box::new(ctx.execution.clone()),
                target_player_id: target_pid,
                eligible_instance_ids: eligible_ids,
                remaining: count,
            })
        }
        MechanicEffect::RestrictPlayer {
            player,
            min_base_cost,
            max_base_cost,
            restriction,
            expires_after_turns,
        } => {
            let target_pid = resolve_player_or_either(&ctx.execution.context, player);
            let until = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let p = ctx.state.players.get_mut(target_pid);
            match restriction {
                PlayerRestriction::CannotActivateDonByCharacter => {
                    p.cannot_activate_don_by_character_until_turn = Some(until);
                }
                PlayerRestriction::LeaderCannotAttackCharacters => {
                    p.leader_cannot_attack_characters_until_turn = Some(until);
                    p.leader_cannot_attack_characters_max_base_cost = max_base_cost;
                }
                PlayerRestriction::CannotAttackLeaders => {
                    p.cannot_attack_leaders_until_turn = Some(until);
                }
                PlayerRestriction::CannotLifeToHand => {
                    p.cannot_life_to_hand_until_turn = Some(until);
                }
                PlayerRestriction::CannotDrawByEffect => {
                    p.cannot_draw_by_effect_until_turn = Some(until);
                }
                PlayerRestriction::CannotPlayFromHand => {
                    p.cannot_play_from_hand_until_turn = Some(until);
                }
                PlayerRestriction::OnPlayNegated => {
                    p.on_play_negated_until_turn = Some(until);
                }
                PlayerRestriction::CannotPlayCharacters => {
                    p.cannot_play_characters_until_turn = Some(until);
                    p.cannot_play_characters_min_cost = min_base_cost;
                }
            }
            let mut ev = json!({
                "type": "player-restricted",
                "playerId": target_pid.as_str(),
                "restriction": restriction_str(restriction),
                "untilTurn": until,
                "sourceCardNumber": ctx.execution.context.source.card_number,
            });
            if let Some(m) = min_base_cost {
                ev["minBaseCost"] = json!(m);
            }
            if let Some(m) = max_base_cost {
                ev["maxBaseCost"] = json!(m);
            }
            ctx.events.push(ev);
            None
        }
        MechanicEffect::BattlePower {
            player,
            amount,
            target,
            per_card,
            binding,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let amt = match per_card {
                None => amount,
                Some(ref pc) => amount * ctx.execution.bindings.get(pc).map_or(0, Vec::len) as i64,
            };
            if ctx.state.active_attack.is_none() || amt == 0 {
                return None;
            }
            let (att_pid, att_id, tgt_id) = {
                let a = ctx.state.active_attack.as_ref().unwrap();
                (a.attacker_player_id, a.attacker_instance_id.clone(), a.target_instance_id.clone())
            };
            if let Some(bind) = binding {
                let active_target_id = if pid == att_pid { &att_id } else { &tgt_id };
                let ids = ctx.execution.bindings.get(&bind).cloned().unwrap_or_default();
                let turn = ctx.state.turn;
                let src_cn = ctx.execution.context.source.card_number.clone();
                let src_id = ctx.execution.context.source.instance_id.clone();
                for target_instance_id in ids {
                    if target_instance_id == *active_target_id {
                        let a = ctx.state.active_attack.as_mut().unwrap();
                        if pid == att_pid {
                            a.battle_attack_bonus += amt;
                        } else {
                            a.counter_power += amt;
                        }
                    } else {
                        add_power_mod(
                            ctx.state,
                            pid,
                            &target_instance_id,
                            PowerModifier {
                                amount: amt,
                                expires_at_turn: turn,
                                source_card_number: Some(src_cn.clone()),
                                source_instance_id: Some(src_id.clone()),
                                battle_scoped: Some(true),
                            },
                        );
                    }
                    ctx.events.push(json!({
                        "type": "power-changed",
                        "playerId": pid.as_str(),
                        "targetInstanceId": target_instance_id,
                        "amount": amt,
                        "expiresAtTurn": turn,
                        "sourceCardNumber": src_cn,
                        "sourceInstanceId": src_id,
                    }));
                }
                return None;
            }
            let participant = battle_participant(ctx.state, pid)?;
            if !battle_target_matches(target.as_ref(), &participant, ctx.db) {
                return None;
            }
            let a = ctx.state.active_attack.as_mut().unwrap();
            if pid == att_pid {
                a.battle_attack_bonus += amt;
            } else {
                a.counter_power += amt;
            }
            ctx.events.push(json!({
                "type": "power-changed",
                "playerId": pid.as_str(),
                "targetInstanceId": participant.instance_id,
                "amount": amt,
                "expiresAtTurn": ctx.state.turn,
                "sourceCardNumber": ctx.execution.context.source.card_number,
                "sourceInstanceId": ctx.execution.context.source.instance_id,
            }));
            None
        }
        MechanicEffect::CopyPower {
            from,
            to,
            expires_after_turns,
            base,
        } => {
            let source_id = ctx
                .execution
                .bindings
                .get(&from)
                .and_then(|v| v.first())
                .cloned()?;
            let source_owner = [PlayerId::P1, PlayerId::P2]
                .into_iter()
                .find(|&p| {
                    source_id == format!("{}-leader", p.as_str())
                        || ctx
                            .state
                            .players
                            .get(p)
                            .board
                            .iter()
                            .any(|c| c.instance_id == source_id)
                });
            let owner = source_owner?;
            let copied = if base.unwrap_or(false) {
                base_card_power(ctx.state, &source_id, ctx.db).unwrap_or(0)
            } else {
                current_power(ctx.state, owner, &source_id, don_power_applies(ctx.state, owner), ctx.db)
            };
            let expires_at_turn = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let targets = ctx.execution.bindings.get(&to).cloned().unwrap_or_default();
            for tid in targets {
                add_base_power_setter(
                    ctx.state,
                    &tid,
                    BasePowerSetter {
                        value: copied,
                        expires_at_turn,
                        battle_scoped: None,
                    },
                    ctx.db,
                );
            }
            None
        }
        MechanicEffect::SetBasePower {
            binding,
            value,
            expires_after_turns,
        } => {
            let expires_at_turn = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            for id in ids {
                let Some((owner, outranked)) = add_base_power_setter(
                    ctx.state,
                    &id,
                    BasePowerSetter {
                        value,
                        expires_at_turn,
                        battle_scoped: None,
                    },
                    ctx.db,
                ) else {
                    continue;
                };
                let mut ev = json!({
                    "type": "base-power-set",
                    "playerId": owner.as_str(),
                    "targetInstanceId": id,
                    "basePower": value,
                    "expiresAtTurn": expires_at_turn,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                    "sourceInstanceId": ctx.execution.context.source.instance_id,
                });
                if let Some(ob) = outranked {
                    ev["outrankedBy"] = json!(ob);
                }
                ctx.events.push(ev);
            }
            None
        }
        MechanicEffect::BindBattleTarget {
            player,
            bind,
            effect,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let vals = battle_participant(ctx.state, pid)
                .map(|p| vec![p.instance_id])
                .unwrap_or_default();
            ctx.execution.bindings.insert(bind, vals);
            flatten(*effect, &mut ctx.execution.queue);
            None
        }
        MechanicEffect::SwapBasePower {
            first,
            second,
            scope,
        } => {
            let first_id = ctx
                .execution
                .bindings
                .get(&first)
                .and_then(|v| v.first())
                .cloned()?;
            let second_id = match second {
                None => ctx
                    .execution
                    .bindings
                    .get(&first)
                    .and_then(|v| v.get(1))
                    .cloned(),
                Some(ref s) => ctx.execution.bindings.get(s).and_then(|v| v.first()).cloned(),
            };
            let second_id = second_id?;
            if first_id == second_id {
                return None;
            }
            let (Some(first_base), Some(second_base)) = (
                base_card_power(ctx.state, &first_id, ctx.db),
                base_card_power(ctx.state, &second_id, ctx.db),
            ) else {
                return None;
            };
            let battle_scoped = scope == SwapScope::Battle;
            for (tid, bp) in [(first_id, second_base), (second_id, first_base)] {
                let Some((owner, outranked)) =
                    set_base_card_power(ctx.state, &tid, bp, battle_scoped, ctx.db)
                else {
                    continue;
                };
                let mut ev = json!({
                    "type": "base-power-set",
                    "playerId": owner.as_str(),
                    "targetInstanceId": tid,
                    "basePower": bp,
                    "expiresAtTurn": ctx.state.turn,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                    "sourceInstanceId": ctx.execution.context.source.instance_id,
                });
                if let Some(ob) = outranked {
                    ev["outrankedBy"] = json!(ob);
                }
                ctx.events.push(ev);
            }
            None
        }
        MechanicEffect::DisableBlockers {} => {
            if let Some(ref mut a) = ctx.state.active_attack {
                a.blockers_disabled = Some(true);
            }
            None
        }
        MechanicEffect::SetLeaderBasePower {
            player,
            value,
            expires_after_turns,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let expires_at_turn = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let lid = format!("{}-leader", pid.as_str());
            let outranked = add_base_power_setter(
                ctx.state,
                &lid,
                BasePowerSetter {
                    value,
                    expires_at_turn,
                    battle_scoped: None,
                },
                ctx.db,
            )
            .and_then(|(_, o)| o);
            let mut ev = json!({
                "type": "base-power-set",
                "playerId": pid.as_str(),
                "targetInstanceId": lid,
                "basePower": value,
                "expiresAtTurn": expires_at_turn,
                "sourceCardNumber": ctx.execution.context.source.card_number,
                "sourceInstanceId": ctx.execution.context.source.instance_id,
            });
            if let Some(ob) = outranked {
                ev["outrankedBy"] = json!(ob);
            }
            ctx.events.push(ev);
            None
        }
        MechanicEffect::Restrict {
            binding,
            restriction,
            expires_after_turns,
            hand_trash_cost,
        } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let expires_at_turn = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let src_cn = ctx.execution.context.source.card_number.clone();
            for id in ids {
                if let Some(lpid) = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| id == format!("{}-leader", p.as_str()))
                {
                    let lp = ctx.state.players.get_mut(lpid);
                    let lcn = lp.leader_card_number.clone();
                    match restriction {
                        CardRestrictionKind::CannotAttack => {
                            lp.leader_cannot_attack_until_turn = Some(expires_at_turn);
                            ctx.events.push(json!({
                                "type": "attack-prevented",
                                "playerId": lpid.as_str(),
                                "targetInstanceId": id,
                                "targetCardNumber": lcn,
                                "expiresAtTurn": expires_at_turn,
                                "sourceCardNumber": src_cn,
                            }));
                        }
                        CardRestrictionKind::CannotRefresh => {
                            lp.leader_cannot_refresh_until_turn = Some(expires_at_turn);
                            ctx.events.push(json!({
                                "type": "refresh-prevented",
                                "playerId": lpid.as_str(),
                                "targetInstanceId": id,
                                "targetCardNumber": lcn,
                                "expiresAtTurn": expires_at_turn,
                                "sourceCardNumber": src_cn,
                            }));
                        }
                        _ => panic!("LEADER_RESTRICTION_UNSUPPORTED: {id}"),
                    }
                    continue;
                }
                let owner_id = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| ctx.state.players.get(p).board.iter().any(|c| c.instance_id == id))
                    .unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {id}"));
                let target = ctx
                    .state
                    .players
                    .get_mut(owner_id)
                    .board
                    .iter_mut()
                    .find(|c| c.instance_id == id)
                    .unwrap();
                let tcn = target.card_number.clone();
                match restriction {
                    CardRestrictionKind::CannotAttack => {
                        target.cannot_attack_until_turn = Some(expires_at_turn);
                        target.cannot_attack_source_card_number = Some(src_cn.clone());
                        ctx.events.push(json!({
                            "type": "attack-prevented",
                            "playerId": owner_id.as_str(),
                            "targetInstanceId": id,
                            "targetCardNumber": tcn,
                            "expiresAtTurn": expires_at_turn,
                            "sourceCardNumber": src_cn,
                        }));
                    }
                    CardRestrictionKind::CannotRest => {
                        target.cannot_rest_until_turn = Some(expires_at_turn);
                        target.cannot_rest_source_card_number = Some(src_cn.clone());
                        ctx.events.push(json!({
                            "type": "rest-prevented",
                            "playerId": owner_id.as_str(),
                            "targetInstanceId": id,
                            "targetCardNumber": tcn,
                            "expiresAtTurn": expires_at_turn,
                            "sourceCardNumber": src_cn,
                        }));
                    }
                    CardRestrictionKind::AttackTaxed => {
                        target.attack_tax_until_turn = Some(expires_at_turn);
                        target.attack_tax_hand_cards = Some(hand_trash_cost.unwrap_or(1));
                        target.attack_tax_source_card_number = Some(src_cn.clone());
                        ctx.events.push(json!({
                            "type": "attack-prevented",
                            "playerId": owner_id.as_str(),
                            "targetInstanceId": id,
                            "targetCardNumber": tcn,
                            "expiresAtTurn": expires_at_turn,
                            "sourceCardNumber": src_cn,
                        }));
                    }
                    CardRestrictionKind::CannotBlock => {
                        target.blocker_disabled_until_turn = Some(expires_at_turn);
                    }
                    CardRestrictionKind::BattleKoImmune => {
                        target.battle_ko_immune_until_turn = Some(expires_at_turn);
                    }
                    CardRestrictionKind::KoImmune => {
                        target.ko_immune_to_opponent_effects_until_turn = Some(expires_at_turn);
                    }
                    CardRestrictionKind::EffectKoImmune => {
                        target.ko_immune_to_effects_until_turn = Some(expires_at_turn);
                    }
                    CardRestrictionKind::CannotRefresh => {
                        target.cannot_refresh_until_turn = Some(expires_at_turn);
                        ctx.events.push(json!({
                            "type": "refresh-prevented",
                            "playerId": owner_id.as_str(),
                            "targetInstanceId": id,
                            "targetCardNumber": tcn,
                            "expiresAtTurn": expires_at_turn,
                            "sourceCardNumber": src_cn,
                        }));
                    }
                }
            }
            None
        }
        MechanicEffect::Rest { binding } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let src_cn = ctx.execution.context.source.card_number.clone();
            let src_pid = ctx.execution.context.source_player_id;
            let src_is_char = ctx
                .db
                .get(&src_cn)
                .is_some_and(|d| d.category == crate::static_dsl::CardCategory::Character);
            for id in ids {
                if let Some(don_owner) = active_don_owner(ctx.state, &id) {
                    let p = ctx.state.players.get_mut(don_owner);
                    p.active_don.retain(|d| d != &id);
                    p.rested_don.push(id);
                    continue;
                }
                if let Some(lpid) = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| id == format!("{}-leader", p.as_str()))
                {
                    ctx.state.players.get_mut(lpid).leader_rested = true;
                    continue;
                }
                let mut handled = false;
                for pid in [PlayerId::P1, PlayerId::P2] {
                    let p = ctx.state.players.get_mut(pid);
                    if let Some(bc) = p.board.iter_mut().find(|c| c.instance_id == id) {
                        if bc.cannot_rest_until_turn.is_some_and(|t| t >= ctx.state.turn) {
                            handled = true;
                            break;
                        }
                        bc.rested = true;
                        let cn = bc.card_number.clone();
                        let iid = bc.instance_id.clone();
                        ctx.events.push(json!({
                            "type": "character-rested",
                            "playerId": pid.as_str(),
                            "cardInstanceId": iid,
                            "cardNumber": cn,
                            "sourceCardNumber": src_cn,
                        }));
                        ctx.signals.push(MechanicSignal::CardRested {
                            card: CardInstance {
                                instance_id: iid,
                                card_number: cn,
                                face_up: None,
                            },
                            owner_id: pid,
                            source_player_id: src_pid,
                            source_is_character: src_is_char,
                        });
                        handled = true;
                        break;
                    }
                    if let Some(ref mut st) = p.stage {
                        if st.instance_id == id {
                            st.rested = true;
                            handled = true;
                            break;
                        }
                    }
                }
                if !handled {
                    panic!("MISSING_MECHANIC_CARD: {id}");
                }
            }
            None
        }
        MechanicEffect::GrantAttackActive {
            binding,
            expires_after_turns,
        } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let expires_at_turn = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let src_cn = ctx.execution.context.source.card_number.clone();
            for id in ids {
                if let Some(lpid) = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| id == format!("{}-leader", p.as_str()))
                {
                    let lp = ctx.state.players.get_mut(lpid);
                    lp.leader_attacks_active_until_turn = Some(expires_at_turn);
                    let lcn = lp.leader_card_number.clone();
                    ctx.events.push(json!({
                        "type": "attack-active-granted",
                        "playerId": lpid.as_str(),
                        "targetInstanceId": id,
                        "targetCardNumber": lcn,
                        "expiresAtTurn": expires_at_turn,
                        "sourceCardNumber": src_cn,
                    }));
                    continue;
                }
                let owner_id = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| ctx.state.players.get(p).board.iter().any(|c| c.instance_id == id))
                    .unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {id}"));
                let target = ctx
                    .state
                    .players
                    .get_mut(owner_id)
                    .board
                    .iter_mut()
                    .find(|c| c.instance_id == id)
                    .unwrap();
                target.attacks_active_until_turn = Some(expires_at_turn);
                ctx.events.push(json!({
                    "type": "attack-active-granted",
                    "playerId": owner_id.as_str(),
                    "targetInstanceId": id,
                    "targetCardNumber": target.card_number,
                    "expiresAtTurn": expires_at_turn,
                    "sourceCardNumber": src_cn,
                }));
            }
            None
        }
        MechanicEffect::GrantKeyword {
            binding,
            keyword,
            expires_after_turns,
        } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let expires_at_turn = own_turn_expiry(ctx.state, &ctx.execution, expires_after_turns);
            let src_cn = ctx.execution.context.source.card_number.clone();
            for id in ids {
                if let Some(lpid) = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| id == format!("{}-leader", p.as_str()))
                {
                    let lp = ctx.state.players.get_mut(lpid);
                    match keyword {
                        Keyword::Blocker => lp.leader_blocker_until_turn = Some(expires_at_turn),
                        Keyword::Unblockable => lp.leader_unblockable_until_turn = Some(expires_at_turn),
                        Keyword::DoubleAttack => lp.leader_double_attack_until_turn = Some(expires_at_turn),
                        Keyword::Banish => lp.leader_banish_until_turn = Some(expires_at_turn),
                        _ => {}
                    }
                    let lcn = lp.leader_card_number.clone();
                    ctx.events.push(json!({
                        "type": "keyword-granted",
                        "playerId": lpid.as_str(),
                        "targetInstanceId": id,
                        "targetCardNumber": lcn,
                        "keyword": kw_str(keyword),
                        "expiresAtTurn": expires_at_turn,
                        "sourceCardNumber": src_cn,
                    }));
                    continue;
                }
                for pid in [PlayerId::P1, PlayerId::P2] {
                    if let Some(target) = ctx
                        .state
                        .players
                        .get_mut(pid)
                        .board
                        .iter_mut()
                        .find(|c| c.instance_id == id)
                    {
                        match keyword {
                            Keyword::Unblockable => target.unblockable_until_turn = Some(expires_at_turn),
                            Keyword::Rush => target.rush_until_turn = Some(expires_at_turn),
                            Keyword::DoubleAttack => target.double_attack_until_turn = Some(expires_at_turn),
                            Keyword::RushCharacter => target.rush_character_until_turn = Some(expires_at_turn),
                            Keyword::Banish => target.banish_until_turn = Some(expires_at_turn),
                            Keyword::Blocker => target.blocker_until_turn = Some(expires_at_turn),
                        }
                        ctx.events.push(json!({
                            "type": "keyword-granted",
                            "playerId": pid.as_str(),
                            "targetInstanceId": target.instance_id,
                            "targetCardNumber": target.card_number,
                            "keyword": kw_str(keyword),
                            "expiresAtTurn": expires_at_turn,
                            "sourceCardNumber": src_cn,
                        }));
                        break;
                    }
                }
            }
            None
        }
        MechanicEffect::RedirectAttack { binding } => {
            let target = ctx
                .execution
                .bindings
                .get(&binding)
                .and_then(|v| v.first())
                .cloned()?;
            if let Some(ref mut a) = ctx.state.active_attack {
                if target != a.target_instance_id {
                    let def_pid = a.defender_player_id;
                    retarget_attack(a, target.clone());
                    ctx.events.push(json!({
                        "type": "attack-redirected",
                        "playerId": def_pid.as_str(),
                        "targetInstanceId": target,
                        "sourceCardNumber": ctx.execution.context.source.card_number,
                    }));
                }
            }
            None
        }
        MechanicEffect::GrantAttribute {
            binding,
            attribute,
            expires_after_turns,
        } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let expires_at_turn = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let turn = ctx.state.turn;
            for id in ids {
                for pid in [PlayerId::P1, PlayerId::P2] {
                    if let Some(target) = ctx
                        .state
                        .players
                        .get_mut(pid)
                        .board
                        .iter_mut()
                        .find(|c| c.instance_id == id)
                    {
                        let mut attrs: Vec<String> = target
                            .granted_attributes
                            .as_ref()
                            .filter(|g| g.expires_at_turn >= turn)
                            .map(|g| g.attributes.clone())
                            .unwrap_or_default();
                        if !attrs.contains(&attribute) {
                            attrs.push(attribute.clone());
                        }
                        target.granted_attributes = Some(GrantedAttributes {
                            attributes: attrs,
                            expires_at_turn,
                        });
                        break;
                    }
                }
            }
            None
        }
        MechanicEffect::Negate {
            binding,
            expires_after_turns,
        } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let expires_at_turn = (ctx.state.turn as i64 + expires_after_turns).max(0) as u32;
            let src_cn = ctx.execution.context.source.card_number.clone();
            for id in ids {
                let (owner_id, target_cn) = if let Some(lpid) = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| id == format!("{}-leader", p.as_str()))
                {
                    (lpid, ctx.state.players.get(lpid).leader_card_number.clone())
                } else {
                    let found = [PlayerId::P1, PlayerId::P2].into_iter().find_map(|p| {
                        ctx.state
                            .players
                            .get(p)
                            .board
                            .iter()
                            .find(|c| c.instance_id == id)
                            .map(|c| (p, c.card_number.clone()))
                    });
                    found.unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {id}"))
                };
                negate_effects(ctx.state, &id, expires_at_turn, ctx.db);
                ctx.events.push(json!({
                    "type": "effect-negated",
                    "playerId": owner_id.as_str(),
                    "targetInstanceId": id,
                    "targetCardNumber": target_cn,
                    "expiresAtTurn": expires_at_turn,
                    "sourceCardNumber": src_cn,
                }));
            }
            None
        }
        MechanicEffect::ModifyPower {
            binding,
            amount,
            expires_after_turns,
            per_given_don_of,
            per_cards,
            per_cost_of,
        } => {
            let mult = per_given_don_of
                .as_deref()
                .map_or(1, |b| given_don_of_binding(ctx.state, &ctx.execution, b));
            let steps = per_cards.as_ref().map_or(1, |pc| {
                let len = ctx.execution.bindings.get(&pc.binding).map_or(0, Vec::len) as i64;
                len / pc.each
            });
            let cost_mult = per_cost_of
                .as_deref()
                .map_or(1, |b| printed_cost_of_binding(ctx.state, &ctx.execution, b, ctx.db));
            let amt = amount * mult * steps * cost_mult;
            if amt == 0 {
                return None;
            }
            let expires_at_turn = own_turn_expiry(ctx.state, &ctx.execution, expires_after_turns);
            let src_cn = ctx.execution.context.source.card_number.clone();
            let src_id = ctx.execution.context.source.instance_id.clone();
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            for id in ids {
                let modifier = PowerModifier {
                    amount: amt,
                    expires_at_turn,
                    source_card_number: Some(src_cn.clone()),
                    source_instance_id: Some(src_id.clone()),
                    battle_scoped: None,
                };
                let owner = if let Some(lpid) = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| id == format!("{}-leader", p.as_str()))
                {
                    ctx.state
                        .players
                        .get_mut(lpid)
                        .leader_power_modifiers
                        .push(modifier);
                    lpid
                } else {
                    let owner_id = [PlayerId::P1, PlayerId::P2]
                        .into_iter()
                        .find(|&p| {
                            ctx.state.players.get(p).board.iter().any(|c| c.instance_id == id)
                        })
                        .unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {id}"));
                    ctx.state
                        .players
                        .get_mut(owner_id)
                        .board
                        .iter_mut()
                        .find(|c| c.instance_id == id)
                        .unwrap()
                        .power_modifiers
                        .get_or_insert_with(Vec::new)
                        .push(modifier);
                    owner_id
                };
                ctx.events.push(json!({
                    "type": "power-changed",
                    "playerId": owner.as_str(),
                    "targetInstanceId": id,
                    "amount": amt,
                    "expiresAtTurn": expires_at_turn,
                    "sourceCardNumber": src_cn,
                    "sourceInstanceId": src_id,
                }));
            }
            None
        }
        MechanicEffect::ModifyCost {
            binding,
            amount,
            expires_after_turns,
        } => {
            let expires_at_turn = own_turn_expiry(ctx.state, &ctx.execution, expires_after_turns);
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            for id in ids {
                let owner_id = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| ctx.state.players.get(p).board.iter().any(|c| c.instance_id == id))
                    .unwrap_or_else(|| panic!("MISSING_MECHANIC_CARD: {id}"));
                ctx.state
                    .players
                    .get_mut(owner_id)
                    .board
                    .iter_mut()
                    .find(|c| c.instance_id == id)
                    .unwrap()
                    .cost_modifiers
                    .get_or_insert_with(Vec::new)
                    .push(CostModifier {
                        amount,
                        expires_at_turn,
                    });
            }
            None
        }
        MechanicEffect::Update {
            binding,
            face_up,
            rested,
        } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let src_cn = ctx.execution.context.source.card_number.clone();
            let src_pid = ctx.execution.context.source_player_id;
            let src_is_char = ctx
                .db
                .get(&src_cn)
                .is_some_and(|d| d.category == crate::static_dsl::CardCategory::Character);
            for id in ids {
                if let Some(lpid) = [PlayerId::P1, PlayerId::P2]
                    .into_iter()
                    .find(|&p| id == format!("{}-leader", p.as_str()))
                {
                    if let Some(r) = rested {
                        ctx.state.players.get_mut(lpid).leader_rested = r;
                    }
                    continue;
                }
                let mut found = false;
                for pid in [PlayerId::P1, PlayerId::P2] {
                    if ctx.state.players.get(pid).life.iter().any(|c| c.instance_id == id) {
                        if let Some(fu) = face_up {
                            let evs = flip_life(ctx.state, pid, &id, fu, Some(&src_cn));
                            ctx.events.extend(evs);
                        }
                        found = true;
                        break;
                    }
                    let is_board = ctx.state.players.get(pid).board.iter().any(|c| c.instance_id == id);
                    if is_board {
                        let p = ctx.state.players.get_mut(pid);
                        let bc = p.board.iter_mut().find(|c| c.instance_id == id).unwrap();
                        if let Some(fu) = face_up {
                            bc.face_up = Some(fu);
                        }
                        if let Some(r) = rested {
                            let rests_char = r && !bc.rested;
                            if rests_char && bc.cannot_rest_until_turn.is_some_and(|t| t >= ctx.state.turn) {
                                found = true;
                                break;
                            }
                            bc.rested = r;
                            if rests_char {
                                let cn = bc.card_number.clone();
                                let iid = bc.instance_id.clone();
                                ctx.events.push(json!({
                                    "type": "character-rested",
                                    "playerId": pid.as_str(),
                                    "cardInstanceId": iid,
                                    "cardNumber": cn,
                                    "sourceCardNumber": src_cn,
                                }));
                                ctx.signals.push(MechanicSignal::CardRested {
                                    card: CardInstance {
                                        instance_id: iid,
                                        card_number: cn,
                                        face_up: None,
                                    },
                                    owner_id: pid,
                                    source_player_id: src_pid,
                                    source_is_character: src_is_char,
                                });
                            }
                        }
                        found = true;
                        break;
                    }
                    let is_stage = ctx
                        .state
                        .players
                        .get(pid)
                        .stage
                        .as_ref()
                        .is_some_and(|s| s.instance_id == id);
                    if is_stage {
                        let st = ctx.state.players.get_mut(pid).stage.as_mut().unwrap();
                        if let Some(fu) = face_up {
                            st.face_up = Some(fu);
                        }
                        if let Some(r) = rested {
                            st.rested = r;
                        }
                        found = true;
                        break;
                    }
                }
                if !found {
                    panic!("MISSING_MECHANIC_CARD: {id}");
                }
            }
            None
        }
        _ => unreachable!("non-modifier effect routed to handle_modifiers"),
    }
}
