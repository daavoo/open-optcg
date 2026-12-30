use crate::bundle::{ReplacementCost, ReplacementProgram, ReplacementRedirect, ReplacementRemoval};
use crate::card_db::CardDb;
use crate::don::field_don_count;
use crate::mechanic_conditions::{condition_matches, select_cards};
use crate::mechanic_dsl::{
    CardSelector, CardZone, MechanicEffect, MoveDestination, OneOrManyZones, PlayerId,
    PlayerRefOrEither, PlayerRefOrOwner, ZonePosition,
};
use crate::model::{BoardCard, CardInstance, GameState};
use crate::static_eval::{effects_negated, is_removal_immune};
use std::collections::BTreeMap;

pub const DAMAGE_REPLACEMENT_PREFIX: &str = "replace:";

pub fn damage_replacement_option(instance_id: &str) -> String {
    format!("{DAMAGE_REPLACEMENT_PREFIX}{instance_id}")
}

pub fn damage_replacement_protectors<'a>(
    state: &'a GameState,
    player_id: PlayerId,
    db: &CardDb,
) -> Vec<&'a BoardCard> {
    state
        .players
        .get(player_id)
        .board
        .iter()
        .filter(|c| db.damage_replacement.contains_key(&c.card_number) && !effects_negated(state, &c.instance_id, db))
        .collect()
}

pub fn own_cards_zones() -> Vec<CardZone> {
    vec![CardZone::Board, CardZone::Stage]
}

#[derive(Debug, Clone)]
pub struct EligibleReplacement {
    pub protector: BoardCard,
    pub entry: ReplacementProgram,
}

fn synthetic_board_card(instance_id: String, card_number: String) -> BoardCard {
    BoardCard {
        instance_id,
        card_number,
        face_up: None,
        rested: false,
        played_turn: None,
        attached_don: None,
        power_modifiers: None,
        cost_modifiers: None,
        cannot_rest_until_turn: None,
        cannot_rest_source_card_number: None,
        cannot_refresh_until_turn: None,
        cannot_attack_until_turn: None,
        attack_tax_until_turn: None,
        attack_tax_hand_cards: None,
        attack_tax_source_card_number: None,
        cannot_attack_source_card_number: None,
        blocker_until_turn: None,
        unblockable_until_turn: None,
        rush_until_turn: None,
        banish_until_turn: None,
        attacks_active_until_turn: None,
        ko_immune_to_opponent_effects_until_turn: None,
        ko_immune_to_effects_until_turn: None,
        base_power_overrides: None,
        battle_ko_immune_until_turn: None,
        blocker_disabled_until_turn: None,
        double_attack_until_turn: None,
        rush_character_until_turn: None,
        granted_attributes: None,
        remembered_target: None,
    }
}

pub fn replacement_protector(
    state: &GameState,
    player_id: PlayerId,
    protector_id: &str,
) -> Option<BoardCard> {
    let player = state.players.get(player_id);
    if protector_id == format!("{}-leader", player_id.as_str()) {
        return Some(synthetic_board_card(
            protector_id.to_string(),
            player.leader_card_number.clone(),
        ));
    }
    let installed_prefix = format!("{}-installed-", player_id.as_str());
    if let Some(card_number) = protector_id.strip_prefix(&installed_prefix) {
        if player
            .installed_replacements
            .as_ref()
            .is_some_and(|list| list.iter().any(|e| e.card_number == card_number))
        {
            return Some(synthetic_board_card(
                protector_id.to_string(),
                card_number.to_string(),
            ));
        }
        return None;
    }
    player.board.iter().find(|c| c.instance_id == protector_id).cloned()
}

