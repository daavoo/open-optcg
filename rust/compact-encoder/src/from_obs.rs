use crate::assets::CompactAssets;
use crate::compact::encode_compact_decision;
use crate::dominance::{
    is_aside_counter, is_debuff_for_a_decided_battle, is_doomed_attack, is_lethal_counter_pass,
    is_no_op_activation, is_redundant_modal_keyword_grant, is_spent_leader_override,
    is_wasted_counter,
};
use crate::observe::{
    ActiveBattleView, BoardCardView, HandCardView, LeaderView, LifeCardView, ObservationView,
    StageView, TimeLimitView,
};
use crate::types::{
    keyword_index, payoff_index, restriction_index, ActionCost, ActionSemantics, CompactEncoded,
    CompactFeatures, EffectDuration, EffectOption, ExtendedActionCost, RichLegalAction,
    SemanticDestination, GRANTABLE_KEYWORDS,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::history::record_history_from_events;
use open_optcg_engine::mechanic_dsl::{Keyword, PlayerId};
use open_optcg_engine::model::{
    BoardCard, CardInstance, GameState, MulliganDecision, Phase, PlayerState, PlayersPair,
    StageCard,
};
use open_optcg_engine::rng::RngState;
use serde_json::Value;

fn parse_pid(s: &str) -> PlayerId {
    if s == "p2" {
        PlayerId::P2
    } else {
        PlayerId::P1
    }
}

fn parse_phase(s: &str) -> Phase {
    match s {
        "mulligan" => Phase::Mulligan,
        "block" => Phase::Block,
        "counter" => Phase::Counter,
        "trigger" => Phase::Trigger,
        "finished" => Phase::Finished,
        _ => Phase::Main,
    }
}

fn parse_keyword(s: &str) -> Option<Keyword> {
    match s {
        "Blocker" => Some(Keyword::Blocker),
        "Rush" => Some(Keyword::Rush),
        "Rush: Character" => Some(Keyword::RushCharacter),
        "Banish" => Some(Keyword::Banish),
        "Unblockable" => Some(Keyword::Unblockable),
        "Double Attack" => Some(Keyword::DoubleAttack),
        _ => None,
    }
}

fn static_zone_str(s: &str) -> &'static str {
    match s {
        "hand" => "hand",
        "board" => "board",
        "trash" => "trash",
        "deck" => "deck",
        "life" => "life",
        "stage" => "stage",
        "leader" => "leader",
        "revealed" => "revealed",
        _ => "board",
    }
}

fn static_owner_str(s: &str) -> &'static str {
    match s {
        "opponent" => "opponent",
        "owner" => "owner",
        _ => "self",
    }
}

fn static_pos_str(s: &str) -> Option<&'static str> {
    match s {
        "top" => Some("top"),
        "bottom" => Some("bottom"),
        _ => None,
    }
}

fn parse_kw_flags(v: Option<&Value>) -> [bool; 6] {
    let mut flags = [false; 6];
    if let Some(arr) = v.and_then(Value::as_array) {
        for item in arr {
            if let Some(s) = item.as_str() {
                if let Some(idx) = GRANTABLE_KEYWORDS.iter().position(|&k| k == s) {
                    flags[idx] = true;
                }
            }
        }
    }
    flags
}

fn parse_payoffs(v: Option<&Value>) -> u32 {
    let mut mask = 0u32;
    if let Some(arr) = v.and_then(Value::as_array) {
        for item in arr {
            if let Some(s) = item.as_str() {
                if let Some(idx) = payoff_index(s) {
                    mask |= 1u32 << idx;
                }
            }
        }
    }
    mask
}

fn parse_action_cost(v: Option<&Value>) -> Option<ActionCost> {
    let obj = v?.as_object()?;
    let cost = ActionCost {
        returns_don: obj.get("returnsDon").and_then(Value::as_i64),
        trashes_from_hand: obj.get("trashesFromHand").and_then(Value::as_i64),
        rests_don: obj.get("restsDon").and_then(Value::as_i64),
    };
    if cost.is_empty() {
        None
    } else {
        Some(cost)
    }
}

fn parse_ramps(v: Option<&Value>) -> Option<(i64, i64)> {
    let obj = v?.as_object()?;
    Some((
        obj.get("active").and_then(Value::as_i64).unwrap_or(0),
        obj.get("rested").and_then(Value::as_i64).unwrap_or(0),
    ))
}

