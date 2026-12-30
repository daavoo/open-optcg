use crate::don::return_don_to_deck;
use crate::life::deal_damage;
use crate::mechanic_choices::{get_mechanic_choice_options, take_forced_choices};
use crate::mechanic_conditions::{
    condition_matches, find_card_zone, find_instance_card_number, resolve_player_or_either,
    select_cards, zone_cards,
};
use crate::mechanic_dsl::{
    CardSelector, CardZone, ChoiceBranch, CountOrAll, MechanicChoiceBranch, MechanicContext,
    MechanicEffect, MechanicPendingChoice, MechanicSignal, MoveDestination, OneOrManyZones,
    PickMode, PlayerId, PlayerRef, PlayerRefOrEither, PlayerRefOrOwner, ZonePosition,
};
use crate::mechanic_exec::helpers::{
    choice_candidates, effect_playable_candidates, flatten, ExecStepContext,
    END_OF_TURN_OWED_BINDING,
};
use crate::model::{CardInstance, EndOfTurnCardAction, EndOfTurnProgram, InstalledReplacement, RememberedTarget};
use crate::recorded_shuffle::shuffle_cards;
use crate::replacement_eligibility::{damage_replacement_option, damage_replacement_protectors};
use crate::rng::{next_int, shuffle};
use serde_json::json;
use std::collections::HashSet;

fn default_sel(player: PlayerRefOrEither, zone: CardZone) -> CardSelector {
    CardSelector {
        player: Some(player),
        zone: Some(OneOrManyZones::One(zone)),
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
    }
}

fn to_player_ref_or_owner(p: PlayerRefOrEither) -> PlayerRefOrOwner {
    match p {
        PlayerRefOrEither::Self_ | PlayerRefOrEither::Either => PlayerRefOrOwner::Self_,
        PlayerRefOrEither::Opponent => PlayerRefOrOwner::Opponent,
    }
}

fn chooser_id_opt(
    context: &MechanicContext,
    chooser: Option<PlayerRefOrEither>,
) -> Option<PlayerId> {
    match chooser {
        None | Some(PlayerRefOrEither::Self_) => None,
        Some(other) => Some(resolve_player_or_either(context, other)),
    }
}

fn record_deck_top_knowledge(state: &mut crate::model::GameState, knower: PlayerId, deck_owner: PlayerId) {
    let Some(top) = state.players.get(deck_owner).deck.first() else {
        return;
    };
    let seen = CardInstance {
        instance_id: top.instance_id.clone(),
        card_number: top.card_number.clone(),
        face_up: None,
    };
    if knower == deck_owner {
        state.players.get_mut(knower).known_own_deck_top = Some(seen);
    } else {
        state.players.get_mut(knower).known_opponent_deck_top = Some(seen);
    }
}

