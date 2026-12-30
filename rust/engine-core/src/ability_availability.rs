use crate::bundle::ActivateMainProgram;
use crate::card_db::CardDb;
use crate::condition_text::{condition_fixed_for_game, describe_mechanic_condition};
use crate::don::field_don_count;
use crate::mechanic_conditions::{bare_gate_condition, condition_matches, select_cards, SOURCE_BINDING};
use crate::mechanic_dsl::{
    CardZone, MechanicCondition, MechanicContext, OneOrManyZones, PlayerId, PlayerRefOrEither,
};
use crate::model::{CardInstance, GameState};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DormantAbility {
    pub clause: String,
    pub reason: String,
}

fn count_label(value: i64, singular: &str) -> String {
    if value == 1 {
        format!("{value} {singular}")
    } else {
        format!("{value} {singular}s")
    }
}

fn unmet_requirement(
    state: &GameState,
    player_id: PlayerId,
    source: &CardInstance,
    program: &ActivateMainProgram,
    db: &CardDb,
) -> Option<String> {
    let req = program.requires.as_ref()?;
    let player = state.players.get(player_id);
    if let Some(min_turn) = req.min_turn {
        if (state.turn as i64) < min_turn {
            return Some(format!("at least turn {min_turn}"));
        }
    }
    if let Some(fd) = req.field_don {
        if (field_don_count(state, player_id) as i64) < fd {
            return Some(format!(
                "{} in your cost area and given out",
                count_label(fd, "DON!! card")
            ));
        }
    }
    if let Some(ad) = req.active_don {
        if (player.active_don.len() as i64) < ad {
            return Some(count_label(ad, "active DON!! card"));
        }
    }
    if let Some(hc) = req.hand_cards {
        if (player.hand.len() as i64) < hc {
            return Some(format!("{} in hand", count_label(hc, "card")));
        }
    }
    let source_given = player
        .board
        .iter()
        .find(|c| c.instance_id == source.instance_id)
        .and_then(|c| c.attached_don.as_ref())
        .map_or(0, Vec::len);
    let rested_don = player.rested_don.len()
        + if req.rested_don_counts_source_given.unwrap_or(false) {
            source_given
        } else {
            0
        };
    if let Some(rd) = req.rested_don {
        if (rested_don as i64) < rd {
            return Some(count_label(rd, "rested DON!! card"));
        }
    }
    if let Some(lc) = req.life_cards {
        if (player.life.len() as i64) < lc {
            return Some(count_label(lc, "Life card"));
        }
    }
    if let Some(gd) = req.given_don {
        let total = player.leader_attached_don.len()
            + player
                .board
                .iter()
                .map(|c| c.attached_don.as_ref().map_or(0, Vec::len))
                .sum::<usize>();
        if (total as i64) < gd {
            return Some(format!(
                "{} on your field",
                count_label(gd, "given DON!! card")
            ));
        }
    }
    if req.don_activation_allowed.unwrap_or(false)
        && player
            .cannot_activate_don_by_character_until_turn
            .is_some_and(|t| t >= state.turn)
    {
        return Some(
            "DON!! to be settable active again, which its own text has barred for this turn"
                .to_string(),
        );
    }
    if req.source_active.unwrap_or(false) || req.source_rested.unwrap_or(false) {
        let rested = source_rested(state, player_id, source);
        if req.source_active.unwrap_or(false) && rested {
            return Some("this card to be active".to_string());
        }
        if req.source_active.unwrap_or(false) && source_rest_locked(state, player_id, source) {
            return Some("this card to be restable, which an effect has barred".to_string());
        }
        if req.source_rested.unwrap_or(false) && !rested {
            return Some("this card to be rested".to_string());
        }
    }
    let ctx = MechanicContext {
        source_player_id: player_id,
        source: source.clone(),
        via_trigger: None,
        source_snapshot: None,
    };
    if let Some(ref hcm) = req.hand_cards_matching {
        let mut sel = hcm.card_match.clone();
        sel.player = Some(PlayerRefOrEither::Self_);
        sel.zone = Some(OneOrManyZones::One(CardZone::Hand));
        if (select_cards(state, &ctx, &sel, &BTreeMap::new(), db).len() as i64) < hcm.count {
            return Some(format!(
                "{} in hand, which its text names",
                count_label(hcm.count, "particular card")
            ));
        }
    }
    if let Some(ref lcm) = req.life_cards_matching {
        let mut sel = lcm.card_match.clone();
        sel.player = Some(PlayerRefOrEither::Self_);
        sel.zone = Some(OneOrManyZones::One(CardZone::Life));
        if (select_cards(state, &ctx, &sel, &BTreeMap::new(), db).len() as i64) < lcm.count {
            return Some(format!(
                "{}, which its text names",
                count_label(lcm.count, "particular Life card")
            ));
        }
    }
    None
}

