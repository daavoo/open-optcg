use crate::types::{KEYWORDS, TIME_LIMIT_ADDITIONAL_TURNS};
use open_optcg_engine::ability_availability::activate_main_available;
use open_optcg_engine::base_power::stored_base_power;
use open_optcg_engine::battle::battle_attack_power;
use open_optcg_engine::bundle::ReactionController;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::mechanic_conditions::{
    bare_gate_condition, condition_matches, SOURCE_BINDING,
};
use open_optcg_engine::mechanic_dsl::{Keyword, MechanicCondition, MechanicContext, PlayerId};
use open_optcg_engine::model::{BoardCard, CardInstance, GameState, PlayerState};
use open_optcg_engine::static_eval::{
    attack_banned_by_own_text, character_effects_switched_off, cost_of, current_power,
    effects_negated, hand_counter_power, has_keyword, has_leader_keyword, has_static_keyword,
    leader_effects_negated, on_play_effects_negated, play_cost_from_hand,
};
use std::collections::BTreeMap;

pub struct ActiveBattleView {
    pub attacker_instance_id: String,
    pub target_instance_id: String,
    pub attack_power: i64,
    pub target_power: i64,
    pub counter_power: i64,
    pub counter_shortfall: i64,
    pub life_cost: i64,
}

pub struct LeaderView {
    pub card_number: String,
    pub power: i64,
    pub base_power: Option<i64>,
    pub current_power: i64,
    pub attached_don: usize,
    pub rested: bool,
    pub power_modifier_total: i64,
    pub has_lasting_modifier: bool,
    pub leader_reaction_spent: bool,
    pub dormant_ability: bool,
    pub effective_keywords: [bool; 6],
    pub conditional_keywords: [bool; 6],
}

pub struct BoardCardView {
    pub instance_id: String,
    pub card_number: String,
    pub cost: i64,
    pub current_cost: i64,
    pub current_power: i64,
    pub attached_don: usize,
    pub rested: bool,
    pub summoning_sick: bool,
    pub played_turn: u32,
    pub cannot_attack_until_turn: Option<u32>,
    pub cannot_rest_until_turn: Option<u32>,
    pub cannot_refresh_until_turn: Option<u32>,
    pub negated: bool,
    pub power_modifier_total: i64,
    pub has_lasting_modifier: bool,
    pub dormant_ability: bool,
    pub effective_keywords: [bool; 6],
    pub conditional_keywords: [bool; 6],
}

pub struct StageView {
    pub instance_id: String,
    pub card_number: String,
    pub rested: bool,
    pub dormant_ability: bool,
}

pub struct HandCardView {
    pub instance_id: String,
    pub card_number: String,
    pub cost: i64,
    pub current_cost: i64,
    pub counter: i64,
    pub current_counter: i64,
}

pub struct LifeCardView {
    pub face_up: bool,
    pub card_number: Option<String>,
}

pub struct TimeLimitView {
    pub called: bool,
    pub turns_left: f32,
    pub called_on_turn: u32,
}

pub struct ObservationView {
    pub viewer: PlayerId,
    pub turn: u32,
    pub turn_player: PlayerId,
    pub self_hand: Vec<HandCardView>,
    pub self_on_play_negated: bool,
    pub self_deck_count: usize,
    pub self_life_count: usize,
    pub self_life: Vec<LifeCardView>,
    pub self_active_don: usize,
    pub self_rested_don: usize,
    pub self_don_deck_count: usize,
    pub self_don_held_from_refresh: i64,
    pub self_don_rested_at_next_main: i64,
    pub self_extra_turns: i64,
    pub self_installed_replacements: usize,
    pub self_trash: Vec<String>,
    pub self_leader: LeaderView,
    pub self_board: Vec<BoardCardView>,
    pub self_stage: Option<StageView>,
    pub own_deck_top: Option<String>,
    pub opp_deck_top: Option<String>,

