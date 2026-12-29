use crate::mechanic_dsl::PlayerId;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HistoryEvent {
    TurnEnded {
        next_player_id: PlayerId,
    },
    CardPlayed {
        player_id: PlayerId,
        card_instance_id: String,
        card_number: String,
    },
    CounterUsed {
        player_id: PlayerId,
        card_number: String,
    },
    EventActivated {
        player_id: PlayerId,
        card_number: String,
    },
    CardMoved {
        player_id: PlayerId,
        card_instance_id: Option<String>,
        card_number: Option<String>,
        from: String,
        to: String,
        identity_visible_to: Option<PlayerId>,
    },
    AttackDeclared {
        attacker_player_id: PlayerId,
        attacker_card_number: Option<String>,
        target_instance_id: String,
    },
    CharacterKo {
        player_id: PlayerId,
        card_number: String,
    },
    AbilityActivated {
        player_id: PlayerId,
        card_number: String,
    },
    DonAttached {
        player_id: PlayerId,
        target_card_number: Option<String>,
    },
    AttackBlocked {
        defender_player_id: PlayerId,
        blocker_card_number: String,
    },
    DonReturned {
        player_id: PlayerId,
        count: i64,
    },
    BasePowerSet {
        target_instance_id: String,
        source_card_number: String,
        base_power: i64,
    },
}

fn parse_pid(v: Option<&str>) -> Option<PlayerId> {
    match v {
        Some("p1") => Some(PlayerId::P1),
        Some("p2") => Some(PlayerId::P2),
        _ => None,
    }
}

pub fn record_history_from_events(out: &mut Vec<HistoryEvent>, events: &[Value]) {
    for ev in events {
        let Some(ty) = ev.get("type").and_then(Value::as_str) else {
            continue;
        };
        match ty {
            "turn-ended" => {
                if let Some(next_player_id) = parse_pid(ev.get("nextPlayerId").and_then(Value::as_str)) {
                    out.push(HistoryEvent::TurnEnded { next_player_id });
                }
            }
            "card-played" => {
                if let (Some(player_id), Some(cn)) = (
                    parse_pid(ev.get("playerId").and_then(Value::as_str)),
                    ev.get("cardNumber").and_then(Value::as_str),
                ) {
                    out.push(HistoryEvent::CardPlayed {
                        player_id,
                        card_instance_id: ev
                            .get("cardInstanceId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        card_number: cn.to_string(),
                    });
                }
            }
            "counter-used" => {
                if let (Some(player_id), Some(cn)) = (
                    parse_pid(ev.get("playerId").and_then(Value::as_str)),
                    ev.get("cardNumber").and_then(Value::as_str),
                ) {
                    out.push(HistoryEvent::CounterUsed {
                        player_id,
                        card_number: cn.to_string(),
                    });
                }
            }
            "event-activated" => {
                if let (Some(player_id), Some(cn)) = (
                    parse_pid(ev.get("playerId").and_then(Value::as_str)),
                    ev.get("cardNumber").and_then(Value::as_str),
                ) {
                    out.push(HistoryEvent::EventActivated {
                        player_id,
                        card_number: cn.to_string(),
                    });
                }
            }
            "card-moved" => {
                if let Some(player_id) = parse_pid(ev.get("playerId").and_then(Value::as_str)) {
                    out.push(HistoryEvent::CardMoved {
                        player_id,
                        card_instance_id: ev.get("cardInstanceId").and_then(Value::as_str).map(str::to_string),
                        card_number: ev.get("cardNumber").and_then(Value::as_str).map(str::to_string),
                        from: ev.get("from").and_then(Value::as_str).unwrap_or("").to_string(),
                        to: ev.get("to").and_then(Value::as_str).unwrap_or("").to_string(),
                        identity_visible_to: parse_pid(ev.get("identityVisibleTo").and_then(Value::as_str)),
                    });
                }
            }
            "attack-declared" => {
                if let (Some(attacker_player_id), Some(target)) = (
                    parse_pid(ev.get("attackerPlayerId").and_then(Value::as_str)),
                    ev.get("targetInstanceId").and_then(Value::as_str),
                ) {
                    out.push(HistoryEvent::AttackDeclared {
                        attacker_player_id,
                        attacker_card_number: ev
                            .get("attackerCardNumber")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        target_instance_id: target.to_string(),
                    });
                }
            }
            "character-ko" => {
                if let (Some(player_id), Some(cn)) = (
                    parse_pid(ev.get("playerId").and_then(Value::as_str)),
                    ev.get("cardNumber").and_then(Value::as_str),
                ) {
                    out.push(HistoryEvent::CharacterKo {
                        player_id,
                        card_number: cn.to_string(),
                    });
                }
            }
            "ability-activated" => {
                if let (Some(player_id), Some(cn)) = (
                    parse_pid(ev.get("playerId").and_then(Value::as_str)),
                    ev.get("cardNumber").and_then(Value::as_str),
                ) {
                    out.push(HistoryEvent::AbilityActivated {
                        player_id,
                        card_number: cn.to_string(),
                    });
                }
            }
            "don-attached" => {
                if let Some(player_id) = parse_pid(ev.get("playerId").and_then(Value::as_str)) {
                    out.push(HistoryEvent::DonAttached {
                        player_id,
                        target_card_number: ev
                            .get("targetCardNumber")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                    });
                }
            }
            "attack-blocked" => {
                if let (Some(defender_player_id), Some(cn)) = (
                    parse_pid(ev.get("defenderPlayerId").and_then(Value::as_str)),
                    ev.get("blockerCardNumber").and_then(Value::as_str),
                ) {
                    out.push(HistoryEvent::AttackBlocked {
                        defender_player_id,
                        blocker_card_number: cn.to_string(),
                    });
                }
            }
            "don-returned" => {
                if let Some(player_id) = parse_pid(ev.get("playerId").and_then(Value::as_str)) {
                    let count = ev
                        .get("count")
                        .and_then(Value::as_i64)
                        .unwrap_or(1);
                    out.push(HistoryEvent::DonReturned { player_id, count });
                }
            }
            "base-power-set" => {
                if let (Some(target_instance_id), Some(source_card_number), Some(base_power)) = (
                    ev.get("targetInstanceId").and_then(Value::as_str),
                    ev.get("sourceCardNumber").and_then(Value::as_str),
                    ev.get("basePower").and_then(Value::as_i64),
                ) {
                    out.push(HistoryEvent::BasePowerSet {
                        target_instance_id: target_instance_id.to_string(),
                        source_card_number: source_card_number.to_string(),
                        base_power,
                    });
                }
            }
            _ => {}
        }
    }
}
