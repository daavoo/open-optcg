use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::history::HistoryEvent;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::GameState;

pub struct HistoryFacts {
    pub played: Vec<String>,
    pub used: Vec<String>,
    pub known: Vec<String>,
}

#[derive(Clone, Copy)]
pub struct LastTurnEntry {
    pub count: i64,
    pub power: i64,
    pub at_leader: i64,
}

pub fn turn_start(history: &[HistoryEvent], player: PlayerId) -> usize {
    for (idx, ev) in history.iter().enumerate().rev() {
        if let HistoryEvent::TurnEnded { next_player_id } = ev {
            if *next_player_id == player {
                return idx + 1;
            }
        }
    }
    0
}

pub fn history_facts(history: &[HistoryEvent], viewer: PlayerId) -> HistoryFacts {
    let opponent = viewer.opponent();
    let opp_start = turn_start(history, opponent);
    let my_start = turn_start(history, viewer);

    let mut played = Vec::new();
    for ev in &history[opp_start..] {
        if let HistoryEvent::CardPlayed {
            player_id,
            card_number,
            ..
        } = ev
        {
            if *player_id == opponent {
                played.push(card_number.clone());
            }
        }
    }

    let mut used = Vec::new();
    for ev in &history[my_start..] {
        match ev {
            HistoryEvent::CounterUsed {
                player_id,
                card_number,
            }
            | HistoryEvent::EventActivated {
                player_id,
                card_number,
            } if *player_id == opponent => {
                used.push(card_number.clone());
            }
            _ => {}
        }
    }

    let mut known: Vec<(String, String)> = Vec::new();
    for ev in history {
        match ev {
            HistoryEvent::CardMoved {
                player_id,
                card_instance_id,
                card_number,
                from,
                to,
                identity_visible_to,
            } if *player_id == opponent => {
                let redacted = identity_visible_to.is_some_and(|v| v != viewer);
                let vis_id = if redacted {
                    None
                } else {
                    card_instance_id.as_deref()
                };
                let vis_cn = if redacted {
                    None
                } else {
                    card_number.as_deref()
                };
                if let (true, None, Some(id), Some(cn)) = (
                    to == "hand",
                    identity_visible_to,
                    vis_id,
                    vis_cn,
                ) {
                    if let Some((_, slot)) = known.iter_mut().find(|(k, _)| k == id) {
                        slot.clear();
                        slot.push_str(cn);
                    } else {
                        known.push((id.to_string(), cn.to_string()));
                    }
                } else if from == "hand" {
                    if let Some(id) = vis_id {
                        known.retain(|(k, _)| k != id);
                    }
                }
            }
            HistoryEvent::CardPlayed {
                player_id,
                card_instance_id,
                ..
            } if *player_id == opponent => {
                known.retain(|(k, _)| k != card_instance_id);
            }
            HistoryEvent::CounterUsed {
                player_id,
                card_number,
            }
            | HistoryEvent::EventActivated {
                player_id,
                card_number,
            } if *player_id == opponent => {
                if let Some(pos) = known.iter().position(|(_, held)| held == card_number) {
                    known.remove(pos);
                }
            }
            _ => {}
        }
    }

    HistoryFacts {
        played,
        used,
        known: known.into_iter().map(|(_, cn)| cn).collect(),
    }
}