fn parse_semantics(v: Option<&Value>) -> Option<ActionSemantics> {
    let obj = v?.as_object()?;
    let mut keywords = 0u8;
    if let Some(arr) = obj.get("keywords").and_then(Value::as_array) {
        for item in arr {
            if let Some(idx) = item.as_str().and_then(keyword_index) {
                keywords |= 1u8 << idx;
            }
        }
    }
    let mut restrictions = 0u8;
    if let Some(arr) = obj.get("restrictions").and_then(Value::as_array) {
        for item in arr {
            if let Some(idx) = item.as_str().and_then(restriction_index) {
                restrictions |= 1u8 << idx;
            }
        }
    }
    let duration = obj.get("duration").and_then(Value::as_str).and_then(|s| match s {
        "battle" => Some(EffectDuration::Battle),
        "turn" => Some(EffectDuration::Turn),
        "multi-turn" => Some(EffectDuration::MultiTurn),
        "permanent" => Some(EffectDuration::Permanent),
        _ => None,
    });
    let don_gift = obj.get("donGift").and_then(Value::as_object).map(|g| {
        (
            g.get("count").and_then(Value::as_i64).unwrap_or(0),
            g.get("active").and_then(Value::as_bool).unwrap_or(false),
        )
    });
    let cost = obj.get("cost").and_then(Value::as_object).map(|c| ExtendedActionCost {
        returns_don: c.get("returnsDon").and_then(Value::as_i64).unwrap_or(0),
        rests_don: c.get("restsDon").and_then(Value::as_i64).unwrap_or(0),
        trashes_from_hand: c.get("trashesFromHand").and_then(Value::as_i64).unwrap_or(0),
        rests_cards: c.get("restsCards").and_then(Value::as_i64).unwrap_or(0),
        bounces_own: c.get("bouncesOwn").and_then(Value::as_i64).unwrap_or(0),
        takes_or_trashes_life: c
            .get("takesOrTrashesLife")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        mills_deck: c.get("millsDeck").and_then(Value::as_i64).unwrap_or(0),
    });
    let destination = obj
        .get("destination")
        .and_then(Value::as_object)
        .map(|d| SemanticDestination {
            zone: static_zone_str(d.get("zone").and_then(Value::as_str).unwrap_or("board")),
            player: static_owner_str(d.get("player").and_then(Value::as_str).unwrap_or("self")),
            position: d.get("position").and_then(Value::as_str).and_then(static_pos_str),
            face_up: d.get("faceUp").and_then(Value::as_bool),
        });
    let sem = ActionSemantics {
        source_instance_id: obj
            .get("sourceInstanceId")
            .and_then(Value::as_str)
            .map(str::to_string),
        target_instance_id: obj
            .get("targetInstanceId")
            .and_then(Value::as_str)
            .map(str::to_string),
        incoming_card_number: obj
            .get("incomingCardNumber")
            .and_then(Value::as_str)
            .map(str::to_string),
        payoffs: parse_payoffs(obj.get("payoff")),
        keywords,
        grants_attack_active: obj
            .get("grantsAttackActive")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        power_delta: obj.get("powerDelta").and_then(Value::as_i64),
        sets_base_power: obj
            .get("setsBasePower")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        cost_delta: obj.get("costDelta").and_then(Value::as_i64),
        duration,
        ramps: parse_ramps(obj.get("ramps")),
        don_gift,
        cost,
        denies_opponent_don: obj
            .get("deniesOpponentDon")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        deals_life_damage: obj
            .get("dealsLifeDamage")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        destination,
        restrictions,
        replacement_polarity: obj
            .get("replacementPolarity")
            .and_then(Value::as_i64)
            .unwrap_or(0) as i8,
        counter_protects_target: obj
            .get("counterProtectsTarget")
            .and_then(Value::as_i64)
            .unwrap_or(0) as i8,
        extra_turn: obj
            .get("extraTurn")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        redirects_attack: obj
            .get("redirectsAttack")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        plays_rested: obj
            .get("playsRested")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        inert: obj.get("inert").and_then(Value::as_bool).unwrap_or(false),
    };
    if sem.is_empty() {
        None
    } else {
        Some(sem)
    }
}