enum GateState {
    Met,
    Never,
    Unmet(Option<String>),
}

fn gate_state(
    state: &GameState,
    player_id: PlayerId,
    source: &CardInstance,
    condition: &MechanicCondition,
    db: &CardDb,
) -> GateState {
    let ctx = MechanicContext {
        source_player_id: player_id,
        source: source.clone(),
        via_trigger: None,
        source_snapshot: None,
    };
    let mut bindings = BTreeMap::new();
    bindings.insert(SOURCE_BINDING.to_string(), vec![source.instance_id.clone()]);
    if condition_matches(state, &ctx, condition, &bindings, db) {
        return GateState::Met;
    }
    match condition {
        MechanicCondition::AllOf { conditions } | MechanicCondition::AnyOf { conditions } => {
            let is_all = matches!(condition, MechanicCondition::AllOf { .. });
            let parts: Vec<GateState> = conditions
                .iter()
                .map(|inner| gate_state(state, player_id, source, inner, db))
                .collect();
            let unmet: Vec<&GateState> = parts
                .iter()
                .filter(|p| !matches!(p, GateState::Met))
                .collect();
            if is_all && unmet.iter().any(|p| matches!(p, GateState::Never)) {
                return GateState::Never;
            }
            if !is_all && unmet.iter().all(|p| matches!(p, GateState::Never)) {
                return GateState::Never;
            }
            let texts: Vec<Option<String>> = unmet
                .iter()
                .filter_map(|p| match p {
                    GateState::Unmet(t) => Some(t.clone()),
                    _ => None,
                })
                .collect();
            if texts.is_empty() || texts.iter().any(Option::is_none) {
                return GateState::Unmet(None);
            }
            let sep = if is_all { " and " } else { " or " };
            let joined = texts
                .into_iter()
                .map(Option::unwrap)
                .collect::<Vec<_>>()
                .join(sep);
            GateState::Unmet(Some(joined))
        }
        MechanicCondition::SourcePlayedThisTurn {} => GateState::Never,
        _ if condition_fixed_for_game(condition) => GateState::Never,
        _ => GateState::Unmet(describe_mechanic_condition(condition)),
    }
}

fn once_per_turn_spent(
    state: &GameState,
    player_id: PlayerId,
    source: &CardInstance,
    program: &ActivateMainProgram,
) -> bool {
    if !program.once_per_turn {
        return false;
    }
    let key = format!(
        "{}:{}:{}:activate-main",
        state.turn,
        player_id.as_str(),
        source.instance_id
    );
    state.once_per_turn.iter().any(|k| k == &key)
}

pub fn dormant_activation(
    state: &GameState,
    player_id: PlayerId,
    source: &CardInstance,
    db: &CardDb,
) -> Option<DormantAbility> {
    let program = db.activate_main.get(&source.card_number)?;
    let clause = "[Activate: Main]".to_string();
    if once_per_turn_spent(state, player_id, source, program) {
        return Some(DormantAbility {
            clause,
            reason: "its one use this turn is spent".to_string(),
        });
    }
    if let Some(req) = unmet_requirement(state, player_id, source, program, db) {
        return Some(DormantAbility {
            clause,
            reason: format!("needs {req}"),
        });
    }
    let gate = bare_gate_condition(&program.program)?;
    match gate_state(state, player_id, source, gate, db) {
        GateState::Met | GateState::Never => None,
        GateState::Unmet(None) => Some(DormantAbility {
            clause,
            reason: "needs the condition its printed text states".to_string(),
        }),
        GateState::Unmet(Some(text)) => Some(DormantAbility {
            clause,
            reason: format!("needs {text}"),
        }),
    }
}

pub fn source_rested(state: &GameState, player_id: PlayerId, source: &CardInstance) -> bool {
    if source.instance_id == format!("{}-leader", player_id.as_str()) {
        return state.players.get(player_id).leader_rested;
    }
    let player = state.players.get(player_id);
    if let Some(bc) = player.board.iter().find(|c| c.instance_id == source.instance_id) {
        return bc.rested;
    }
    if let Some(ref s) = player.stage {
        if s.instance_id == source.instance_id {
            return s.rested;
        }
    }
    false
}