pub fn last_turn(state: &GameState, viewer: PlayerId) -> Vec<(String, String, LastTurnEntry)> {
    let opponent = viewer.opponent();
    let history = &state.history;
    let mut number_of: FxHashMap<String, String> = FxHashMap::default();
    number_of.insert(
        format!("{}-leader", viewer.as_str()),
        state.players.get(viewer).leader_card_number.clone(),
    );
    number_of.insert(
        format!("{}-leader", opponent.as_str()),
        state.players.get(opponent).leader_card_number.clone(),
    );
    for ev in history {
        match ev {
            HistoryEvent::CardPlayed {
                card_instance_id,
                card_number,
                ..
            }
            | HistoryEvent::StagePlayed {
                card_instance_id,
                card_number,
                ..
            } => {
                number_of.insert(card_instance_id.clone(), card_number.clone());
            }
            HistoryEvent::CharacterKo {
                card_instance_id: Some(id),
                card_number,
                ..
            } => {
                number_of.insert(id.clone(), card_number.clone());
            }
            HistoryEvent::CardMoved {
                card_instance_id: Some(id),
                card_number: Some(cn),
                identity_visible_to,
                ..
            } => {
                if identity_visible_to.is_none_or(|v| v == viewer) {
                    number_of.insert(id.clone(), cn.clone());
                }
            }
            HistoryEvent::InstanceIdentity {
                card_instance_id,
                card_number,
                visible_to,
            } if visible_to.is_none_or(|v| v == viewer) => {
                number_of.insert(card_instance_id.clone(), card_number.clone());
            }
            _ => {}
        }
    }
    for c in &state.players.get(viewer).board {
        number_of.insert(c.instance_id.clone(), c.card_number.clone());
    }
    for c in &state.players.get(opponent).board {
        number_of.insert(c.instance_id.clone(), c.card_number.clone());
    }

    let mut out: Vec<(String, String, LastTurnEntry)> = Vec::new();
    let mut index: FxHashMap<(String, String), usize> = FxHashMap::default();
    let mut tally = |zone: &str, number: Option<&str>, count: i64, power: i64, at_leader: i64| {
        let Some(num) = number else { return };
        let key = (zone.to_string(), num.to_string());
        if let Some(&pos) = index.get(&key) {
            let e = &mut out[pos].2;
            e.count += count;
            e.power = e.power.max(power);
            e.at_leader += at_leader;
        } else {
            index.insert(key.clone(), out.len());
            out.push((
                key.0,
                key.1,
                LastTurnEntry {
                    count,
                    power: power.max(0),
                    at_leader,
                },
            ));
        }
    };

    let viewer_leader_id = format!("{}-leader", viewer.as_str());
    let opp_leader_id = format!("{}-leader", opponent.as_str());
    for ev in &history[turn_start(history, opponent)..] {
        match ev {
            HistoryEvent::AttackDeclared {
                player_id,
                attacker_instance_id,
                target_instance_id,
                power,
            } if *player_id == opponent => {
                let cn = number_of.get(attacker_instance_id).map(String::as_str);
                let at_l = i64::from(target_instance_id == &viewer_leader_id);
                tally("op-attacker", cn, 1, *power, at_l);
            }
            HistoryEvent::CharacterKo {
                player_id,
                card_number,
                ..
            } if *player_id == viewer => {
                tally("my-ko", Some(card_number.as_str()), 1, 0, 0);
            }
            HistoryEvent::CardMoved {
                player_id,
                from,
                to,
                card_number: Some(cn),
                identity_visible_to,
                ..
            } if *player_id == viewer
                && from == "board"
                && to != "trash"
                && identity_visible_to.is_none_or(|v| v == viewer) =>
            {
                tally("my-removed", Some(cn.as_str()), 1, 0, 0);
            }
            HistoryEvent::AbilityTriggered {
                player_id,
                source_card_number,
                no_effect,
            } if *player_id == opponent && !*no_effect => {
                tally("op-activated", Some(source_card_number.as_str()), 1, 0, 0);
            }
            HistoryEvent::DonAttached {
                player_id,
                target_instance_id,
                count,
            } if *player_id == opponent => {
                let cn = number_of.get(target_instance_id).map(String::as_str);
                tally("op-don-target", cn, *count, 0, 0);
            }
            HistoryEvent::AttackBlocked {
                player_id,
                blocker_instance_id,
            } if *player_id == opponent => {
                let cn = number_of.get(blocker_instance_id).map(String::as_str);
                tally("op-blocker", cn, 1, 0, 0);
            }
            _ => {}
        }
    }

    if state.turn_player_id != viewer {
        return out;
    }

    for ev in &history[turn_start(history, viewer)..] {
        match ev {
            HistoryEvent::CardPlayed {
                player_id,
                card_number,
                ..
            }
            | HistoryEvent::StagePlayed {
                player_id,
                card_number,
                ..
            }
            | HistoryEvent::EventActivated {
                player_id,
                card_number,
            } if *player_id == viewer => {
                tally("my-played", Some(card_number.as_str()), 1, 0, 0);
            }
            HistoryEvent::AbilityTriggered {
                player_id,
                source_card_number,
                ..
            }
            | HistoryEvent::AbilityActivated {
                player_id,
                source_card_number,
            } if *player_id == viewer => {
                tally("my-activated", Some(source_card_number.as_str()), 1, 0, 0);
            }
            HistoryEvent::AttackDeclared {
                player_id,
                attacker_instance_id,
                target_instance_id,
                power,
            } if *player_id == viewer => {
                let cn = number_of.get(attacker_instance_id).map(String::as_str);
                let at_l = i64::from(target_instance_id == &opp_leader_id);
                tally("my-attacker", cn, 1, *power, at_l);
            }
            HistoryEvent::DonReturned {
                player_id,
                source_card_number,
                count,
            } if *player_id == viewer => {
                tally(
                    "my-don-returned",
                    source_card_number.as_deref(),
                    *count,
                    0,
                    0,
                );
            }
            _ => {}
        }
    }

    out
}