    pub opp_hand_count: usize,
    pub opp_on_play_negated: bool,
    pub opp_deck_count: usize,
    pub opp_life_count: usize,
    pub opp_life: Vec<LifeCardView>,
    pub opp_active_don: usize,
    pub opp_rested_don: usize,
    pub opp_don_deck_count: usize,
    pub opp_don_held_from_refresh: i64,
    pub opp_don_rested_at_next_main: i64,
    pub opp_extra_turns: i64,
    pub opp_installed_replacements: usize,
    pub opp_trash: Vec<String>,
    pub opp_leader: LeaderView,
    pub opp_board: Vec<BoardCardView>,
    pub opp_stage: Option<StageView>,

    pub active_battle: Option<ActiveBattleView>,
    pub time_limit: Option<TimeLimitView>,
}

pub fn conditional_self_keywords(db: &CardDb, card_number: &str) -> [bool; 6] {
    let mut flags = [false; 6];
    if let Some(idxs) = db.static_by_card.get(card_number) {
        for &idx in idxs {
            let ab = &db.static_abilities[idx];
            if ab.scope == open_optcg_engine::bundle::StaticScope::Self_ {
                if let Some(ref kw) = ab.keyword {
                    if let Some(pos) = KEYWORDS.iter().position(|&k| k == kw.keyword) {
                        flags[pos] = true;
                    }
                }
            }
        }
    }
    flags
}

pub fn effective_keywords_board(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    db: &CardDb,
) -> [bool; 6] {
    let mut flags = [false; 6];
    for (i, &kw) in KEYWORDS.iter().enumerate() {
        flags[i] = has_keyword(state, player_id, card, kw, db);
    }
    flags
}

pub fn effective_keywords_leader(
    state: &GameState,
    player_id: PlayerId,
    db: &CardDb,
) -> [bool; 6] {
    let mut flags = [false; 6];
    for (i, &kw) in KEYWORDS.iter().enumerate() {
        flags[i] = has_leader_keyword(state, player_id, kw, db);
    }
    flags
}

pub fn leader_reaction_spent(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    let cn = &state.players.get(player_id).leader_card_number;
    let prints_one = db.reaction_rules_by_card.get(cn).is_some_and(|idxs| {
        idxs.iter().any(|&i| {
            let r = &db.reaction_rules[i];
            r.controller == ReactionController::Leader && r.once_per_turn
        })
    });
    if !prints_one {
        return false;
    }
    let key = format!("{}:{}:{}:reaction", state.turn, player_id.as_str(), cn);
    state.once_per_turn.iter().any(|k| k == &key)
}

fn condition_fixed_for_game(cond: &MechanicCondition) -> bool {
    matches!(
        cond,
        MechanicCondition::LeaderHasType { .. }
            | MechanicCondition::LeaderTypeIncluding { .. }
            | MechanicCondition::LeaderHasName { .. }
            | MechanicCondition::LeaderHasAttribute { .. }
            | MechanicCondition::LeaderHasColor { .. }
            | MechanicCondition::LeaderMulticolored { .. }
    )
}