pub fn handle_control(
    effect: MechanicEffect,
    ctx: &mut ExecStepContext<'_>,
) -> Option<MechanicPendingChoice> {
    match effect {
        MechanicEffect::Sequence { effects } => {
            let mut new_q = effects;
            new_q.append(&mut ctx.execution.queue);
            ctx.execution.queue = new_q;
            None
        }
        MechanicEffect::If {
            condition,
            then,
            else_branch,
        } => {
            let matched = condition_matches(
                ctx.state,
                &ctx.execution.context,
                &condition,
                &ctx.execution.bindings,
                ctx.db,
            );
            let branch = if matched { Some(*then) } else { else_branch.map(|b| *b) };
            if let Some(b) = branch {
                flatten(b, &mut ctx.execution.queue);
            }
            None
        }
        MechanicEffect::Optional { effect, chooser } => {
            let chooser_player_id = chooser_id_opt(&ctx.execution.context, chooser);
            let exec = Box::new(ctx.execution.clone());
            Some(MechanicPendingChoice::Optional {
                execution: exec,
                effect,
                chooser_player_id,
            })
        }
        MechanicEffect::Choice { chooser, branches } => {
            let chooser_player_id = chooser_id_opt(&ctx.execution.context, chooser);
            let exec = Box::new(ctx.execution.clone());
            let mapped = branches
                .into_iter()
                .map(|b| MechanicChoiceBranch {
                    id: b.id,
                    label: b.label,
                    effect: b.effect,
                })
                .collect();
            Some(MechanicPendingChoice::Choice {
                execution: exec,
                branches: mapped,
                chooser_player_id,
            })
        }
        MechanicEffect::Select {
            selector,
            bind,
            count,
            effect,
        } => {
            let eligible = select_cards(
                ctx.state,
                &ctx.execution.context,
                &selector,
                &ctx.execution.bindings,
                ctx.db,
            );
            let chosen: Vec<String> = match count {
                CountOrAll::All(_) => eligible.into_iter().map(|c| c.instance_id).collect(),
                CountOrAll::Count(n) => eligible
                    .into_iter()
                    .take(n.max(0) as usize)
                    .map(|c| c.instance_id)
                    .collect(),
            };
            ctx.execution.bindings.insert(bind, chosen);
            flatten(*effect, &mut ctx.execution.queue);
            None
        }
        MechanicEffect::LookAt {
            player,
            count,
            bind,
            zone,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let pile = zone_cards(ctx.state, pid, zone.unwrap_or(CardZone::Deck));
            let looked: Vec<CardInstance> = match count {
                CountOrAll::All(_) => pile,
                CountOrAll::Count(n) => pile.into_iter().take(n.max(0) as usize).collect(),
            };
            ctx.execution
                .bindings
                .insert(bind, looked.iter().map(|c| c.instance_id.clone()).collect());
            for card in looked {
                ctx.events.push(json!({
                    "type": "card-revealed",
                    "playerId": pid.as_str(),
                    "cardNumber": card.card_number,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                    "visibleTo": ctx.execution.context.source_player_id.as_str(),
                }));
            }
            None
        }
        MechanicEffect::DealDamage {
            player,
            skip_replacements,
        } => {
            let target_pid = resolve_player_or_either(&ctx.execution.context, player);
            let protectors: Vec<(String, String)> = if skip_replacements.unwrap_or(false) {
                Vec::new()
            } else {
                damage_replacement_protectors(ctx.state, target_pid, ctx.db)
                    .into_iter()
                    .map(|c| (c.instance_id.clone(), c.card_number.clone()))
                    .collect()
            };
            if !protectors.is_empty() {
                let mut branches = Vec::new();
                for (inst_id, cn) in protectors {
                    let opt = damage_replacement_option(&inst_id);
                    ctx.execution.bindings.insert(opt.clone(), vec![inst_id]);
                    let name = &ctx.db.require(&cn).name;
                    branches.push(ChoiceBranch {
                        id: opt.clone(),
                        label: format!("Trash {name} instead of taking the damage"),
                        effect: Some(MechanicEffect::Move {
                            binding: opt.clone(),
                            to: MoveDestination {
                                player: PlayerRefOrOwner::Owner,
                                zone: CardZone::Trash,
                                position: None,
                            },
                            face_up: None,
                            rested: None,
                            skip_replacements: Some(true),
                            exclude_protectors: None,
                            source_binding: Some(opt),
                        }),
                    });
                }
                branches.push(ChoiceBranch {
                    id: "take-damage".to_string(),
                    label: "Take the damage".to_string(),
                    effect: Some(MechanicEffect::DealDamage {
                        player,
                        skip_replacements: Some(true),
                    }),
                });
                let chooser = if target_pid == ctx.execution.context.source_player_id {
                    PlayerRefOrEither::Self_
                } else {
                    PlayerRefOrEither::Opponent
                };
                ctx.execution.queue.insert(
                    0,
                    MechanicEffect::Choice {
                        chooser: Some(chooser),
                        branches,
                    },
                );
                return None;
            }
            ctx.events.extend(deal_damage(ctx.state, target_pid, false));
            if let Some(ref trig) = ctx.state.pending_trigger {
                ctx.signals.push(MechanicSignal::CardMoved {
                    card: trig.card.clone(),
                    card_snapshot: None,
                    owner_id: target_pid,
                    from: CardZone::Life,
                    to: CardZone::Hand,
                    source_card_number: None,
                    source_player_id: None,
                    by_leader_attack: false,
                    ko: false,
                });
            }
            None
        }
        MechanicEffect::Choose {
            selector,
            bind,
            min,
            max,
            chooser,
            max_total_cost,
            max_total_power,
            distinct_names,
            exhaustive,
            already,
            effect,
        } => {
            let selected_raw = select_cards(
                ctx.state,
                &ctx.execution.context,
                &selector,
                &ctx.execution.bindings,
                ctx.db,
            );
            let playable = effect_playable_candidates(ctx.state, selected_raw, &effect, &bind, ctx.db);
            let eligible = choice_candidates(ctx.state, already, Some(&effect), playable, ctx.db);
            if (eligible.len() as i64) < min {
                return None;
            }
            let src_player = ctx.state.players.get(ctx.execution.context.source_player_id);
            let blocked_play = min == 0
                && matches!(*effect, MechanicEffect::Play { .. })
                && src_player
                    .cannot_play_characters_until_turn
                    .is_some_and(|t| t >= ctx.state.turn)
                && eligible.iter().all(|c| {
                    let def = ctx.db.require(&c.card_number);
                    def.category != crate::static_dsl::CardCategory::Stage
                        && def.cost.unwrap_or(0)
                            >= src_player.cannot_play_characters_min_cost.unwrap_or(0)
                });
            if eligible.is_empty() || blocked_play {
                ctx.execution.bindings.insert(bind, Vec::new());
                flatten(*effect, &mut ctx.execution.queue);
                return None;
            }
            let chooser_player_id = chooser_id_opt(&ctx.execution.context, chooser);
            let mut pending = MechanicPendingChoice::Cards {
                execution: Box::new(ctx.execution.clone()),
                selector: Box::new(selector),
                bind: bind.clone(),
                min,
                max,
                selected: Vec::new(),
                chooser_player_id,
                max_total_cost,
                max_total_power,
                distinct_names,
                exhaustive,
                already: already.map(|_| "negated".to_string()),
                effect: effect.clone(),
            };
            take_forced_choices(ctx.state, &mut pending, ctx.db);
            let opts = get_mechanic_choice_options(ctx.state, &pending, ctx.db);
            if !opts.iter().any(|o| o != "done") {
                if let MechanicPendingChoice::Cards { selected, .. } = pending {
                    ctx.execution.bindings.insert(bind, selected);
                }
                flatten(*effect, &mut ctx.execution.queue);
                return None;
            }
            Some(pending)
        }
        MechanicEffect::Draw {
            player,
            count,
            per_cards,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            if pid == ctx.execution.context.source_player_id
                && ctx
                    .state
                    .players
                    .get(pid)
                    .cannot_draw_by_effect_until_turn
                    .is_some_and(|t| t >= ctx.state.turn)
            {
                return None;
            }
            let extra = per_cards
                .as_ref()
                .map_or(0, |pc| {
                    ctx.execution
                        .bindings
                        .get(&pc.binding)
                        .map_or(0, Vec::len) as i64
                        * pc.each
                });
            let total = (count + extra).max(0) as usize;
            let p = ctx.state.players.get_mut(pid);
            let take = total.min(p.deck.len());
            let drawn: Vec<CardInstance> = p.deck.drain(0..take).collect();
            let n = drawn.len();
            p.hand.extend(drawn);
            if n > 0 {
                ctx.events.push(json!({
                    "type": "cards-drawn",
                    "playerId": pid.as_str(),
                    "count": n,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                }));
                ctx.signals.push(MechanicSignal::CardDrawn {
                    player_id: pid,
                    count: n as i64,
                });
            }
            None
        }
        MechanicEffect::InstallReplacement {
            player,
            card_number,
            expires_after_turns,
        } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let turn = ctx.state.turn;
            let expires_at_turn = (turn as i64 + expires_after_turns).max(0) as u32;
            let p = ctx.state.players.get_mut(pid);
            let mut protects: Vec<String> = Vec::new();
            let mut seen = HashSet::new();
            if let Some(ref existing) = p.installed_replacements {
                if let Some(earlier) = existing
                    .iter()
                    .find(|e| e.card_number == card_number && e.expires_at_turn >= turn)
                {
                    if let Some(ref ep) = earlier.protects {
                        for id in ep {
                            if seen.insert(id.clone()) {
                                protects.push(id.clone());
                            }
                        }
                    }
                }
            }
            for card in &p.board {
                if seen.insert(card.instance_id.clone()) {
                    protects.push(card.instance_id.clone());
                }
            }
            let mut next: Vec<InstalledReplacement> = p
                .installed_replacements
                .take()
                .unwrap_or_default()
                .into_iter()
                .filter(|e| e.card_number != card_number)
                .collect();
            next.push(InstalledReplacement {
                card_number,
                expires_at_turn,
                protects: Some(protects),
            });
            p.installed_replacements = Some(next);
            None
        }
        MechanicEffect::ExtraTurn { player } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let p = ctx.state.players.get_mut(pid);
            p.extra_turns = Some(p.extra_turns.unwrap_or(0) + 1);
            ctx.events.push(json!({
                "type": "extra-turn-granted",
                "playerId": pid.as_str(),
                "sourceCardNumber": ctx.execution.context.source.card_number,
            }));
            None
        }
        MechanicEffect::TrashTop { player, count } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let p = ctx.state.players.get_mut(pid);
            let take = (count.max(0) as usize).min(p.deck.len());
            let trashed: Vec<CardInstance> = p.deck.drain(0..take).collect();
            for card in trashed {
                let c = CardInstance {
                    instance_id: card.instance_id.clone(),
                    card_number: card.card_number.clone(),
                    face_up: None,
                };
                p.trash.push(card);
                ctx.events.push(json!({
                    "type": "card-moved",
                    "playerId": pid.as_str(),
                    "cardInstanceId": c.instance_id,
                    "cardNumber": c.card_number,
                    "from": "deck",
                    "to": "trash",
                    "position": "top",
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                }));
                ctx.signals.push(MechanicSignal::CardMoved {
                    card: c,
                    card_snapshot: None,
                    owner_id: pid,
                    from: CardZone::Deck,
                    to: CardZone::Trash,
                    source_card_number: None,
                    source_player_id: None,
                    by_leader_attack: false,
                    ko: false,
                });
            }
            None
        }
        MechanicEffect::SpendOncePerTurn { key } => {
            if ctx.state.once_per_turn.iter().any(|k| k == &key) {
                ctx.execution.queue.clear();
                return None;
            }
            ctx.state.once_per_turn.push(key);
            ctx.events.push(json!({
                "type": "ability-triggered",
                "playerId": ctx.execution.context.source_player_id.as_str(),
                "sourceCardNumber": ctx.execution.context.source.card_number,
                "sourceInstanceId": ctx.execution.context.source.instance_id,
            }));
            None
        }
        MechanicEffect::AtEndOfTurnEffect { effect } => {
            let pid = ctx.execution.context.source_player_id;
            let turn = ctx.state.turn;
            let source = CardInstance {
                instance_id: ctx.execution.context.source.instance_id.clone(),
                card_number: ctx.execution.context.source.card_number.clone(),
                face_up: None,
            };
            ctx.state
                .players
                .get_mut(pid)
                .end_of_turn_programs
                .get_or_insert_with(Vec::new)
                .push(EndOfTurnProgram {
                    turn,
                    source,
                    effect: *effect,
                    bindings: None,
                });
            None
        }
        MechanicEffect::OrderToBottom {
            binding,
            to,
            alternate,
            by_owner,
            also,
        } => {
            if let Some(also_binds) = also {
                let mut combined = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
                for ab in also_binds {
                    if let Some(vals) = ctx.execution.bindings.get(&ab) {
                        combined.extend(vals.iter().cloned());
                    }
                }
                ctx.execution.bindings.insert(binding.clone(), combined);
                ctx.execution.queue.insert(
                    0,
                    MechanicEffect::OrderToBottom {
                        binding,
                        to,
                        alternate,
                        by_owner,
                        also: None,
                    },
                );
                return None;
            }
            let instance_ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let owner_of = |id: &str| -> PlayerId {
                if by_owner.unwrap_or(false) {
                    find_card_zone(ctx.state, id)
                        .map_or(ctx.execution.context.source_player_id, |(p, _)| p)
                } else {
                    ctx.execution.context.source_player_id
                }
            };
            let mut owners: Vec<PlayerId> = Vec::new();
            for id in &instance_ids {
                let o = owner_of(id);
                if !owners.contains(&o) {
                    owners.push(o);
                }
            }
            if owners.len() > 1 {
                let first = ctx.state.turn_player_id;
                for owner in [first.opponent(), first] {
                    let sub_bind = format!("{binding}-{}", owner.as_str());
                    let sub_ids: Vec<String> = instance_ids
                        .iter()
                        .filter(|id| owner_of(id) == owner)
                        .cloned()
                        .collect();
                    ctx.execution.bindings.insert(sub_bind.clone(), sub_ids);
                    ctx.execution.queue.insert(
                        0,
                        MechanicEffect::OrderToBottom {
                            binding: sub_bind,
                            to: to.clone(),
                            alternate: alternate.clone(),
                            by_owner,
                            also: None,
                        },
                    );
                }
                return None;
            }
            let owner = owners
                .first()
                .copied()
                .unwrap_or(ctx.execution.context.source_player_id);
            let place_all = |q: &mut Vec<MechanicEffect>| {
                q.insert(
                    0,
                    MechanicEffect::Move {
                        binding: binding.clone(),
                        to: to.clone(),
                        face_up: None,
                        rested: None,
                        skip_replacements: None,
                        exclude_protectors: None,
                        source_binding: None,
                    },
                );
            };
            if instance_ids.is_empty() || (instance_ids.len() <= 1 && alternate.is_none()) {
                place_all(&mut ctx.execution.queue);
                return None;
            }
            let identities: HashSet<String> = instance_ids
                .iter()
                .map(|id| find_instance_card_number(ctx.state, id).unwrap_or_default())
                .collect();
            if identities.len() <= 1 && alternate.is_none() {
                place_all(&mut ctx.execution.queue);
                return None;
            }
            let chooser_player_id = if owner != ctx.execution.context.source_player_id {
                Some(owner)
            } else {
                None
            };
            Some(MechanicPendingChoice::OrderToBottom {
                execution: Box::new(ctx.execution.clone()),
                binding,
                to,
                alternate,
                instance_ids,
                chooser_player_id,
            })
        }
        MechanicEffect::ShuffleDeck { player } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let deck = ctx.state.players.get(pid).deck.clone();
            let shuffled = shuffle_cards(ctx.state, pid, &deck);
            ctx.state.players.get_mut(pid).deck = shuffled;
            ctx.state.players.get_mut(pid).known_own_deck_top = None;
            ctx.state.players.get_mut(pid.opponent()).known_opponent_deck_top = None;
            None
        }
        MechanicEffect::PickFromHand {
            player,
            pick,
            bind,
            effect,
        } => {
            let target_pid = resolve_player_or_either(&ctx.execution.context, player);
            let hand_ids: Vec<String> = ctx
                .state
                .players
                .get(target_pid)
                .hand
                .iter()
                .map(|c| c.instance_id.clone())
                .collect();
            if hand_ids.len() <= 1 || pick == PickMode::Random {
                let picked = if hand_ids.len() > 1 {
                    let (next_rng, idx) = next_int(ctx.state.rng_state, hand_ids.len() as u32);
                    ctx.state.rng_state = next_rng;
                    vec![hand_ids[idx as usize].clone()]
                } else {
                    hand_ids
                };
                ctx.execution.bindings.insert(bind, picked);
                flatten(*effect, &mut ctx.execution.queue);
                return None;
            }
            let (shuffled, next_rng) = shuffle(&hand_ids, ctx.state.rng_state);
            ctx.state.rng_state = next_rng;
            Some(MechanicPendingChoice::BlindHandPick {
                execution: Box::new(ctx.execution.clone()),
                target_player_id: target_pid,
                bind,
                instance_ids: shuffled,
                effect,
            })
        }
        MechanicEffect::TrashLifeDownTo { player, size } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let excess = ctx.state.players.get(pid).life.len() as i64 - size;
            if excess <= 0 {
                return None;
            }
            let mut sel = default_sel(player, CardZone::Life);
            sel.position = Some(ZonePosition::Top);
            sel.position_count = Some(excess);
            flatten(
                MechanicEffect::Select {
                    selector: sel,
                    bind: "trash-life-down-to".to_string(),
                    count: CountOrAll::All(crate::mechanic_dsl::AllLiteral::All),
                    effect: Box::new(MechanicEffect::Move {
                        binding: "trash-life-down-to".to_string(),
                        to: MoveDestination {
                            player: to_player_ref_or_owner(player),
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
                &mut ctx.execution.queue,
            );
            None
        }
        MechanicEffect::TrashHandDownTo { player, size } => {
            let pid = resolve_player_or_either(&ctx.execution.context, player);
            let excess = ctx.state.players.get(pid).hand.len() as i64 - size;
            if excess <= 0 {
                return None;
            }
            let chooser = if player == PlayerRefOrEither::Opponent {
                Some(PlayerRefOrEither::Opponent)
            } else {
                None
            };
            flatten(
                MechanicEffect::Choose {
                    selector: default_sel(player, CardZone::Hand),
                    bind: "trash-hand-down-to".to_string(),
                    min: excess,
                    max: excess,
                    chooser,
                    max_total_cost: None,
                    max_total_power: None,
                    distinct_names: None,
                    exhaustive: None,
                    already: None,
                    effect: Box::new(MechanicEffect::Move {
                        binding: "trash-hand-down-to".to_string(),
                        to: MoveDestination {
                            player: to_player_ref_or_owner(player),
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
                &mut ctx.execution.queue,
            );
            None
        }
        MechanicEffect::RevealDeckTop { player } => {
            let owner_id = resolve_player_or_either(&ctx.execution.context, player);
            if let Some(top) = ctx.state.players.get(owner_id).deck.first().cloned() {
                let src_pid = ctx.execution.context.source_player_id;
                record_deck_top_knowledge(ctx.state, src_pid, owner_id);
                record_deck_top_knowledge(ctx.state, owner_id, owner_id);
                ctx.events.push(json!({
                    "type": "card-revealed",
                    "playerId": owner_id.as_str(),
                    "cardNumber": top.card_number,
                    "sourceCardNumber": ctx.execution.context.source.card_number,
                }));
            }
            None
        }
        MechanicEffect::Reveal { binding } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            for id in ids {
                let Some((owner, zone)) = find_card_zone(ctx.state, &id) else {
                    continue;
                };
                if let Some(card) = zone_cards(ctx.state, owner, zone)
                    .into_iter()
                    .find(|c| c.instance_id == id)
                {
                    ctx.events.push(json!({
                        "type": "card-revealed",
                        "playerId": owner.as_str(),
                        "cardNumber": card.card_number,
                        "sourceCardNumber": ctx.execution.context.source.card_number,
                    }));
                }
            }
            None
        }
        MechanicEffect::ActivateEvent { binding, main_only } => {
            let event_id = ctx
                .execution
                .bindings
                .get(&binding)
                .and_then(|v| v.first())
                .cloned()?;
            let pid = ctx.execution.context.source_player_id;
            let removed = {
                let p = ctx.state.players.get_mut(pid);
                if let Some(idx) = p.hand.iter().position(|c| c.instance_id == event_id) {
                    Some(p.hand.remove(idx))
                } else {
                    p.trash
                        .iter()
                        .position(|c| c.instance_id == event_id)
                        .map(|idx| p.trash.remove(idx))
                }
            };
            let event_card = removed?;
            let entry = ctx.db.event_main.get(&event_card.card_number).cloned();
            let ev_cn = event_card.card_number.clone();
            let ev_id = event_card.instance_id.clone();
            ctx.state.players.get_mut(pid).trash.push(event_card.clone());
            let mut ev = json!({
                "type": "event-activated",
                "playerId": pid.as_str(),
                "cardNumber": ev_cn,
            });
            if main_only == Some(true) {
                ev["mainOnly"] = json!(true);
            }
            ctx.events.push(ev);
            let entry = entry?;
            if let Some(dm) = entry.don_minus {
                if dm > 0 {
                    return_don_to_deck(
                        ctx.state,
                        pid,
                        dm as usize,
                        &ev_cn,
                        &ev_id,
                        &mut ctx.events,
                        false,
                        ctx.db,
                    );
                }
            }
            if let Some(rd) = entry.rest_don {
                if rd > 0 {
                    let p = ctx.state.players.get_mut(pid);
                    let take = (rd as usize).min(p.active_don.len());
                    let moved: Vec<String> = p.active_don.drain(0..take).collect();
                    p.rested_don.extend(moved);
                }
            }
            let nested = ctx.execute_nested(
                MechanicContext {
                    source_player_id: pid,
                    source: event_card,
                    via_trigger: None,
            source_snapshot: None,
                },
                &entry.program,
            );
            ctx.events.extend(nested.events);
            ctx.signals.extend(nested.signals);
            nested.pending
        }
        MechanicEffect::ActivateTrigger { binding } => {
            let inst_id = ctx
                .execution
                .bindings
                .get(&binding)
                .and_then(|v| v.first())
                .cloned()?;
            let pid = ctx.execution.context.source_player_id;
            let card = ctx
                .state
                .players
                .get(pid)
                .hand
                .iter()
                .find(|c| c.instance_id == inst_id)
                .cloned()?;
            let prog = crate::card_mechanics::get_trigger_mechanic_program(&card.card_number, ctx.db)?;
            ctx.signals.push(MechanicSignal::TriggerActivated { player_id: pid });
            let nested = ctx.execute_nested(
                MechanicContext {
                    source_player_id: pid,
                    source: card,
                    via_trigger: Some(true),
            source_snapshot: None,
                },
                &prog,
            );
            ctx.events.extend(nested.events);
            ctx.signals.extend(nested.signals);
            nested.pending
        }
        MechanicEffect::RememberTarget { binding } => {
            let remembered = ctx
                .execution
                .bindings
                .get(&binding)
                .and_then(|v| v.first())
                .cloned()?;
            let pid = ctx.execution.context.source_player_id;
            let src_id = ctx.execution.context.source.instance_id.clone();
            let turn = ctx.state.turn;
            if let Some(owner) = ctx
                .state
                .players
                .get_mut(pid)
                .board
                .iter_mut()
                .find(|c| c.instance_id == src_id)
            {
                owner.remembered_target = Some(RememberedTarget {
                    instance_id: remembered,
                    turn,
                });
            }
            None
        }
        MechanicEffect::AtEndOfTurn { binding, action } => {
            let ids = ctx.execution.bindings.get(&binding).cloned().unwrap_or_default();
            let pid = ctx.execution.context.source_player_id;
            let turn = ctx.state.turn;
            let source = CardInstance {
                instance_id: ctx.execution.context.source.instance_id.clone(),
                card_number: ctx.execution.context.source.card_number.clone(),
                face_up: None,
            };
            if action == crate::mechanic_dsl::EndOfTurnAction::Bury {
                let mut bindings = std::collections::BTreeMap::new();
                bindings.insert(END_OF_TURN_OWED_BINDING.to_string(), ids);
                ctx.state
                    .players
                    .get_mut(pid)
                    .end_of_turn_programs
                    .get_or_insert_with(Vec::new)
                    .push(EndOfTurnProgram {
                        turn,
                        source,
                        effect: MechanicEffect::Move {
                            binding: END_OF_TURN_OWED_BINDING.to_string(),
                            to: MoveDestination {
                                player: PlayerRefOrOwner::Owner,
                                zone: CardZone::Deck,
                                position: Some(ZonePosition::Bottom),
                            },
                            face_up: None,
                            rested: None,
                            skip_replacements: None,
                            exclude_protectors: None,
                            source_binding: None,
                        },
                        bindings: Some(bindings),
                    });
            } else {
                let actions = ctx
                    .state
                    .players
                    .get_mut(pid)
                    .end_of_turn_card_actions
                    .get_or_insert_with(Vec::new);
                for id in ids {
                    actions.push(EndOfTurnCardAction {
                        kind: "set-active".to_string(),
                        instance_id: id,
                        turn,
                    });
                }
            }
            None
        }
        _ => unreachable!("non-control effect routed to handle_control"),
    }
}

#[allow(dead_code)]
fn _ref_check(_: PlayerRef) {}
