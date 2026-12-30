use crate::mechanic_dsl::{
    CardSelector, CardZone, CmpOp, MechanicCondition, PlayerRefOrEither,
};

fn comparison(op: CmpOp, value: i64, noun: &str) -> String {
    match op {
        CmpOp::Lte => format!("{value} or fewer {noun}"),
        _ => format!("{value} or more {noun}"),
    }
}

fn zone_noun(zone: CardZone) -> &'static str {
    match zone {
        CardZone::Hand => "cards in hand",
        CardZone::Life => "Life cards",
        CardZone::Trash => "cards in the trash",
        CardZone::Deck => "cards in the deck",
        CardZone::Board => "Characters",
        CardZone::Stage => "cards in the stage",
    }
}

fn describe_selector(selector: &CardSelector) -> String {
    let noun = if selector.category.as_deref() == Some("character") {
        "Characters"
    } else {
        "cards"
    };
    let mut filters: Vec<String> = Vec::new();
    if let Some(ref name) = selector.name {
        filters.push(format!("named [{name}]"));
    }
    if let Some(ref t) = selector.card_type {
        filters.push(format!("of the {{{t}}} type"));
    }
    if let Some(ref ti) = selector.type_including {
        filters.push(format!("with {{{ti}}} in their type"));
    }
    if let Some(ref any_of) = selector.any_of {
        let alts: Option<Vec<String>> = any_of
            .iter()
            .map(|opt| {
                if let Some(ref t) = opt.card_type {
                    Some(format!("{{{t}}}"))
                } else {
                    opt.name.as_ref().map(|n| format!("[{n}]"))
                }
            })
            .collect();
        if let Some(alts) = alts {
            if alts.len() == any_of.len() {
                filters.push(format!("of the {} type", alts.join(" or ")));
            }
        }
    }
    if let Some(min_p) = selector.min_current_power {
        filters.push(format!("with {min_p} power or more"));
    }
    if let Some(max_p) = selector.max_current_power {
        filters.push(format!("with {max_p} power or less"));
    }
    if let Some(max_c) = selector.max_cost {
        filters.push(format!("with a cost of {max_c} or less"));
    }
    if let Some(min_c) = selector.min_cost {
        filters.push(format!("with a cost of {min_c} or more"));
    }
    if selector.rested == Some(true) {
        filters.push("that are rested".to_string());
    }
    if selector.rested == Some(false) {
        filters.push("that are active".to_string());
    }
    if filters.is_empty() {
        noun.to_string()
    } else {
        format!("{noun} {}", filters.join(" "))
    }
}

fn side_either(player: PlayerRefOrEither, possessive: &str, other: &str) -> String {
    match player {
        PlayerRefOrEither::Opponent => other.to_string(),
        _ => possessive.to_string(),
    }
}

pub fn describe_mechanic_condition(condition: &MechanicCondition) -> Option<String> {
    match condition {
        MechanicCondition::SourceAttachedDon { operator, value } => Some(comparison(
            *operator,
            *value,
            "DON!! attached to this card",
        )),
        MechanicCondition::FieldDon {
            player,
            operator,
            value,
        } => Some(format!(
            "{} in {} cost area and given out",
            comparison(*operator, *value, "DON!! cards"),
            side_either(*player, "your", "your opponent's")
        )),
        MechanicCondition::GivenDon {
            player,
            operator,
            value,
        } => Some(format!(
            "{} on {} field",
            comparison(*operator, *value, "given DON!! cards"),
            side_either(*player, "your", "your opponent's")
        )),
        MechanicCondition::ActiveDon {
            player,
            operator,
            value,
        } => Some(format!(
            "{} in {} cost area",
            comparison(*operator, *value, "active DON!! cards"),
            side_either(*player, "your", "your opponent's")
        )),
        MechanicCondition::RestedDon {
            player,
            operator,
            value,
        } => Some(format!(
            "{} in {} cost area",
            comparison(*operator, *value, "rested DON!! cards"),
            side_either(*player, "your", "your opponent's")
        )),
        MechanicCondition::ZoneCount {
            player,
            zone,
            operator,
            value,
            ..
        } => Some(format!(
            "{} on {} side",
            comparison(*operator, *value, zone_noun(*zone)),
            side_either(*player, "your", "your opponent's")
        )),
        MechanicCondition::SelectorCount {
            player,
            selector,
            operator,
            value,
            ..
        } => {
            let whose = if *player == PlayerRefOrEither::Either {
                "either side".to_string()
            } else {
                format!("{} side", side_either(*player, "your", "your opponent's"))
            };
            Some(format!(
                "{} on {whose}",
                comparison(*operator, *value, &describe_selector(selector))
            ))
        }
        MechanicCondition::SelectorCostTotal {
            player,
            selector,
            operator,
            value,
        } => {
            let cmp = if *operator == CmpOp::Lte {
                "less"
            } else {
                "more"
            };
            Some(format!(
                "{} {} totalling {value} cost or {cmp}",
                side_either(*player, "your", "your opponent's"),
                describe_selector(selector)
            ))
        }
        MechanicCondition::EveryCharacterMatches { player, selector } => Some(format!(
            "every one of {} Characters to be {}",
            side_either(*player, "your", "your opponent's"),
            describe_selector(selector)
        )),
        MechanicCondition::SourcePlayedThisTurn {} => {
            Some("this card to have been played this turn".to_string())
        }
        MechanicCondition::SourceCurrentPower { operator, value } => {
            let cmp = if *operator == CmpOp::Lte {
                "less"
            } else {
                "more"
            };
            Some(format!("this card at {value} power or {cmp}"))
        }
        MechanicCondition::SourceCost { operator, value } => {
            let cmp = if *operator == CmpOp::Lte {
                "less"
            } else {
                "more"
            };
            Some(format!("this card at a cost of {value} or {cmp}"))
        }
        MechanicCondition::LeaderPower {
            player,
            operator,
            value,
        } => {
            let cmp = if *operator == CmpOp::Lte {
                "less"
            } else {
                "more"
            };
            Some(format!(
                "{} Leader at {value} power or {cmp}",
                side_either(*player, "your", "your opponent's")
            ))
        }
        MechanicCondition::LeaderBattledCharacter { player } => Some(format!(
            "{} Leader to have battled a Character this turn",
            side_either(*player, "your", "your opponent's")
        )),
        MechanicCondition::LifeVersus { player, operator } => {
            let cmp = if *operator == CmpOp::Lte {
                "below"
            } else {
                "above"
            };
            Some(format!(
                "{} Life at or {cmp} the other side's",
                side_either(*player, "your", "your opponent's")
            ))
        }
        MechanicCondition::CombinedLife { operator, value } => Some(comparison(
            *operator,
            *value,
            "Life cards between both players",
        )),
        MechanicCondition::EventActivatedThisTurn { min_base_cost, .. } => Some(format!(
            "an Event with a base cost of {min_base_cost} or more activated this turn"
        )),
        _ => None,
    }
}

pub fn condition_fixed_for_game(condition: &MechanicCondition) -> bool {
    match condition {
        MechanicCondition::LeaderHasType { .. }
        | MechanicCondition::LeaderHasName { .. }
        | MechanicCondition::LeaderHasAttribute { .. }
        | MechanicCondition::LeaderHasColor { .. }
        | MechanicCondition::LeaderTypeIncluding { .. }
        | MechanicCondition::LeaderMulticolored { .. } => true,
        MechanicCondition::AllOf { conditions } | MechanicCondition::AnyOf { conditions } => {
            conditions.iter().all(condition_fixed_for_game)
        }
        _ => false,
    }
}
