use crate::bundle::ActivateMainProgram;
use crate::card_db::CardDb;
use crate::don::field_don_count;
use crate::mechanic_conditions::{bare_gate_condition, condition_matches, select_cards, SOURCE_BINDING};
use crate::mechanic_dsl::{CardZone, MechanicContext, OneOrManyZones, PlayerId, PlayerRefOrEither};
use crate::model::{CardInstance, GameState};
use std::collections::BTreeMap;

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