fn default_selector(player: PlayerRefOrEither, zone: OneOrManyZones) -> CardSelector {
    CardSelector {
        player: Some(player),
        zone: Some(zone),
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

fn rest_own_cards_selector(
    card_match: Option<&CardSelector>,
    zones: Option<&[CardZone]>,
    include_leader: Option<bool>,
    player: PlayerRefOrEither,
) -> CardSelector {
    let any_card = card_match.is_none() && zones.is_none() && include_leader.is_none();
    let mut sel = card_match
        .cloned()
        .unwrap_or_else(|| default_selector(player, OneOrManyZones::One(CardZone::Board)));
    sel.player = Some(player);
    sel.zone = Some(match zones {
        Some(zs) => OneOrManyZones::Many(zs.to_vec()),
        None => {
            if card_match.is_none() {
                OneOrManyZones::Many(own_cards_zones())
            } else {
                OneOrManyZones::One(CardZone::Board)
            }
        }
    });
    sel.include_leader = Some(include_leader.unwrap_or(card_match.is_none()));
    sel.rested = Some(false);
    if any_card {
        sel.include_active_don = Some(true);
    }
    sel
}

pub fn eligible_replacements(
    state: &GameState,
    source_player_id: PlayerId,
    target_player_id: PlayerId,
    target: &BoardCard,
    db: &CardDb,
    cause: &str,
    removal_kind: &str,
) -> Vec<EligibleReplacement> {
    let by_opponent = source_player_id != target_player_id;
    let target_player = state.players.get(target_player_id);
    let mut protectors: Vec<BoardCard> = Vec::new();
    protectors.push(synthetic_board_card(
        format!("{}-leader", target_player_id.as_str()),
        target_player.leader_card_number.clone(),
    ));
    protectors.extend(target_player.board.iter().cloned());
    if let Some(ref installed) = target_player.installed_replacements {
        for entry in installed {
            if entry.expires_at_turn >= state.turn
                && entry
                    .protects
                    .as_ref()
                    .is_none_or(|p| p.iter().any(|id| id == &target.instance_id))
            {
                protectors.push(synthetic_board_card(
                    format!("{}-installed-{}", target_player_id.as_str(), entry.card_number),
                    entry.card_number.clone(),
                ));
            }
        }
    }

    let empty_bindings = BTreeMap::new();
    let target_inst = CardInstance {
        instance_id: target.instance_id.clone(),
        card_number: target.card_number.clone(),
        face_up: target.face_up,
    };
    let mut eligible = Vec::new();
    for protector in protectors {
        let Some(entry) = db.replacement.get(&protector.card_number) else {
            continue;
        };
        if effects_negated(state, &protector.instance_id, db) {
            continue;
        }
        let any_ko = entry.also_any_ko.unwrap_or(false) && removal_kind == "ko";
        if !any_ko && entry.opponent_effect_only && (!by_opponent || cause == "battle") {
            continue;
        }
        if entry.opponent_only.unwrap_or(false) && !by_opponent {
            continue;
        }
        if removal_kind == "off-field" && entry.removal != Some(ReplacementRemoval::OffField) {
            continue;
        }
        if entry.battle_only.unwrap_or(false) && cause != "battle" {
            continue;
        }
        if entry.effect_only.unwrap_or(false) && cause == "battle" {
            continue;
        }
        if entry.once_per_turn {
            let key = format!(
                "{}:{}:{}:replacement",
                state.turn,
                target_player_id.as_str(),
                protector.instance_id
            );
            if state.once_per_turn.iter().any(|k| k == &key) {
                continue;
            }
        }
        let target_ctx = crate::mechanic_dsl::MechanicContext {
            source_player_id: target_player_id,
            source: target_inst.clone(),
            via_trigger: None,
            source_snapshot: None,
        };
        if let Some(ref protects) = entry.protects {
            let mut sel = protects.clone();
            sel.player = Some(PlayerRefOrEither::Self_);
            sel.zone = Some(OneOrManyZones::One(CardZone::Board));
            if !select_cards(state, &target_ctx, &sel, &empty_bindings, db)
                .iter()
                .any(|c| c.instance_id == target.instance_id)
            {
                continue;
            }
            if entry.excludes_self.unwrap_or(false) && protector.instance_id == target.instance_id {
                continue;
            }
        } else if protector.instance_id != target.instance_id {
            continue;
        }
        if entry.opponent_turn_only.unwrap_or(false) && state.turn_player_id == target_player_id {
            continue;
        }
        if let Some(ref req) = entry.requires {
            if !condition_matches(state, &target_ctx, req, &empty_bindings, db) {
                continue;
            }
        }
        let prot_inst = CardInstance {
            instance_id: protector.instance_id.clone(),
            card_number: protector.card_number.clone(),
            face_up: protector.face_up,
        };
        let prot_ctx = crate::mechanic_dsl::MechanicContext {
            source_player_id: target_player_id,
            source: prot_inst,
            via_trigger: None,
            source_snapshot: None,
        };
        let cannot_rest = protector.rested
            || protector
                .cannot_rest_until_turn
                .is_some_and(|t| t >= state.turn);
        match &entry.cost {
            ReplacementCost::TrashFromHand { count, card_match, rests_self } => {
                let mut sel = card_match
                    .clone()
                    .unwrap_or_else(|| default_selector(PlayerRefOrEither::Self_, OneOrManyZones::One(CardZone::Hand)));
                sel.player = Some(PlayerRefOrEither::Self_);
                sel.zone = Some(OneOrManyZones::One(CardZone::Hand));
                if (select_cards(state, &prot_ctx, &sel, &empty_bindings, db).len() as i64) < *count {
                    continue;
                }
                if rests_self.unwrap_or(false) && cannot_rest {
                    continue;
                }
            }
            ReplacementCost::RestOwnCards {
                count,
                card_match,
                zones,
                include_leader,
            } => {
                let sel = rest_own_cards_selector(
                    card_match.as_ref(),
                    zones.as_deref(),
                    *include_leader,
                    PlayerRefOrEither::Self_,
                );
                if (select_cards(state, &prot_ctx, &sel, &empty_bindings, db).len() as i64) < *count {
                    continue;
                }
            }
            ReplacementCost::BuryFromTrash { count } => {
                if (target_player.trash.len() as i64) < *count {
                    continue;
                }
            }
            ReplacementCost::RestOpponentCharacters { count } => {
                let mut sel = default_selector(
                    PlayerRefOrEither::Opponent,
                    OneOrManyZones::One(CardZone::Board),
                );
                sel.category = Some("character".to_string());
                sel.rested = Some(false);
                sel.can_rest = Some(true);
                if (select_cards(state, &prot_ctx, &sel, &empty_bindings, db).len() as i64) < *count {
                    continue;
                }
            }
            ReplacementCost::BottomDeckOwnCharacter { count, card_match } => {
                let mut sel = card_match
                    .clone()
                    .unwrap_or_else(|| default_selector(PlayerRefOrEither::Self_, OneOrManyZones::One(CardZone::Board)));
                sel.player = Some(PlayerRefOrEither::Self_);
                sel.zone = Some(OneOrManyZones::One(CardZone::Board));
                sel.category = Some("character".to_string());
                if (select_cards(state, &prot_ctx, &sel, &empty_bindings, db).len() as i64) < *count {
                    continue;
                }
            }
            ReplacementCost::LifeToHand { count } | ReplacementCost::TrashLife { count } => {
                if (target_player.life.len() as i64) < *count {
                    continue;
                }
            }
            ReplacementCost::TurnLifeFaceUp {} => {
                match target_player.life.first() {
                    Some(top) if top.face_up != Some(true) => {}
                    _ => continue,
                }
            }
            ReplacementCost::RestSelf {} => {
                if cannot_rest {
                    continue;
                }
            }
            ReplacementCost::RestDon { count } => {
                if (target_player.active_don.len() as i64) < *count {
                    continue;
                }
            }
            ReplacementCost::ReturnDon { count, rests_self } => {
                if (field_don_count(state, target_player_id) as i64) < *count {
                    continue;
                }
                if rests_self.unwrap_or(false) && cannot_rest {
                    continue;
                }
            }
            _ => {}
        }
        if let Some(lad) = entry.leader_attached_don {
            if (target_player.leader_attached_don.len() as i64) < lad {
                continue;
            }
        }
        eligible.push(EligibleReplacement {
            protector,
            entry: entry.clone(),
        });
    }
    eligible
}

pub fn replacement_covered_targets(
    state: &GameState,
    source_player_id: PlayerId,
    protected_player_id: PlayerId,
    eligible: &EligibleReplacement,
    candidates: &[String],
    db: &CardDb,
    removal_kind: &str,
) -> Vec<String> {
    if eligible.entry.redirect.is_some() {
        return Vec::new();
    }
    candidates
        .iter()
        .filter(|id| {
            state
                .players
                .get(protected_player_id)
                .board
                .iter()
                .find(|c| c.instance_id == **id)
                .is_some_and(|card| {
                    eligible_replacements(
                        state,
                        source_player_id,
                        protected_player_id,
                        card,
                        db,
                        "effect",
                        removal_kind,
                    )
                    .iter()
                    .any(|other| other.protector.instance_id == eligible.protector.instance_id)
                })
        })
        .cloned()
        .collect()
}

pub fn board_card_names(
    state: &GameState,
    player_id: PlayerId,
    instance_ids: &[String],
    db: &CardDb,
) -> String {
    instance_ids
        .iter()
        .filter_map(|id| {
            state
                .players
                .get(player_id)
                .board
                .iter()
                .find(|c| c.instance_id == *id)
                .map(|c| db.require(&c.card_number).name.as_str())
        })
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn registered_replacement_options(
    state: &GameState,
    source_player_id: PlayerId,
    target_player_id: PlayerId,
    target: &BoardCard,
    option_prefix: &str,
    db: &CardDb,
    cause: &str,
) -> Vec<crate::model::ReplacementOption> {
    if is_removal_immune(state, target_player_id, target, source_player_id, None, db, "ko", None) {
        return Vec::new();
    }
    let target_name = &db.require(&target.card_number).name;
    eligible_replacements(state, source_player_id, target_player_id, target, db, cause, "ko")
        .into_iter()
        .map(|el| crate::model::ReplacementOption {
            option_id: format!("mechanic:{option_prefix}:{}", el.protector.instance_id),
            summary: format!("{} to save {target_name}", el.entry.label),
            mandatory: if el.entry.mandatory.unwrap_or(false) {
                Some(true)
            } else {
                None
            },
        })
        .collect()
}

pub fn replacement_cost_effect(
    eligible: &EligibleReplacement,
    protected_player_is_source: bool,
    bind: &str,
) -> MechanicEffect {
    let player = if protected_player_is_source {
        PlayerRefOrEither::Self_
    } else {
        PlayerRefOrEither::Opponent
    };
    let dest_player = if protected_player_is_source {
        PlayerRefOrOwner::Self_
    } else {
        PlayerRefOrOwner::Opponent
    };
    let chooser = if protected_player_is_source {
        None
    } else {
        Some(PlayerRefOrEither::Opponent)
    };
    match &eligible.entry.cost {
        ReplacementCost::KoSelf {} => MechanicEffect::KnockOut {
            binding: bind.to_string(),
            skip_replacements: Some(true),
            exclude_protectors: None,
            remainder: None,
        },
        ReplacementCost::TrashSelfAndDraw { draw } => MechanicEffect::Sequence {
            effects: vec![
                MechanicEffect::Move {
                    binding: bind.to_string(),
                    to: MoveDestination {
                        player: dest_player,
                        zone: CardZone::Trash,
                        position: None,
                    },
                    face_up: None,
                    rested: None,
                    skip_replacements: Some(true),
                    exclude_protectors: None,
                    source_binding: None,
                },
                MechanicEffect::Draw {
                    player,
                    count: *draw,
                    per_cards: None,
                },
            ],
        },
        ReplacementCost::RestSelf {} => MechanicEffect::Rest {
            binding: bind.to_string(),
        },
        ReplacementCost::ReturnSelfToHand {} => MechanicEffect::Move {
            binding: bind.to_string(),
            to: MoveDestination {
                player: PlayerRefOrOwner::Owner,
                zone: CardZone::Hand,
                position: None,
            },
            face_up: None,
            rested: None,
            skip_replacements: Some(true),
            exclude_protectors: None,
            source_binding: None,
        },
        ReplacementCost::BottomDeckSelf {} => MechanicEffect::Move {
            binding: bind.to_string(),
            to: MoveDestination {
                player: PlayerRefOrOwner::Owner,
                zone: CardZone::Deck,
                position: Some(ZonePosition::Bottom),
            },
            face_up: None,
            rested: None,
            skip_replacements: Some(true),
            exclude_protectors: None,
            source_binding: None,
        },
        ReplacementCost::TrashSelf {} => MechanicEffect::Move {
            binding: bind.to_string(),
            to: MoveDestination {
                player: dest_player,
                zone: CardZone::Trash,
                position: None,
            },
            face_up: None,
            rested: None,
            skip_replacements: Some(true),
            exclude_protectors: None,
            source_binding: None,
        },
        ReplacementCost::PowerPenalty { amount } => MechanicEffect::ModifyPower {
            binding: format!("{bind}-threatened"),
            amount: *amount,
            expires_after_turns: 0,
            per_given_don_of: None,
            per_cards: None,
            per_cost_of: None,
        },
        ReplacementCost::TrashLife { count } => {
            let mut sel = default_selector(player, OneOrManyZones::One(CardZone::Life));
            sel.position = Some(ZonePosition::Top);
            MechanicEffect::Select {
                selector: sel,
                bind: format!("{bind}-cost"),
                count: crate::mechanic_dsl::CountOrAll::Count(*count),
                effect: Box::new(MechanicEffect::Move {
                    binding: format!("{bind}-cost"),
                    to: MoveDestination {
                        player: dest_player,
                        zone: CardZone::Trash,
                        position: None,
                    },
                    face_up: None,
                    rested: None,
                    skip_replacements: None,
                    exclude_protectors: None,
                    source_binding: None,
                }),
            }
        }
        ReplacementCost::SelfPowerPenalty { amount } => MechanicEffect::ModifyPower {
            binding: bind.to_string(),
            amount: *amount,
            expires_after_turns: 0,
            per_given_don_of: None,
            per_cards: None,
            per_cost_of: None,
        },
        ReplacementCost::LeaderPowerPenalty { amount } => {
            let mut sel = default_selector(player, OneOrManyZones::Many(vec![]));
            sel.include_leader = Some(true);
            MechanicEffect::Select {
                selector: sel,
                bind: format!("{bind}-cost"),
                count: crate::mechanic_dsl::CountOrAll::All(crate::mechanic_dsl::AllLiteral::All),
                effect: Box::new(MechanicEffect::ModifyPower {
                    binding: format!("{bind}-cost"),
                    amount: *amount,
                    expires_after_turns: 0,
                    per_given_don_of: None,
                    per_cards: None,
                    per_cost_of: None,
                }),
            }
        }
        ReplacementCost::RestOwnCards {
            count,
            card_match,
            zones,
            include_leader,
        } => {
            let sel = rest_own_cards_selector(
                card_match.as_ref(),
                zones.as_deref(),
                *include_leader,
                player,
            );
            MechanicEffect::Choose {
                selector: sel,
                bind: format!("{bind}-cost"),
                min: *count,
                max: *count,
                chooser,
                max_total_cost: None,
                max_total_power: None,
                distinct_names: None,
                exhaustive: None,
                already: None,
                effect: Box::new(MechanicEffect::Rest {
                    binding: format!("{bind}-cost"),
                }),
            }
        }
        ReplacementCost::LifeToHand { count } => {
            let mut sel = default_selector(player, OneOrManyZones::One(CardZone::Life));
            sel.position = Some(ZonePosition::Top);
            MechanicEffect::Select {
                selector: sel,
                bind: format!("{bind}-cost"),
                count: crate::mechanic_dsl::CountOrAll::Count(*count),
                effect: Box::new(MechanicEffect::Move {
                    binding: format!("{bind}-cost"),
                    to: MoveDestination {
                        player: dest_player,
                        zone: CardZone::Hand,
                        position: None,
                    },
                    face_up: None,
                    rested: None,
                    skip_replacements: None,
                    exclude_protectors: None,
                    source_binding: None,
                }),
            }
        }
        ReplacementCost::RestDon { count } => MechanicEffect::RestDon {
            player,
            count: *count,
        },
        ReplacementCost::RestOpponentCharacters { count } => {
            let remover = if protected_player_is_source {
                PlayerRefOrEither::Opponent
            } else {
                PlayerRefOrEither::Self_
            };
            let mut sel = default_selector(remover, OneOrManyZones::One(CardZone::Board));
            sel.category = Some("character".to_string());
            sel.rested = Some(false);
            sel.can_rest = Some(true);
            MechanicEffect::Choose {
                selector: sel,
                bind: format!("{bind}-cost"),
                min: *count,
                max: *count,
                chooser,
                max_total_cost: None,
                max_total_power: None,
                distinct_names: None,
                exhaustive: None,
                already: None,
                effect: Box::new(MechanicEffect::Rest {
                    binding: format!("{bind}-cost"),
                }),
            }
        }
        ReplacementCost::BottomDeckOwnCharacter { count, card_match } => {
            let mut sel = card_match
                .clone()
                .unwrap_or_else(|| default_selector(player, OneOrManyZones::One(CardZone::Board)));
            sel.player = Some(player);
            sel.zone = Some(OneOrManyZones::One(CardZone::Board));
            sel.category = Some("character".to_string());
            MechanicEffect::Choose {
                selector: sel,
                bind: format!("{bind}-cost"),
                min: *count,
                max: *count,
                chooser,
                max_total_cost: None,
                max_total_power: None,
                distinct_names: None,
                exhaustive: None,
                already: None,
                effect: Box::new(MechanicEffect::Move {
                    binding: format!("{bind}-cost"),
                    to: MoveDestination {
                        player: PlayerRefOrOwner::Owner,
                        zone: CardZone::Deck,
                        position: Some(ZonePosition::Bottom),
                    },
                    face_up: None,
                    rested: None,
                    skip_replacements: Some(true),
                    exclude_protectors: None,
                    source_binding: None,
                }),
            }
        }
        ReplacementCost::None {} => {
            if eligible.entry.redirect == Some(ReplacementRedirect::OwnLifeFaceDown) {
                MechanicEffect::Move {
                    binding: format!("{bind}-threatened"),
                    to: MoveDestination {
                        player: PlayerRefOrOwner::Owner,
                        zone: CardZone::Life,
                        position: Some(ZonePosition::Top),
                    },
                    face_up: None,
                    rested: None,
                    skip_replacements: Some(true),
                    exclude_protectors: None,
                    source_binding: None,
                }
            } else {
                MechanicEffect::Sequence { effects: vec![] }
            }
        }
        ReplacementCost::ReturnDon { count, rests_self } => {
            let ret = MechanicEffect::ReturnDon {
                player,
                count: *count,
                from: None,
            };
            if rests_self.unwrap_or(false) {
                MechanicEffect::Sequence {
                    effects: vec![
                        MechanicEffect::Rest {
                            binding: bind.to_string(),
                        },
                        ret,
                    ],
                }
            } else {
                ret
            }
        }
        ReplacementCost::BuryFromTrash { count } => {
            let sel = default_selector(player, OneOrManyZones::One(CardZone::Trash));
            MechanicEffect::Choose {
                selector: sel,
                bind: format!("{bind}-cost"),
                min: *count,
                max: *count,
                chooser,
                max_total_cost: None,
                max_total_power: None,
                distinct_names: None,
                exhaustive: None,
                already: None,
                effect: Box::new(MechanicEffect::Move {
                    binding: format!("{bind}-cost"),
                    to: MoveDestination {
                        player: dest_player,
                        zone: CardZone::Deck,
                        position: Some(ZonePosition::Bottom),
                    },
                    face_up: None,
                    rested: None,
                    skip_replacements: None,
                    exclude_protectors: None,
                    source_binding: None,
                }),
            }
        }
        ReplacementCost::TurnLifeFaceUp {} => {
            let mut sel = default_selector(player, OneOrManyZones::One(CardZone::Life));
            sel.position = Some(ZonePosition::Top);
            sel.face_up = Some(false);
            MechanicEffect::Choose {
                selector: sel,
                bind: format!("{bind}-cost"),
                min: 1,
                max: 1,
                chooser,
                max_total_cost: None,
                max_total_power: None,
                distinct_names: None,
                exhaustive: None,
                already: None,
                effect: Box::new(MechanicEffect::Update {
                    binding: format!("{bind}-cost"),
                    face_up: Some(true),
                    rested: None,
                }),
            }
        }
        ReplacementCost::TrashFromHand { count, card_match, rests_self } => {
            let mut sel = card_match
                .clone()
                .unwrap_or_else(|| default_selector(player, OneOrManyZones::One(CardZone::Hand)));
            sel.player = Some(player);
            sel.zone = Some(OneOrManyZones::One(CardZone::Hand));
            let trash = MechanicEffect::Choose {
                selector: sel,
                bind: format!("{bind}-cost"),
                min: *count,
                max: *count,
                chooser,
                max_total_cost: None,
                max_total_power: None,
                distinct_names: None,
                exhaustive: None,
                already: None,
                effect: Box::new(MechanicEffect::Move {
                    binding: format!("{bind}-cost"),
                    to: MoveDestination {
                        player: dest_player,
                        zone: CardZone::Trash,
                        position: None,
                    },
                    face_up: None,
                    rested: None,
                    skip_replacements: None,
                    exclude_protectors: None,
                    source_binding: Some(bind.to_string()),
                }),
            };
            if rests_self.unwrap_or(false) {
                MechanicEffect::Sequence {
                    effects: vec![
                        MechanicEffect::Rest {
                            binding: bind.to_string(),
                        },
                        trash,
                    ],
                }
            } else {
                trash
            }
        }
    }
}