fn dormant_activation_exists(
    state: &GameState,
    player_id: PlayerId,
    source: &CardInstance,
    _source_rested: bool,
    db: &CardDb,
) -> bool {
    let Some(prog) = db.activate_main.get(&source.card_number) else {
        return false;
    };
    if activate_main_available(state, player_id, source, prog, db) {
        return false;
    }
    if prog.once_per_turn {
        let key = format!(
            "{}:{}:{}:activate-main",
            state.turn,
            player_id.as_str(),
            source.instance_id
        );
        if state.once_per_turn.iter().any(|k| k == &key) {
            return true;
        }
    }
    let Some(gate) = bare_gate_condition(&prog.program) else {
        return true;
    };
    fn is_unmet(
        state: &GameState,
        player_id: PlayerId,
        source: &CardInstance,
        cond: &MechanicCondition,
        db: &CardDb,
    ) -> bool {
        let ctx = MechanicContext {
            source_player_id: player_id,
            source: source.clone(),
            source_snapshot: None,
            via_trigger: None,
        };
        let mut b = BTreeMap::new();
        b.insert(SOURCE_BINDING.to_string(), vec![source.instance_id.clone()]);
        if condition_matches(state, &ctx, cond, &b, db) {
            return false;
        }
        match cond {
            MechanicCondition::AllOf { conditions } => conditions.iter().any(|inner| {
                if !condition_matches(state, &ctx, inner, &b, db) {
                    !matches!(inner, MechanicCondition::SourcePlayedThisTurn {})
                        && !condition_fixed_for_game(inner)
                } else {
                    false
                }
            }) && conditions.iter().all(|inner| {
                condition_matches(state, &ctx, inner, &b, db)
                    || (!matches!(inner, MechanicCondition::SourcePlayedThisTurn {})
                        && !condition_fixed_for_game(inner))
            }),
            MechanicCondition::AnyOf { conditions } => conditions
                .iter()
                .any(|inner| is_unmet(state, player_id, source, inner, db)),
            MechanicCondition::SourcePlayedThisTurn {} => false,
            other => !condition_fixed_for_game(other),
        }
    }
    // Any unmet requirement (other than gate) always produces a dormant ability reason in TS.
    let key_spent = prog.once_per_turn
        && state.once_per_turn.iter().any(|k| {
            k == &format!(
                "{}:{}:{}:activate-main",
                state.turn,
                player_id.as_str(),
                source.instance_id
            )
        });
    if key_spent {
        return true;
    }
    // Check unmet_requirement: if gate IS met (or no unmet gate), activate_main_available returned false because of requires.
    let ctx = MechanicContext {
        source_player_id: player_id,
        source: source.clone(),
        source_snapshot: None,
        via_trigger: None,
    };
    let mut b = BTreeMap::new();
    b.insert(SOURCE_BINDING.to_string(), vec![source.instance_id.clone()]);
    if !condition_matches(state, &ctx, gate, &b, db) {
        return is_unmet(state, player_id, source, gate, db);
    }
    true
}

pub fn has_rush(state: &GameState, player_id: PlayerId, card: &BoardCard, db: &CardDb) -> bool {
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    card.rush_until_turn.is_some_and(|t| t >= state.turn)
        || has_static_keyword(state, player_id, &inst, Some(card), Keyword::Rush, db, false)
}

pub fn has_rush_character(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    db: &CardDb,
) -> bool {
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    card.rush_character_until_turn
        .is_some_and(|t| t >= state.turn)
        || has_static_keyword(
            state,
            player_id,
            &inst,
            Some(card),
            Keyword::RushCharacter,
            db,
            false,
        )
}

#[allow(clippy::too_many_arguments)]
fn static_power_delta(
    state: &GameState,
    player_id: PlayerId,
    card_instance_id: &str,
    _card_number: &str,
    board_card: Option<&BoardCard>,
    is_leader: bool,
    printed: i64,
    base_is_set: bool,
    db: &CardDb,
) -> i64 {
    let cur = if is_leader {
        current_power(state, player_id, card_instance_id, false, db)
    } else if let Some(bc) = board_card {
        open_optcg_engine::static_eval::board_card_power(state, player_id, bc, false, db)
    } else {
        printed
    };
    let mods: i64 = if is_leader {
        state
            .players
            .get(player_id)
            .leader_power_modifiers
            .iter()
            .filter(|m| m.expires_at_turn >= state.turn)
            .map(|m| m.amount)
            .sum()
    } else {
        board_card
            .and_then(|c| c.power_modifiers.as_deref())
            .unwrap_or(&[])
            .iter()
            .filter(|m| m.expires_at_turn >= state.turn)
            .map(|m| m.amount)
            .sum()
    };
    let _ = base_is_set;
    cur - printed - mods
}