pub fn source_rest_locked(state: &GameState, player_id: PlayerId, source: &CardInstance) -> bool {
    state
        .players
        .get(player_id)
        .board
        .iter()
        .find(|c| c.instance_id == source.instance_id)
        .and_then(|c| c.cannot_rest_until_turn)
        .is_some_and(|t| t >= state.turn)
}

pub fn activate_main_available(
    state: &GameState,
    player_id: PlayerId,
    source: &CardInstance,
    program: &ActivateMainProgram,
    db: &CardDb,
) -> bool {
    if program.once_per_turn {
        let key = format!(
            "{}:{}:{}:activate-main",
            state.turn,
            player_id.as_str(),
            source.instance_id
        );
        if state.once_per_turn.iter().any(|k| k == &key) {
            return false;
        }
    }
    if let Some(ref req) = program.requires {
        let player = state.players.get(player_id);
        if let Some(min_turn) = req.min_turn {
            if (state.turn as i64) < min_turn {
                return false;
            }
        }
        if let Some(fd) = req.field_don {
            if (field_don_count(state, player_id) as i64) < fd {
                return false;
            }
        }
        if let Some(ad) = req.active_don {
            if (player.active_don.len() as i64) < ad {
                return false;
            }
        }
        if let Some(hc) = req.hand_cards {
            if (player.hand.len() as i64) < hc {
                return false;
            }
        }
        let source_given = player
            .board
            .iter()
            .find(|c| c.instance_id == source.instance_id)
            .and_then(|c| c.attached_don.as_ref())
            .map_or(0, Vec::len);
        let rested_don = player.rested_don.len()
            + if req.rested_don_counts_source_given.unwrap_or(false) {
                source_given
            } else {
                0
            };
        if let Some(rd) = req.rested_don {
            if (rested_don as i64) < rd {
                return false;
            }
        }
        if let Some(lc) = req.life_cards {
            if (player.life.len() as i64) < lc {
                return false;
            }
        }
        if let Some(gd) = req.given_don {
            let total = player.leader_attached_don.len()
                + player
                    .board
                    .iter()
                    .map(|c| c.attached_don.as_ref().map_or(0, Vec::len))
                    .sum::<usize>();
            if (total as i64) < gd {
                return false;
            }
        }
        if req.don_activation_allowed.unwrap_or(false)
            && player
                .cannot_activate_don_by_character_until_turn
                .is_some_and(|t| t >= state.turn)
        {
            return false;
        }
        if req.source_active.unwrap_or(false)
            && (source_rested(state, player_id, source) || source_rest_locked(state, player_id, source))
        {
            return false;
        }
        if req.source_rested.unwrap_or(false) && !source_rested(state, player_id, source) {
            return false;
        }
        let ctx = MechanicContext {
            source_player_id: player_id,
            source: source.clone(),
            via_trigger: None,
            source_snapshot: None,
        };
        if let Some(ref hcm) = req.hand_cards_matching {
            let mut sel = hcm.card_match.clone();
            sel.player = Some(PlayerRefOrEither::Self_);
            sel.zone = Some(OneOrManyZones::One(CardZone::Hand));
            if (select_cards(state, &ctx, &sel, &BTreeMap::new(), db).len() as i64) < hcm.count {
                return false;
            }
        }
        if let Some(ref lcm) = req.life_cards_matching {
            let mut sel = lcm.card_match.clone();
            sel.player = Some(PlayerRefOrEither::Self_);
            sel.zone = Some(OneOrManyZones::One(CardZone::Life));
            if (select_cards(state, &ctx, &sel, &BTreeMap::new(), db).len() as i64) < lcm.count {
                return false;
            }
        }
    }
    if let Some(gate) = bare_gate_condition(&program.program) {
        let ctx = MechanicContext {
            source_player_id: player_id,
            source: source.clone(),
            via_trigger: None,
            source_snapshot: None,
        };
        let mut bindings = BTreeMap::new();
        bindings.insert(SOURCE_BINDING.to_string(), vec![source.instance_id.clone()]);
        if !condition_matches(state, &ctx, gate, &bindings, db) {
            return false;
        }
    }
    true
}