fn parse_effect_option(v: Option<&Value>) -> EffectOption {
    let Some(obj) = v.and_then(Value::as_object) else {
        return EffectOption::Other;
    };
    match obj.get("kind").and_then(Value::as_str).unwrap_or("other") {
        "skip" => EffectOption::Skip,
        "confirm" => {
            let choice = match obj.get("choice").and_then(Value::as_str) {
                Some("done") => "done",
                Some("activate") => "activate",
                _ => "apply",
            };
            EffectOption::Confirm { choice }
        }
        "cost" => EffectOption::Cost {
            cost: obj.get("cost").and_then(Value::as_i64).unwrap_or(0),
        },
        "position" => EffectOption::Position {
            position: if obj.get("position").and_then(Value::as_str) == Some("bottom") {
                "bottom"
            } else {
                "top"
            },
        },
        "resource" => EffectOption::Resource {
            resource: if obj.get("resource").and_then(Value::as_str) == Some("leader") {
                "leader"
            } else {
                "don"
            },
        },
        "don-return-count" => EffectOption::DonReturnCount {
            count: obj.get("count").and_then(Value::as_i64).unwrap_or(0),
        },
        "mode" => EffectOption::Mode {
            mode: obj
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        },
        "face-down" => EffectOption::FaceDown {
            owner: static_owner_str(obj.get("owner").and_then(Value::as_str).unwrap_or("opponent")),
            zone: "hand",
        },
        "card" => {
            let card = obj.get("card").and_then(Value::as_object);
            let via = obj.get("via").and_then(Value::as_object);
            EffectOption::Card {
                instance_id: card
                    .and_then(|c| c.get("instanceId"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                card_number: card
                    .and_then(|c| c.get("cardNumber"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                owner: static_owner_str(obj.get("owner").and_then(Value::as_str).unwrap_or("self")),
                zone: static_zone_str(obj.get("zone").and_then(Value::as_str).unwrap_or("board")),
                amount: obj.get("amount").and_then(Value::as_i64),
                current_power: obj.get("currentPower").and_then(Value::as_i64),
                rested: obj.get("rested").and_then(Value::as_bool),
                via_instance_id: via
                    .and_then(|c| c.get("instanceId"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                via_card_number: via
                    .and_then(|c| c.get("cardNumber"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
            }
        }
        "don-return" => {
            let pool = match obj.get("pool").and_then(Value::as_str) {
                Some("active") => "active",
                Some("rested") => "rested",
                _ => "attached",
            };
            EffectOption::DonReturn {
                pool,
                card_instance_id: obj
                    .get("card")
                    .and_then(|c| c.get("instanceId"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                available: obj.get("available").and_then(Value::as_i64).unwrap_or(0),
                remaining: obj.get("remaining").and_then(Value::as_i64).unwrap_or(0),
            }
        }
        "order" => EffectOption::Order {
            count: obj
                .get("cards")
                .and_then(Value::as_array)
                .map_or(0, Vec::len),
        },
        _ => EffectOption::Other,
    }
}

fn parse_don_gift(v: Option<&Value>) -> Option<(i64, &'static str)> {
    let obj = v?.as_object()?;
    let count = obj.get("count").and_then(Value::as_i64).unwrap_or(0);
    let from = match obj.get("from").and_then(Value::as_str) {
        Some("active") => "active",
        Some("cost-area") => "cost-area",
        _ => "rested",
    };
    Some((count, from))
}

fn parse_legal_action(v: &Value) -> RichLegalAction {
    let action_id = v
        .get("actionId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    match v.get("type").and_then(Value::as_str).unwrap_or("pass") {
        "mulligan-decision" => RichLegalAction::MulliganDecision {
            action_id,
            keep: v.get("decision").and_then(Value::as_str) == Some("keep"),
        },
        "play-card" => RichLegalAction::PlayCard {
            action_id,
            card_instance_id: v
                .get("cardInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            selects_nothing: v
                .get("selectsNothing")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            grants: v
                .get("grants")
                .and_then(|g| g.get("keyword"))
                .and_then(Value::as_str)
                .and_then(parse_keyword),
            don_gift: parse_don_gift(v.get("donGift")),
            cost: parse_action_cost(v.get("cost")),
            ramps: parse_ramps(v.get("ramps")),
            payoffs: parse_payoffs(v.get("payoff")),
            semantics: parse_semantics(v.get("semantics")),
        },
        "attach-don" => RichLegalAction::AttachDon {
            action_id,
            target_instance_id: v
                .get("targetInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        },
        "attack" => RichLegalAction::Attack {
            action_id,
            attacker_instance_id: v
                .get("attackerInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            target_instance_id: v
                .get("targetInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            attack_power: v.get("attackPower").and_then(Value::as_i64).unwrap_or(0),
            target_power: v.get("targetPower").and_then(Value::as_i64).unwrap_or(0),
            effective_target_power: v
                .get("effectiveTargetPower")
                .and_then(Value::as_i64)
                .unwrap_or_else(|| v.get("targetPower").and_then(Value::as_i64).unwrap_or(0)),
            counter_shortfall: v
                .get("counterShortfall")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            don_to_reach: v.get("donToReach").and_then(Value::as_i64),
            don_to_win_battle: v.get("donToWinBattle").and_then(Value::as_i64),
            unspent_active_don: v
                .get("unspentActiveDon")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            attacker_is_blocker: v
                .get("attackerIsBlocker")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            attacker_is_leader: v
                .get("attackerIsLeader")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            when_attacking_inert: v
                .get("whenAttackingInert")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        },
        "block" => RichLegalAction::Block {
            action_id,
            blocker_instance_id: v
                .get("blockerInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            semantics: parse_semantics(v.get("semantics")),
        },
        "counter" => RichLegalAction::Counter {
            action_id,
            card_instance_id: v
                .get("cardInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            counter_power: v.get("counterPower").and_then(Value::as_i64).unwrap_or(0),
            target_instance_id: v
                .get("targetInstanceId")
                .and_then(Value::as_str)
                .map(str::to_string),
            semantics: parse_semantics(v.get("semantics")),
        },
        "activate-counter-event" => RichLegalAction::ActivateCounterEvent {
            action_id,
            event_instance_id: v
                .get("eventInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            source_card_number: v
                .get("sourceCardNumber")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            counter_power: v.get("counterPower").and_then(Value::as_i64),
            semantics: parse_semantics(v.get("semantics")),
        },
        "activate-main" => RichLegalAction::ActivateMain {
            action_id,
            option_id: v
                .get("optionId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            source_card_number: v
                .get("sourceCardNumber")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            source_instance_id: v
                .get("sourceInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            target_instance_id: v
                .get("targetInstanceId")
                .and_then(Value::as_str)
                .map(str::to_string),
            amount: v.get("amount").and_then(Value::as_i64),
            position: v.get("position").and_then(Value::as_str).and_then(static_pos_str),
            selects_nothing: v
                .get("selectsNothing")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            changes_nothing: v
                .get("changesNothing")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            grants: v
                .get("grants")
                .and_then(|g| g.get("keyword"))
                .and_then(Value::as_str)
                .and_then(parse_keyword),
            don_gift: parse_don_gift(v.get("donGift")),
            cost: parse_action_cost(v.get("cost")),
            ramps: parse_ramps(v.get("ramps")),
            semantics: parse_semantics(v.get("semantics")),
        },
        "resolve-trigger" => RichLegalAction::ResolveTrigger {
            action_id,
            option_id: v
                .get("optionId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            source_card_number: v
                .get("sourceCardNumber")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            target_instance_id: v
                .get("targetInstanceId")
                .and_then(Value::as_str)
                .map(str::to_string),
            selects_nothing: v
                .get("selectsNothing")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            self_power_for_the_turn: v
                .get("selfPowerForTheTurn")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            ramps: parse_ramps(v.get("ramps")),
            semantics: parse_semantics(v.get("semantics")),
        },
        "resolve-effect" => RichLegalAction::ResolveEffect {
            action_id,
            option_id: v
                .get("optionId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            source_card_number: v
                .get("sourceCardNumber")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            option: parse_effect_option(v.get("option")),
            grants: v
                .get("grants")
                .and_then(|g| g.get("keyword"))
                .and_then(Value::as_str)
                .and_then(parse_keyword),
            don_gift: parse_don_gift(v.get("donGift")),
            destination: v.get("destination").and_then(Value::as_object).map(|d| {
                (
                    static_zone_str(d.get("zone").and_then(Value::as_str).unwrap_or("board")),
                    static_owner_str(d.get("player").and_then(Value::as_str).unwrap_or("self")),
                )
            }),
            modifies_power: v.get("modifiesPower").and_then(Value::as_object).map(|m| {
                (
                    m.get("amount").and_then(Value::as_i64).unwrap_or(0),
                    m.get("expiresThisTurn")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                )
            }),
            cost: parse_action_cost(v.get("cost")),
            payoffs: parse_payoffs(v.get("payoff")),
            ramps: parse_ramps(v.get("ramps")),
            semantics: parse_semantics(v.get("semantics")),
        },
        _ => RichLegalAction::Pass {
            action_id,
            unspent_active_don: v
                .get("unspentActiveDon")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            available_play_count: v
                .get("availablePlayCount")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            available_activation_count: v
                .get("availableActivationCount")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            eligible_attack_count: v
                .get("eligibleAttackCount")
                .and_then(Value::as_i64)
                .unwrap_or(0),
        },
    }
}

fn parse_leader_view(v: &Value, turn: u32) -> LeaderView {
    let mods = v
        .get("powerModifiers")
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or(&[]);
    let power_modifier_total: i64 = mods
        .iter()
        .filter_map(|m| m.get("amount").and_then(Value::as_i64))
        .sum();
    let has_lasting_modifier = mods.iter().any(|m| {
        m.get("expiresAtTurn")
            .and_then(Value::as_u64)
            .is_some_and(|e| e > turn as u64)
    });
    LeaderView {
        card_number: v
            .get("cardNumber")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        power: v.get("power").and_then(Value::as_i64).unwrap_or(0),
        base_power: v.get("basePower").and_then(Value::as_i64),
        current_power: v.get("currentPower").and_then(Value::as_i64).unwrap_or(0),
        attached_don: v
            .get("attachedDon")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        rested: v.get("rested").and_then(Value::as_bool).unwrap_or(false),
        power_modifier_total,
        has_lasting_modifier,
        leader_reaction_spent: v
            .get("leaderReactionSpent")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        dormant_ability: v.get("dormantAbility").is_some_and(|d| !d.is_null()),
        effective_keywords: parse_kw_flags(v.get("effectiveKeywords")),
        conditional_keywords: parse_kw_flags(v.get("conditionalKeywords")),
    }
}

fn parse_board_view(v: Option<&Value>, turn: u32) -> Vec<BoardCardView> {
    let Some(arr) = v.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .map(|bc| {
            let mods = bc
                .get("powerModifiers")
                .and_then(Value::as_array)
                .map(|a| a.as_slice())
                .unwrap_or(&[]);
            let power_modifier_total: i64 = mods
                .iter()
                .filter_map(|m| m.get("amount").and_then(Value::as_i64))
                .sum();
            let has_lasting_modifier = mods.iter().any(|m| {
                m.get("expiresAtTurn")
                    .and_then(Value::as_u64)
                    .is_some_and(|e| e > turn as u64)
            });
            BoardCardView {
                instance_id: bc
                    .get("instanceId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                card_number: bc
                    .get("cardNumber")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                cost: bc.get("cost").and_then(Value::as_i64).unwrap_or(0),
                current_cost: bc.get("currentCost").and_then(Value::as_i64).unwrap_or(0),
                current_power: bc.get("currentPower").and_then(Value::as_i64).unwrap_or(0),
                attached_don: bc
                    .get("attachedDon")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize,
                rested: bc.get("rested").and_then(Value::as_bool).unwrap_or(false),
                summoning_sick: bc
                    .get("summoningSick")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                played_turn: bc
                    .get("playedTurn")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as u32,
                cannot_attack_until_turn: bc
                    .get("cannotAttackUntilTurn")
                    .and_then(Value::as_u64)
                    .map(|t| t as u32),
                cannot_rest_until_turn: bc
                    .get("cannotRestUntilTurn")
                    .and_then(Value::as_u64)
                    .map(|t| t as u32),
                cannot_refresh_until_turn: bc
                    .get("cannotRefreshUntilTurn")
                    .and_then(Value::as_u64)
                    .map(|t| t as u32),
                negated: bc.get("negated").and_then(Value::as_bool).unwrap_or(false),
                power_modifier_total,
                has_lasting_modifier,
                dormant_ability: bc.get("dormantAbility").is_some_and(|d| !d.is_null()),
                effective_keywords: parse_kw_flags(bc.get("effectiveKeywords")),
                conditional_keywords: parse_kw_flags(bc.get("conditionalKeywords")),
            }
        })
        .collect()
}

fn parse_stage_view(v: Option<&Value>) -> Option<StageView> {
    let st = v?.as_object()?;
    Some(StageView {
        instance_id: st
            .get("instanceId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        card_number: st
            .get("cardNumber")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        rested: st.get("rested").and_then(Value::as_bool).unwrap_or(false),
        dormant_ability: st.get("dormantAbility").is_some_and(|d| !d.is_null()),
    })
}

fn parse_life_view(v: Option<&Value>) -> Vec<LifeCardView> {
    let Some(arr) = v.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .map(|l| {
            let face_up = l.get("faceUp").and_then(Value::as_bool).unwrap_or(false);
            LifeCardView {
                face_up,
                card_number: if face_up {
                    l.get("cardNumber").and_then(Value::as_str).map(str::to_string)
                } else {
                    None
                },
            }
        })
        .collect()
}

fn parse_trash_view(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| c.get("cardNumber").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn parse_observation_view(obs: &Value) -> ObservationView {
    let viewer = parse_pid(obs.get("viewer").and_then(Value::as_str).unwrap_or("p1"));
    let turn = obs.get("turn").and_then(Value::as_u64).unwrap_or(1) as u32;
    let turn_player = parse_pid(
        obs.get("turnPlayer")
            .and_then(Value::as_str)
            .unwrap_or("p1"),
    );
    let self_v = obs.get("self").unwrap_or(&Value::Null);
    let opp_v = obs.get("opponent").unwrap_or(&Value::Null);

    let self_hand = self_v
        .get("hand")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|c| HandCardView {
                    instance_id: c
                        .get("instanceId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    card_number: c
                        .get("cardNumber")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    cost: c.get("cost").and_then(Value::as_i64).unwrap_or(0),
                    current_cost: c.get("currentCost").and_then(Value::as_i64).unwrap_or(0),
                    counter: c.get("counter").and_then(Value::as_i64).unwrap_or(0),
                    current_counter: c.get("currentCounter").and_then(Value::as_i64).unwrap_or(0),
                })
                .collect()
        })
        .unwrap_or_default();

    let active_battle = obs
        .get("activeBattle")
        .and_then(Value::as_object)
        .map(|b| ActiveBattleView {
            attacker_instance_id: b
                .get("attackerInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            target_instance_id: b
                .get("targetInstanceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            attack_power: b.get("attackPower").and_then(Value::as_i64).unwrap_or(0),
            target_power: b.get("targetPower").and_then(Value::as_i64).unwrap_or(0),
            counter_power: b.get("counterPower").and_then(Value::as_i64).unwrap_or(0),
            counter_shortfall: b
                .get("counterShortfall")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            life_cost: b.get("lifeCost").and_then(Value::as_i64).unwrap_or(0),
        });

    let time_limit = obs.get("timeLimit").and_then(Value::as_object).map(|t| {
        TimeLimitView {
            called: t.get("called").and_then(Value::as_bool).unwrap_or(false),
            turns_left: t
                .get("turnsLeft")
                .and_then(Value::as_f64)
                .unwrap_or(0.0) as f32,
            called_on_turn: t
                .get("calledOnTurn")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
        }
    });

    ObservationView {
        viewer,
        turn,
        turn_player,
        self_hand,
        self_on_play_negated: self_v
            .get("onPlayNegated")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        self_deck_count: self_v
            .get("deckCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        self_life_count: self_v
            .get("lifeCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        self_life: parse_life_view(self_v.get("life")),
        self_active_don: self_v
            .get("activeDon")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        self_rested_don: self_v
            .get("restedDon")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        self_don_deck_count: self_v
            .get("donDeckCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        self_don_held_from_refresh: self_v
            .get("donHeldFromRefresh")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        self_don_rested_at_next_main: self_v
            .get("donRestedAtNextMain")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        self_extra_turns: self_v
            .get("extraTurns")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        self_installed_replacements: self_v
            .get("installedReplacements")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        self_trash: parse_trash_view(self_v.get("trash")),
        self_leader: parse_leader_view(self_v.get("leader").unwrap_or(&Value::Null), turn),
        self_board: parse_board_view(self_v.get("board"), turn),
        self_stage: parse_stage_view(self_v.get("stage")),
        own_deck_top: self_v
            .get("knowledge")
            .and_then(|k| k.get("ownDeckTop"))
            .and_then(|c| c.get("cardNumber"))
            .and_then(Value::as_str)
            .map(str::to_string),
        opp_deck_top: self_v
            .get("knowledge")
            .and_then(|k| k.get("opponentDeckTop"))
            .and_then(|c| c.get("cardNumber"))
            .and_then(Value::as_str)
            .map(str::to_string),

        opp_hand_count: opp_v
            .get("handCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        opp_on_play_negated: opp_v
            .get("onPlayNegated")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        opp_deck_count: opp_v
            .get("deckCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        opp_life_count: opp_v
            .get("lifeCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        opp_life: parse_life_view(opp_v.get("life")),
        opp_active_don: opp_v
            .get("activeDon")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        opp_rested_don: opp_v
            .get("restedDon")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        opp_don_deck_count: opp_v
            .get("donDeckCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize,
        opp_don_held_from_refresh: opp_v
            .get("donHeldFromRefresh")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        opp_don_rested_at_next_main: opp_v
            .get("donRestedAtNextMain")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        opp_extra_turns: opp_v
            .get("extraTurns")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        opp_installed_replacements: opp_v
            .get("installedReplacements")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        opp_trash: parse_trash_view(opp_v.get("trash")),
        opp_leader: parse_leader_view(opp_v.get("leader").unwrap_or(&Value::Null), turn),
        opp_board: parse_board_view(opp_v.get("board"), turn),
        opp_stage: parse_stage_view(opp_v.get("stage")),

        active_battle,
        time_limit,
    }
}

fn empty_player(leader: String) -> PlayerState {
    PlayerState {
        leader_card_number: leader,
        deck: Vec::new(),
        hand: Vec::new(),
        life: Vec::new(),
        board: Vec::new(),
        stage: None,
        trash: Vec::new(),
        don_deck: Vec::new(),
        active_don: Vec::new(),
        rested_don: Vec::new(),
        leader_attached_don: Vec::new(),
        leader_power_modifiers: Vec::new(),
        leader_rested: false,
        activate_don_at_end_of_turn: 0,
        play_discount: None,
        leader_base_powers: None,
        leader_unblockable_until_turn: None,
        leader_double_attack_until_turn: None,
        leader_blocker_until_turn: None,
        leader_banish_until_turn: None,
        leader_attacks_active_until_turn: None,
        end_of_turn_card_actions: None,
        end_of_turn_programs: None,
        end_of_turn_don_equalize: None,
        end_of_turn_life_from_deck: None,
        cannot_activate_don_by_character_until_turn: None,
        don_held_from_refresh: None,
        don_rested_at_next_main: None,
        leader_cannot_refresh_until_turn: None,
        deck_emptied_on_turn: None,
        leader_cannot_attack_until_turn: None,
        cannot_attack_leaders_until_turn: None,
        cannot_life_to_hand_until_turn: None,
        mulligan_decision: MulliganDecision::Keep,
        known_own_deck_top: None,
        known_opponent_deck_top: None,
        cannot_play_characters_until_turn: None,
        installed_replacements: None,
        cannot_play_characters_min_cost: None,
        leader_cannot_attack_characters_until_turn: None,
        leader_cannot_attack_characters_max_base_cost: None,
        cannot_draw_by_effect_until_turn: None,
        on_play_negated_until_turn: None,
        cannot_play_from_hand_until_turn: None,
        add_don_at_end_of_turn: None,
        extra_turns: None,
    }
}

fn minimal_state_from_obs(obs: &Value, obs_view: &ObservationView) -> GameState {
    let phase = parse_phase(obs.get("phase").and_then(Value::as_str).unwrap_or("main"));
    let active_player = parse_pid(
        obs.get("activePlayer")
            .and_then(Value::as_str)
            .unwrap_or("p1"),
    );
    let events = obs
        .get("publicEvents")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut history = Vec::new();
    record_history_from_events(&mut history, &events);

    let mut p1 = empty_player(String::new());
    let mut p2 = empty_player(String::new());
    let (self_p, opp_p) = if obs_view.viewer == PlayerId::P1 {
        (&mut p1, &mut p2)
    } else {
        (&mut p2, &mut p1)
    };
    self_p.leader_card_number = obs_view.self_leader.card_number.clone();
    opp_p.leader_card_number = obs_view.opp_leader.card_number.clone();
    self_p.stage = obs_view.self_stage.as_ref().map(|s| StageCard {
        instance_id: s.instance_id.clone(),
        card_number: s.card_number.clone(),
        face_up: None,
        rested: s.rested,
    });
    opp_p.stage = obs_view.opp_stage.as_ref().map(|s| StageCard {
        instance_id: s.instance_id.clone(),
        card_number: s.card_number.clone(),
        face_up: None,
        rested: s.rested,
    });
    let to_board_card = |c: &BoardCardView| BoardCard {
        instance_id: c.instance_id.clone(),
        card_number: c.card_number.clone(),
        face_up: None,
        rested: c.rested,
        played_turn: Some(c.played_turn),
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
    };
    self_p.board = obs_view.self_board.iter().map(to_board_card).collect();
    opp_p.board = obs_view.opp_board.iter().map(to_board_card).collect();
    let _ = CardInstance {
        instance_id: String::new(),
        card_number: String::new(),
        face_up: None,
    };

    GameState {
        pending_battle_damage: None,
        character_koed_on_turn: None,
        events_activated_on_turn: None,
        protocol_version: "1".to_string(),
        rules_version: String::new(),
        game_id: obs
            .get("gameId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        revision: obs.get("revision").and_then(Value::as_u64).unwrap_or(0) as u32,
        seed: String::new(),
        rng_state: RngState { value: 0 },
        turn: obs_view.turn,
        active_player,
        turn_player_id: obs_view.turn_player,
        phase,
        players: PlayersPair { p1, p2 },
        winner: None,
        result_reason: None,
        time_limit: None,
        recorded_shuffles: None,
        pending_effect: None,
        pending_continuations: None,
        pending_damage_reactions: None,
        start_of_turn_suspended: None,
        don_return: None,
        pending_effect_resume: None,
        active_attack: None,
        pending_trigger: None,
        negated_effects: None,
        hand_trashed_by_effect_on_turn: None,
        end_of_turn_don_activation: None,
        once_per_turn: Vec::new(),
        event_sequence: events.len() as u32,
        events,
        fast_events: false,
        history,
    }
}

pub fn pruned_actions_from_observation(
    obs: &Value,
    db: &CardDb,
    assets: &CompactAssets,
) -> Vec<usize> {
    let obs_view = parse_observation_view(obs);
    let state = minimal_state_from_obs(obs, &obs_view);
    let actions: Vec<RichLegalAction> = obs
        .get("legalActions")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().map(parse_legal_action).collect())
        .unwrap_or_default();
    let mut pruned = Vec::new();
    for (idx, a) in actions.iter().enumerate() {
        let is_pruned = is_aside_counter(a)
            || is_doomed_attack(a, &obs_view, db, assets)
            || is_wasted_counter(a, &actions, &obs_view)
            || is_lethal_counter_pass(a, &actions, &state, &obs_view, assets)
            || is_spent_leader_override(a, &state, &obs_view, assets)
            || is_debuff_for_a_decided_battle(a, &obs_view, db)
            || is_no_op_activation(a)
            || is_redundant_modal_keyword_grant(a, &obs_view);
        if is_pruned {
            pruned.push(idx);
        }
    }
    if pruned.len() == actions.len() {
        Vec::new()
    } else {
        pruned
    }
}

pub fn dominance_predicate_from_observation(
    predicate: &str,
    action: &Value,
    obs: &Value,
    db: &CardDb,
    assets: &CompactAssets,
) -> bool {
    let obs_view = parse_observation_view(obs);
    let state = minimal_state_from_obs(obs, &obs_view);
    let actions: Vec<RichLegalAction> = obs
        .get("legalActions")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().map(parse_legal_action).collect())
        .unwrap_or_default();
    let parsed = parse_legal_action(action);
    match predicate {
        "isDoomedAttack" => is_doomed_attack(&parsed, &obs_view, db, assets),
        "isWastedCounter" => is_wasted_counter(&parsed, &actions, &obs_view),
        "isLethalCounterPass" => {
            is_lethal_counter_pass(&parsed, &actions, &state, &obs_view, assets)
        }
        "isNoOpActivation" => is_no_op_activation(&parsed),
        "isDebuffForADecidedBattle" => is_debuff_for_a_decided_battle(&parsed, &obs_view, db),
        "isSpentLeaderOverride" => is_spent_leader_override(&parsed, &state, &obs_view, assets),
        "isRedundantModalKeywordGrant" => is_redundant_modal_keyword_grant(&parsed, &obs_view),
        _ => false,
    }
}

pub fn compact_decision_from_observation(
    obs: &Value,
    offered_json: &[Value],
    rows: Option<&FxHashMap<String, i32>>,
    own_deck: Option<&FxHashMap<String, i32>>,
    features: CompactFeatures,
    db: &CardDb,
    assets: &CompactAssets,
) -> CompactEncoded {
    let obs_view = parse_observation_view(obs);
    let state = minimal_state_from_obs(obs, &obs_view);
    let owned: Vec<RichLegalAction> = offered_json.iter().map(parse_legal_action).collect();
    let refs: Vec<&RichLegalAction> = owned.iter().collect();
    if let Some(custom_rows) = rows {
        let temp_assets = CompactAssets {
            compact_version: assets.compact_version,
            card_rows: custom_rows.clone(),
            leader_priors: assets.leader_priors.clone(),
            decks: FxHashMap::default(),
            training_deck_ids: Vec::new(),
            selectable_deck_ids: Vec::new(),
            dominance: crate::assets::DominanceSets {
                on_opponent_attack_cards: assets.dominance.on_opponent_attack_cards.clone(),
                leader_watcher_cards: assets.dominance.leader_watcher_cards.clone(),
                self_when_rested_cards: assets.dominance.self_when_rested_cards.clone(),
                damage_replacement_cards: assets.dominance.damage_replacement_cards.clone(),
                don_count_readers: crate::assets::DonCountReaders {
                    reactions: assets.dominance.don_count_readers.reactions.clone(),
                    ceilings: assets.dominance.don_count_readers.ceilings.clone(),
                    ramps: assets.dominance.don_count_readers.ramps.clone(),
                    opponent: assets.dominance.don_count_readers.opponent.clone(),
                },
            },
        };
        encode_compact_decision(&state, &obs_view, &refs, own_deck, db, &temp_assets, features)
    } else {
        encode_compact_decision(&state, &obs_view, &refs, own_deck, db, assets, features)
    }
}