fn build_leader_view(
    state: &GameState,
    player_id: PlayerId,
    include_don: bool,
    report_dormant: bool,
    db: &CardDb,
) -> LeaderView {
    let p = state.players.get(player_id);
    let def = db.require(&p.leader_card_number);
    let stored_base = stored_base_power(p.leader_base_powers.as_deref(), state.turn);
    let printed = stored_base.unwrap_or_else(|| def.power.unwrap_or(0));
    let lid = format!("{}-leader", player_id.as_str());
    let live_mods: Vec<_> = p
        .leader_power_modifiers
        .iter()
        .filter(|m| m.expires_at_turn >= state.turn)
        .collect();
    let mods_total: i64 = live_mods.iter().map(|m| m.amount).sum();
    let lasting = live_mods.iter().any(|m| m.expires_at_turn > state.turn);
    let static_total = static_power_delta(
        state,
        player_id,
        &lid,
        &p.leader_card_number,
        None,
        true,
        printed,
        stored_base.is_some(),
        db,
    );
    let dormant = if report_dormant {
        let linst = CardInstance {
            instance_id: lid.clone(),
            card_number: p.leader_card_number.clone(),
            face_up: None,
        };
        dormant_activation_exists(state, player_id, &linst, p.leader_rested, db)
    } else {
        false
    };
    let base_power = if printed == def.power.unwrap_or(0) {
        None
    } else {
        Some(printed)
    };
    let _ = leader_effects_negated;
    LeaderView {
        card_number: p.leader_card_number.clone(),
        power: def.power.unwrap_or(0),
        base_power,
        current_power: current_power(state, player_id, &lid, include_don, db),
        attached_don: p.leader_attached_don.len(),
        rested: p.leader_rested,
        power_modifier_total: static_total + mods_total,
        has_lasting_modifier: lasting,
        leader_reaction_spent: leader_reaction_spent(state, player_id, db),
        dormant_ability: dormant,
        effective_keywords: effective_keywords_leader(state, player_id, db),
        conditional_keywords: conditional_self_keywords(db, &p.leader_card_number),
    }
}

fn build_board_view(
    state: &GameState,
    player_id: PlayerId,
    include_don: bool,
    report_dormant: bool,
    db: &CardDb,
) -> Vec<BoardCardView> {
    let p = state.players.get(player_id);
    p.board
        .iter()
        .map(|bc| {
            let def = db.require(&bc.card_number);
            let summoning_sick = bc.played_turn.unwrap_or(0) >= state.turn
                && !has_rush(state, player_id, bc, db)
                && !has_rush_character(state, player_id, bc, db);
            let stored_base = stored_base_power(bc.base_power_overrides.as_deref(), state.turn);
            let base_power = stored_base.unwrap_or_else(|| def.power.unwrap_or(0));
            let live_mods: Vec<_> = bc
                .power_modifiers
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .filter(|m| m.expires_at_turn >= state.turn)
                .collect();
            let mods_total: i64 = live_mods.iter().map(|m| m.amount).sum();
            let lasting = live_mods.iter().any(|m| m.expires_at_turn > state.turn);
            let static_total = static_power_delta(
                state,
                player_id,
                &bc.instance_id,
                &bc.card_number,
                Some(bc),
                false,
                base_power,
                stored_base.is_some(),
                db,
            );
            let inst = CardInstance {
                instance_id: bc.instance_id.clone(),
                card_number: bc.card_number.clone(),
                face_up: bc.face_up,
            };
            let dormant = if report_dormant {
                dormant_activation_exists(state, player_id, &inst, bc.rested, db)
            } else {
                false
            };
            let _ = attack_banned_by_own_text;
            let _ = character_effects_switched_off;
            BoardCardView {
                instance_id: bc.instance_id.clone(),
                card_number: bc.card_number.clone(),
                cost: def.cost.unwrap_or(0),
                current_cost: cost_of(state, player_id, &inst, Some(bc), db),
                current_power: current_power(state, player_id, &bc.instance_id, include_don, db),
                attached_don: bc.attached_don.as_ref().map_or(0, Vec::len),
                rested: bc.rested,
                summoning_sick,
                played_turn: bc.played_turn.unwrap_or(0),
                cannot_attack_until_turn: bc.cannot_attack_until_turn,
                cannot_rest_until_turn: bc.cannot_rest_until_turn,
                cannot_refresh_until_turn: bc.cannot_refresh_until_turn,
                negated: effects_negated(state, &bc.instance_id, db),
                power_modifier_total: static_total + mods_total,
                has_lasting_modifier: lasting,
                dormant_ability: dormant,
                effective_keywords: effective_keywords_board(state, player_id, bc, db),
                conditional_keywords: conditional_self_keywords(db, &bc.card_number),
            }
        })
        .collect()
}

fn build_stage_view(
    state: &GameState,
    player_id: PlayerId,
    report_dormant: bool,
    db: &CardDb,
) -> Option<StageView> {
    let st = state.players.get(player_id).stage.as_ref()?;
    let dormant = if report_dormant {
        let inst = CardInstance {
            instance_id: st.instance_id.clone(),
            card_number: st.card_number.clone(),
            face_up: st.face_up,
        };
        dormant_activation_exists(state, player_id, &inst, st.rested, db)
    } else {
        false
    };
    Some(StageView {
        instance_id: st.instance_id.clone(),
        card_number: st.card_number.clone(),
        rested: st.rested,
        dormant_ability: dormant,
    })
}

fn visible_life(player: &PlayerState) -> Vec<LifeCardView> {
    player
        .life
        .iter()
        .map(|c| {
            if c.face_up == Some(true) {
                LifeCardView {
                    face_up: true,
                    card_number: Some(c.card_number.clone()),
                }
            } else {
                LifeCardView {
                    face_up: false,
                    card_number: None,
                }
            }
        })
        .collect()
}

fn installed_replacements_count(state: &GameState, player: &PlayerState) -> usize {
    player
        .installed_replacements
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|e| e.expires_at_turn >= state.turn)
        .count()
}

fn resolve_deck_top(player_knowledge: &Option<CardInstance>, actual_deck: &[CardInstance]) -> Option<String> {
    let k = player_knowledge.as_ref()?;
    actual_deck.first().and_then(|top| {
        if top.instance_id == k.instance_id {
            Some(k.card_number.clone())
        } else {
            None
        }
    })
}

pub fn build_observation_view(state: &GameState, viewer: PlayerId, db: &CardDb) -> ObservationView {
    let opp_id = viewer.opponent();
    let self_p = state.players.get(viewer);
    let opp_p = state.players.get(opp_id);
    let turn_player = state.turn_player_id;

    let self_hand = self_p
        .hand
        .iter()
        .map(|c| {
            let def = db.require(&c.card_number);
            let printed_cost = def.cost.unwrap_or(0);
            let printed_counter = def.counter.unwrap_or(0);
            HandCardView {
                instance_id: c.instance_id.clone(),
                card_number: c.card_number.clone(),
                cost: printed_cost,
                current_cost: play_cost_from_hand(state, viewer, &c.card_number, printed_cost, db),
                counter: printed_counter,
                current_counter: printed_counter
                    + hand_counter_power(state, viewer, &c.card_number, db),
            }
        })
        .collect();

    let active_battle = state.active_attack.as_ref().map(|attack| {
        let def_p = state.players.get(attack.defender_player_id);
        let target_is_leader =
            attack.target_instance_id == format!("{}-leader", attack.defender_player_id.as_str());
        let target_on_field = target_is_leader
            || def_p
                .board
                .iter()
                .any(|c| c.instance_id == attack.target_instance_id);
        let target_power = if target_on_field {
            current_power(
                state,
                attack.defender_player_id,
                &attack.target_instance_id,
                false,
                db,
            )
        } else {
            0
        };
        let offense = battle_attack_power(state, db);
        let shortfall = (offense - (target_power + attack.counter_power) + 1).max(0);
        let life_cost = if target_is_leader {
            let att_p = state.players.get(attack.attacker_player_id);
            let is_da = if attack.attacker_instance_id
                == format!("{}-leader", attack.attacker_player_id.as_str())
            {
                has_leader_keyword(state, attack.attacker_player_id, Keyword::DoubleAttack, db)
            } else {
                att_p
                    .board
                    .iter()
                    .find(|c| c.instance_id == attack.attacker_instance_id)
                    .is_some_and(|c| {
                        has_keyword(state, attack.attacker_player_id, c, Keyword::DoubleAttack, db)
                    })
            };
            (if is_da { 2 } else { 1 }).min(def_p.life.len() as i64)
        } else {
            0
        };
        ActiveBattleView {
            attacker_instance_id: attack.attacker_instance_id.clone(),
            target_instance_id: attack.target_instance_id.clone(),
            attack_power: offense,
            target_power,
            counter_power: attack.counter_power,
            counter_shortfall: shortfall,
            life_cost,
        }
    });

    let time_limit = state.time_limit.as_ref().map(|lim| {
        let final_turn = lim.turns + TIME_LIMIT_ADDITIONAL_TURNS as u32;
        let called = state.turn >= lim.turns;
        TimeLimitView {
            called,
            turns_left: if called {
                final_turn.saturating_sub(state.turn) as f32
            } else {
                0.0
            },
            called_on_turn: lim.turns,
        }
    });

    ObservationView {
        viewer,
        turn: state.turn,
        turn_player,
        self_hand,
        self_on_play_negated: on_play_effects_negated(state, viewer, db),
        self_deck_count: self_p.deck.len(),
        self_life_count: self_p.life.len(),
        self_life: visible_life(self_p),
        self_active_don: self_p.active_don.len(),
        self_rested_don: self_p.rested_don.len(),
        self_don_deck_count: self_p.don_deck.len(),
        self_don_held_from_refresh: self_p.don_held_from_refresh.unwrap_or(0),
        self_don_rested_at_next_main: self_p.don_rested_at_next_main.unwrap_or(0),
        self_extra_turns: self_p.extra_turns.unwrap_or(0),
        self_installed_replacements: installed_replacements_count(state, self_p),
        self_trash: self_p.trash.iter().map(|c| c.card_number.clone()).collect(),
        self_leader: build_leader_view(state, viewer, viewer == turn_player, true, db),
        self_board: build_board_view(state, viewer, viewer == turn_player, true, db),
        self_stage: build_stage_view(state, viewer, true, db),
        own_deck_top: resolve_deck_top(&self_p.known_own_deck_top, &self_p.deck),
        opp_deck_top: resolve_deck_top(&self_p.known_opponent_deck_top, &opp_p.deck),

        opp_hand_count: opp_p.hand.len(),
        opp_on_play_negated: on_play_effects_negated(state, opp_id, db),
        opp_deck_count: opp_p.deck.len(),
        opp_life_count: opp_p.life.len(),
        opp_life: visible_life(opp_p),
        opp_active_don: opp_p.active_don.len(),
        opp_rested_don: opp_p.rested_don.len(),
        opp_don_deck_count: opp_p.don_deck.len(),
        opp_don_held_from_refresh: opp_p.don_held_from_refresh.unwrap_or(0),
        opp_don_rested_at_next_main: opp_p.don_rested_at_next_main.unwrap_or(0),
        opp_extra_turns: opp_p.extra_turns.unwrap_or(0),
        opp_installed_replacements: installed_replacements_count(state, opp_p),
        opp_trash: opp_p.trash.iter().map(|c| c.card_number.clone()).collect(),
        opp_leader: build_leader_view(state, opp_id, opp_id == turn_player, false, db),
        opp_board: build_board_view(state, opp_id, opp_id == turn_player, false, db),
        opp_stage: build_stage_view(state, opp_id, false, db),

        active_battle,
        time_limit,
    }
}
