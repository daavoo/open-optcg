use crate::effect_semantics::{hidden_pick_position, parse_order_option, parse_order_split};
use crate::legal_meta::{
    counter_shortfall, locate, pending_defense_boost, rich_legal_actions,
};
use crate::types::{
    ActionCost, ActionSemantics, EffectDuration, EffectOption, RichLegalAction,
    GRANTABLE_KEYWORDS, PAYOFF_KINDS, RESTRICTION_TAGS,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::card_mechanics::once_key_of;
use open_optcg_engine::don::{active_don_owner, don_pool_size, DON_POOL_ACTIVE, DON_POOL_RESTED};
use open_optcg_engine::engine::could_attack_this_turn;
use open_optcg_engine::mechanic_dsl::{
    CardZone, Keyword, MechanicEffect, MechanicPendingChoice, MoveDestination, PlayerId,
};
use open_optcg_engine::model::{GameState, PendingEffect};
use open_optcg_engine::static_eval::{current_power, has_keyword, has_leader_keyword};
use serde_json::{json, Map, Value};

fn keyword_name(kw: Keyword) -> &'static str {
    match kw {
        Keyword::Blocker => "Blocker",
        Keyword::Rush => "Rush",
        Keyword::RushCharacter => "Rush: Character",
        Keyword::Banish => "Banish",
        Keyword::Unblockable => "Unblockable",
        Keyword::DoubleAttack => "Double Attack",
    }
}

fn action_cost_json(cost: &ActionCost) -> Value {
    let mut m = Map::new();
    if let Some(v) = cost.returns_don {
        m.insert("returnsDon".to_string(), json!(v));
    }
    if let Some(v) = cost.trashes_from_hand {
        m.insert("trashesFromHand".to_string(), json!(v));
    }
    if let Some(v) = cost.rests_don {
        m.insert("restsDon".to_string(), json!(v));
    }
    Value::Object(m)
}

fn payoffs_json(mask: u32) -> Value {
    let arr: Vec<Value> = PAYOFF_KINDS
        .iter()
        .enumerate()
        .filter(|(i, _)| (mask & (1u32 << i)) != 0)
        .map(|(_, s)| json!(s))
        .collect();
    Value::Array(arr)
}

fn semantics_json(sem: &ActionSemantics) -> Option<Value> {
    if sem.is_empty() {
        return None;
    }
    let mut m = Map::new();
    if let Some(ref s) = sem.source_instance_id {
        m.insert("sourceInstanceId".to_string(), json!(s));
    }
    if let Some(ref t) = sem.target_instance_id {
        m.insert("targetInstanceId".to_string(), json!(t));
    }
    if let Some(ref cn) = sem.incoming_card_number {
        m.insert("incomingCardNumber".to_string(), json!(cn));
    }
    if sem.payoffs != 0 {
        m.insert("payoff".to_string(), payoffs_json(sem.payoffs));
    }
    if sem.keywords != 0 {
        let kws: Vec<Value> = GRANTABLE_KEYWORDS
            .iter()
            .enumerate()
            .filter(|(i, _)| (sem.keywords & (1u8 << i)) != 0)
            .map(|(_, s)| json!(s))
            .collect();
        m.insert("keywords".to_string(), Value::Array(kws));
    }
    if sem.grants_attack_active {
        m.insert("grantsAttackActive".to_string(), json!(true));
    }
    if let Some(pd) = sem.power_delta {
        m.insert("powerDelta".to_string(), json!(pd));
    }
    if sem.sets_base_power {
        m.insert("setsBasePower".to_string(), json!(true));
    }
    if let Some(cd) = sem.cost_delta {
        m.insert("costDelta".to_string(), json!(cd));
    }
    if let Some(dur) = sem.duration {
        let ds = match dur {
            EffectDuration::Battle => "battle",
            EffectDuration::Turn => "turn",
            EffectDuration::MultiTurn => "multi-turn",
            EffectDuration::Permanent => "permanent",
        };
        m.insert("duration".to_string(), json!(ds));
    }
    if let Some((a, r)) = sem.ramps {
        m.insert("ramps".to_string(), json!({ "active": a, "rested": r }));
    }
    if let Some((count, active)) = sem.don_gift {
        let mut g = Map::new();
        g.insert("count".to_string(), json!(count));
        if active {
            g.insert("active".to_string(), json!(true));
        }
        m.insert("donGift".to_string(), Value::Object(g));
    }
    if let Some(ref c) = sem.cost {
        if !c.is_empty() {
            let mut cm = Map::new();
            if c.returns_don != 0 {
                cm.insert("returnsDon".to_string(), json!(c.returns_don));
            }
            if c.rests_don != 0 {
                cm.insert("restsDon".to_string(), json!(c.rests_don));
            }
            if c.trashes_from_hand != 0 {
                cm.insert("trashesFromHand".to_string(), json!(c.trashes_from_hand));
            }
            if c.rests_cards != 0 {
                cm.insert("restsCards".to_string(), json!(c.rests_cards));
            }
            if c.bounces_own != 0 {
                cm.insert("bouncesOwn".to_string(), json!(c.bounces_own));
            }
            if c.takes_or_trashes_life != 0 {
                cm.insert(
                    "takesOrTrashesLife".to_string(),
                    json!(c.takes_or_trashes_life),
                );
            }
            if c.mills_deck != 0 {
                cm.insert("millsDeck".to_string(), json!(c.mills_deck));
            }
            m.insert("cost".to_string(), Value::Object(cm));
        }
    }
    if sem.denies_opponent_don != 0 {
        m.insert(
            "deniesOpponentDon".to_string(),
            json!(sem.denies_opponent_don),
        );
    }
    if sem.deals_life_damage != 0 {
        m.insert("dealsLifeDamage".to_string(), json!(sem.deals_life_damage));
    }
    if let Some(ref d) = sem.destination {
        let mut dm = Map::new();
        dm.insert("zone".to_string(), json!(d.zone));
        dm.insert("player".to_string(), json!(d.player));
        if let Some(pos) = d.position {
            dm.insert("position".to_string(), json!(pos));
        }
        if let Some(fu) = d.face_up {
            dm.insert("faceUp".to_string(), json!(fu));
        }
        m.insert("destination".to_string(), Value::Object(dm));
    }
    if sem.restrictions != 0 {
        let rs: Vec<Value> = RESTRICTION_TAGS
            .iter()
            .enumerate()
            .filter(|(i, _)| (sem.restrictions & (1u8 << i)) != 0)
            .map(|(_, s)| json!(s))
            .collect();
        m.insert("restrictions".to_string(), Value::Array(rs));
    }
    if sem.replacement_polarity != 0 {
        m.insert(
            "replacementPolarity".to_string(),
            json!(sem.replacement_polarity),
        );
    }
    if sem.counter_protects_target != 0 {
        m.insert(
            "counterProtectsTarget".to_string(),
            json!(sem.counter_protects_target),
        );
    }
    if sem.extra_turn {
        m.insert("extraTurn".to_string(), json!(true));
    }
    if sem.redirects_attack {
        m.insert("redirectsAttack".to_string(), json!(true));
    }
    if sem.plays_rested {
        m.insert("playsRested".to_string(), json!(true));
    }
    if sem.inert {
        m.insert("inert".to_string(), json!(true));
    }
    Some(Value::Object(m))
}

fn known_card_ref(instance_id: &str, card_number: &str, db: &CardDb) -> Value {
    let def = db.require(card_number);
    json!({
        "instanceId": instance_id,
        "cardNumber": card_number,
        "name": def.name,
        "category": CardDb::category_str(def.category),
        "cost": def.cost,
        "power": def.power,
        "counter": def.counter,
    })
}

fn action_card_label(
    state: &GameState,
    player_id: PlayerId,
    instance_id: &str,
    include_attached_don: bool,
    db: &CardDb,
) -> String {
    let player = state.players.get(player_id);
    if instance_id == format!("{}-leader", player_id.as_str()) {
        let def = db.require(&player.leader_card_number);
        let pow = current_power(state, player_id, instance_id, include_attached_don, db);
        return format!("{} [{}] (Leader, {pow} power)", def.name, def.card_number);
    }
    let Some(card) = player.board.iter().find(|c| c.instance_id == instance_id) else {
        return instance_id.to_string();
    };
    let def = db.require(&card.card_number);
    let pow = current_power(state, player_id, instance_id, include_attached_don, db);
    let posture = if card.rested { "rested" } else { "active" };
    format!(
        "{} [{}] (Character, {pow} power, {posture})",
        def.name, def.card_number
    )
}

fn activation_summary(card_number: &str, markers: &[&str], db: &CardDb) -> String {
    let def = db.require(card_number);
    let clause = markers
        .iter()
        .find_map(|marker| db.clause_text(card_number, marker));
    let label = format!("Activate {} [{card_number}]", def.name);
    match clause {
        Some(c) => format!("{label}: {c}"),
        None => label,
    }
}

fn battle_forecast(attack_power: i64, defense_power: i64, stake: Option<&str>) -> String {
    let shortfall = counter_shortfall(attack_power, defense_power);
    if shortfall == 0 {
        format!("{attack_power} attack vs {defense_power} defense: attack fails, target survives and the defender spends nothing")
    } else {
        let stake_part = stake.map(|s| format!(" and {s}")).unwrap_or_default();
        format!("{attack_power} attack vs {defense_power} defense: target is hit{stake_part} unless {shortfall} more Counter power is added, from any number of cards")
    }
}

fn battle_stake(
    state: &GameState,
    defender_id: PlayerId,
    target_id: &str,
    attacker: Option<(PlayerId, &str)>,
    db: &CardDb,
) -> String {
    if target_id != format!("{}-leader", defender_id.as_str()) {
        return "the Character is K.O.'d".to_string();
    }
    let life = state.players.get(defender_id).life.len();
    if life == 0 {
        return "the attacker wins the game".to_string();
    }
    let (points, banish) = match attacker {
        Some((att_pid, att_id)) => {
            let is_leader = att_id == format!("{}-leader", att_pid.as_str());
            let (da, bn) = if is_leader {
                (
                    has_leader_keyword(state, att_pid, Keyword::DoubleAttack, db),
                    has_leader_keyword(state, att_pid, Keyword::Banish, db),
                )
            } else if let Some(card) = state
                .players
                .get(att_pid)
                .board
                .iter()
                .find(|c| c.instance_id == att_id)
            {
                (
                    has_keyword(state, att_pid, card, Keyword::DoubleAttack, db),
                    has_keyword(state, att_pid, card, Keyword::Banish, db),
                )
            } else {
                (false, false)
            };
            (if da { 2 } else { 1 }, bn)
        }
        None => (1, false),
    };
    let taken = points.min(life);
    let destination = if banish {
        "to their trash, without activating a [Trigger]"
    } else {
        "to their hand"
    };
    if taken > 1 {
        format!("the defender loses {taken} of their {life} Life cards {destination}")
    } else {
        let s = if life == 1 { "" } else { "s" };
        format!("the defender loses 1 of their {life} Life card{s} {destination}")
    }
}

fn unspent_don_note(active_don: i64, attack_power: i64, target_power: i64) -> String {
    if active_don == 0 {
        return String::new();
    }
    let rem = counter_shortfall(attack_power + active_don * 1000, target_power);
    format!(
        "; declaring now leaves {active_don} active DON!! unspent, and each one given to this attacker first raises the requirement by 1000, to {rem} if all {active_don} go here -- DON!! spread over other attackers raises theirs instead"
    )
}

fn end_turn_summary(
    active_don: i64,
    plays: i64,
    activations: i64,
    attacks: i64,
    connecting_attacks: i64,
) -> String {
    let mut unused = Vec::new();
    if active_don > 0 {
        unused.push(format!("{active_don} active DON!! (which expire unspent)"));
    }
    if plays > 0 {
        let s = if plays == 1 { "" } else { "s" };
        unused.push(format!("{plays} card{s} playable"));
    }
    if activations > 0 {
        let y = if activations == 1 { "y" } else { "ies" };
        // Match TS pass.ts exact wording: `ability${activations === 1 ? "" : "s"}`
        let _ = y;
        let s = if activations == 1 { "" } else { "s" };
        unused.push(format!("{activations} ability{s} activatable"));
    }
    if attacks > 0 {
        let s = if attacks == 1 { "" } else { "s" };
        let conn = if connecting_attacks > 0 {
            let bs = if connecting_attacks == 1 { "s" } else { "" };
            format!(", {connecting_attacks} of which beat{bs} its target as the board stands")
        } else {
            String::new()
        };
        unused.push(format!("{attacks} attack{s} declarable{conn}"));
    }
    if unused.is_empty() {
        "End turn (nothing left to do)".to_string()
    } else {
        format!("End turn, giving up {}", unused.join(", "))
    }
}

fn describe_move_destination(dest: &MoveDestination) -> String {
    let pile = match dest.zone {
        CardZone::Life => "Life cards",
        CardZone::Deck => "deck",
        CardZone::Hand => "hand",
        CardZone::Trash => "trash",
        CardZone::Board => "board",
        CardZone::Stage => "stage",
    };
    let owned = match dest.player {
        open_optcg_engine::mechanic_dsl::PlayerRefOrOwner::Self_ => format!("your {pile}"),
        open_optcg_engine::mechanic_dsl::PlayerRefOrOwner::Opponent => format!("their {pile}"),
        open_optcg_engine::mechanic_dsl::PlayerRefOrOwner::Owner => format!("the {pile}"),
    };
    let end = match dest.position {
        Some(open_optcg_engine::mechanic_dsl::ZonePosition::Top) => "the top of ",
        Some(open_optcg_engine::mechanic_dsl::ZonePosition::Bottom) => "the bottom of ",
        _ => "",
    };
    format!("{end}{owned}")
}

fn order_summary(names: &[String], primary: Option<&str>, alternate: Option<&str>, at_primary: usize) -> String {
    let listed = names.join(", ");
    let in_order = if names.len() > 1 { ", in that order" } else { "" };
    let Some(prim) = primary else {
        return format!("Place {listed} at the bottom of your deck{in_order}");
    };
    match alternate {
        Some(alt) if at_primary < names.len() => format!("Place {listed} at {alt}{in_order}"),
        _ => format!("Place {listed} at {prim}{in_order}"),
    }
}

fn offers_optional_json(node: &Value, depth: usize) -> bool {
    if depth > 64 {
        return false;
    }
    match node {
        Value::Object(map) => {
            if map.get("kind").and_then(Value::as_str) == Some("optional") {
                return true;
            }
            map.values().any(|v| offers_optional_json(v, depth + 1))
        }
        Value::Array(arr) => arr.iter().any(|v| offers_optional_json(v, depth + 1)),
        _ => false,
    }
}

fn first_optional_effect_json(node: &Value, depth: usize) -> Option<&Value> {
    if depth > 64 {
        return None;
    }
    match node {
        Value::Object(map) => {
            if map.get("kind").and_then(Value::as_str) == Some("optional") {
                return map.get("effect");
            }
            for v in map.values() {
                if let Some(found) = first_optional_effect_json(v, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => {
            for v in arr {
                if let Some(found) = first_optional_effect_json(v, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn optional_clause_marker(card_number: &str, db: &CardDb) -> Option<&'static str> {
    let mut found: Vec<&'static str> = Vec::new();
    let check = |marker: &'static str, opt: Option<Value>, found: &mut Vec<&'static str>| {
        if let Some(v) = opt {
            if offers_optional_json(&v, 0) && !found.contains(&marker) {
                found.push(marker);
            }
        }
    };
    check("[On Play]", db.on_play.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[On Block]", db.on_block.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[On K.O.]", db.on_ko.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[End of Your Turn]", db.on_end_of_your_turn.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[Activate: Main]", db.activate_main.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[When Attacking]", db.when_attacking.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[Main]", db.event_main.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[Counter]", db.counter_event.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[Trigger]", db.trigger.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    check("[On Your Opponent's Attack]", db.on_opponent_attack.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut found);
    if found.len() != 1 {
        return None;
    }
    let marker = found[0];
    if marker == "[On Your Opponent's Attack]" {
        if let Some(def) = db.get(card_number) {
            if def.rules.clauses.iter().any(|c| c == "[On Opponent's Attack]") {
                return Some("[On Opponent's Attack]");
            }
        }
    }
    Some(marker)
}

fn is_clause_opening_optional(card_number: &str, effect: &MechanicEffect, db: &CardDb) -> bool {
    let target = match serde_json::to_value(effect) {
        Ok(v) => v,
        Err(_) => return true,
    };
    let mut openings: Vec<Value> = Vec::new();
    let collect = |opt: Option<Value>, openings: &mut Vec<Value>| {
        if let Some(v) = opt {
            if let Some(first) = first_optional_effect_json(&v, 0) {
                openings.push(first.clone());
            }
        }
    };
    collect(db.on_play.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.on_block.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.on_ko.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.on_end_of_your_turn.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.activate_main.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.when_attacking.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.event_main.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.counter_event.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.trigger.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    collect(db.on_opponent_attack.get(card_number).and_then(|p| serde_json::to_value(p).ok()), &mut openings);
    if openings.is_empty() {
        return true;
    }
    openings.iter().any(|o| o == &target)
}

fn describe_optional_step(effect: &MechanicEffect) -> Option<String> {
    let MechanicEffect::Select {
        count,
        selector,
        bind,
        effect: inner,
        ..
    } = effect
    else {
        return None;
    };
    if *count != open_optcg_engine::mechanic_dsl::CountOrAll::Count(1) {
        return None;
    }
    let MechanicEffect::Move { binding, to, .. } = inner.as_ref() else {
        return None;
    };
    if binding != bind {
        return None;
    }
    // Check no extra filter keys on selector beyond player, zone, position.
    let sel_val = serde_json::to_value(selector).ok()?;
    if let Value::Object(map) = sel_val {
        if map
            .keys()
            .any(|k| k != "player" && k != "zone" && k != "position")
        {
            return None;
        }
    }
    let zone = match &selector.zone {
        Some(open_optcg_engine::mechanic_dsl::OneOrManyZones::One(CardZone::Deck)) => "deck",
        Some(open_optcg_engine::mechanic_dsl::OneOrManyZones::One(CardZone::Life)) => "life",
        _ => return None,
    };
    let pos = match selector.position {
        Some(open_optcg_engine::mechanic_dsl::ZonePosition::Top) => "top",
        Some(open_optcg_engine::mechanic_dsl::ZonePosition::Bottom) => "bottom",
        _ => return None,
    };
    let whose = match selector.player {
        Some(open_optcg_engine::mechanic_dsl::PlayerRefOrEither::Self_) => "your",
        Some(open_optcg_engine::mechanic_dsl::PlayerRefOrEither::Opponent) => "their",
        _ => return None,
    };
    let pile = if zone == "life" { "Life cards" } else { "deck" };
    let taken = format!("the {pos} card of {whose} {pile}");
    if to.zone == CardZone::Trash {
        Some(format!("trash {taken}"))
    } else {
        Some(format!("add {taken} to {}", describe_move_destination(to)))
    }
}

fn optional_effect_summary(
    card_number: &str,
    optional: Option<&MechanicEffect>,
    db: &CardDb,
) -> String {
    let card = format!("{} [{card_number}]", db.require(card_number).name);
    if once_key_of(optional).is_some() {
        return format!("Apply {card}'s optional effect");
    }
    let marker = optional_clause_marker(card_number, db);
    if let Some(eff) = optional {
        if !is_clause_opening_optional(card_number, eff, db) {
            let clause = match marker {
                Some(m) => format!("{card} {m}"),
                None => card.clone(),
            };
            let step = describe_optional_step(eff)
                .unwrap_or_else(|| "apply the next step".to_string());
            return format!("Continue {clause}: {step}");
        }
    }
    let Some(m) = marker else {
        return format!("Apply {card}'s optional effect");
    };
    if let Some(clause) = db.clause_text(card_number, m) {
        return format!("Activate {card}: {clause}");
    }
    if let Some(cost) = db
        .require(card_number)
        .rules
        .clause_summaries
        .get(m)
        .and_then(|s| s.cost.as_deref())
    {
        return format!("Activate {card} {m}: {cost}");
    }
    format!("Activate {card} {m}")
}

fn describe_card_option(state: &GameState, instance_id: &str, db: &CardDb) -> String {
    if let Some((zone, pos)) = hidden_pick_position(state, instance_id) {
        let owner = [PlayerId::P1, PlayerId::P2]
            .into_iter()
            .find(|&pid| {
                let p = state.players.get(pid);
                if zone == "deck" {
                    p.deck.iter().any(|c| c.instance_id == instance_id)
                } else {
                    p.life
                        .iter()
                        .any(|c| c.instance_id == instance_id && c.face_up != Some(true))
                }
            });
        let pending_pid = state.pending_effect.as_ref().map(|p| p.player_id());
        let whose = if owner.is_some() && owner == pending_pid {
            "your"
        } else {
            "your opponent's"
        };
        if zone == "deck" {
            return format!("the {} card of {whose} deck", pos.unwrap_or("top"));
        }
        return match pos {
            Some(p) => format!("{whose} {p} Life card"),
            None => format!("one of {whose} face-down Life cards"),
        };
    }
    if let Some(loc) = locate(state, instance_id) {
        return db.require(&loc.card.card_number).name.clone();
    }
    if let Some(don_owner) = active_don_owner(state, instance_id) {
        return format!("1 active DON!! of {}", don_owner.as_str());
    }
    instance_id.to_string()
}

fn effect_option_to_json(
    state: &GameState,
    deciding_pid: PlayerId,
    option_id: &str,
    opt: &EffectOption,
    db: &CardDb,
) -> Value {
    match opt {
        EffectOption::Skip => json!({ "kind": "skip" }),
        EffectOption::Confirm { choice } => json!({ "kind": "confirm", "choice": choice }),
        EffectOption::Cost { cost } => json!({ "kind": "cost", "cost": cost }),
        EffectOption::Position { position } => json!({ "kind": "position", "position": position }),
        EffectOption::Resource { resource } => json!({ "kind": "resource", "resource": resource }),
        EffectOption::DonReturnCount { count } => {
            json!({ "kind": "don-return-count", "count": count })
        }
        EffectOption::Mode { mode } => json!({ "kind": "mode", "mode": mode }),
        EffectOption::FaceDown { owner, zone } => {
            let (position, of) = match state.pending_effect.as_ref() {
                Some(PendingEffect::MechanicChoice { choice, .. }) => match choice.as_ref() {
                    MechanicPendingChoice::BlindHandPick { instance_ids, .. } => {
                        let pos = option_id
                            .rsplit(':')
                            .next()
                            .and_then(|s| s.parse::<usize>().ok())
                            .unwrap_or(0);
                        (pos, instance_ids.len())
                    }
                    _ => (0, 0),
                },
                _ => (0, 0),
            };
            json!({
                "kind": "face-down",
                "owner": owner,
                "zone": zone,
                "position": position,
                "of": of,
            })
        }
        EffectOption::Card {
            instance_id,
            card_number,
            owner,
            zone,
            amount,
            current_power,
            rested,
            via_instance_id,
            via_card_number,
        } => {
            let _ = deciding_pid;
            let mut m = Map::new();
            m.insert("kind".to_string(), json!("card"));
            m.insert("owner".to_string(), json!(owner));
            m.insert("zone".to_string(), json!(zone));
            m.insert("card".to_string(), known_card_ref(instance_id, card_number, db));
            if let Some(r) = rested {
                m.insert("rested".to_string(), json!(r));
            }
            if let Some(cp) = current_power {
                m.insert("currentPower".to_string(), json!(cp));
            }
            if let (Some(vid), Some(vcn)) = (via_instance_id, via_card_number) {
                m.insert("via".to_string(), known_card_ref(vid, vcn, db));
            }
            if let Some(a) = amount {
                m.insert("amount".to_string(), json!(a));
            }
            Value::Object(m)
        }
        EffectOption::DonReturn {
            pool,
            card_instance_id,
            available,
            remaining,
        } => {
            let mut m = Map::new();
            m.insert("kind".to_string(), json!("don-return"));
            m.insert("pool".to_string(), json!(pool));
            if let Some(cid) = card_instance_id {
                if let Some(loc) = locate(state, cid) {
                    m.insert(
                        "card".to_string(),
                        known_card_ref(&loc.card.instance_id, &loc.card.card_number, db),
                    );
                }
            }
            m.insert("available".to_string(), json!(available));
            m.insert("remaining".to_string(), json!(remaining));
            Value::Object(m)
        }
        EffectOption::Order { .. } => {
            let mut m = Map::new();
            m.insert("kind".to_string(), json!("order"));
            let mut cards = Vec::new();
            if let Some(PendingEffect::MechanicChoice { choice, .. }) = state.pending_effect.as_ref()
            {
                if let MechanicPendingChoice::OrderToBottom {
                    instance_ids,
                    to,
                    alternate,
                    ..
                } = choice.as_ref()
                {
                    if let Some(order) = parse_order_option(option_id, instance_ids.len()) {
                        for idx in order {
                            if let Some(id) = instance_ids.get(idx) {
                                if let Some(loc) = locate(state, id) {
                                    cards.push(known_card_ref(
                                        &loc.card.instance_id,
                                        &loc.card.card_number,
                                        db,
                                    ));
                                }
                            }
                        }
                    }
                    let is_default_bottom = to.zone == CardZone::Deck
                        && matches!(
                            to.position,
                            Some(open_optcg_engine::mechanic_dsl::ZonePosition::Bottom)
                        )
                        && alternate.is_none();
                    if !is_default_bottom {
                        m.insert("destination".to_string(), json!(describe_move_destination(to)));
                    }
                    if let Some(alt) = alternate {
                        m.insert("alternate".to_string(), json!(describe_move_destination(alt)));
                    }
                }
            }
            m.insert("cards".to_string(), Value::Array(cards));
            Value::Object(m)
        }
        EffectOption::Other => json!({ "kind": "other" }),
    }
}

fn effect_option_card_number(state: &GameState, option_id: &str) -> Option<String> {
    let raw_id = option_id.rsplit(':').next().unwrap_or(option_id);
    if hidden_pick_position(state, raw_id).is_some() {
        return None;
    }
    locate(state, raw_id).map(|loc| loc.card.card_number)
}

fn effect_option_summary(
    state: &GameState,
    pending: &PendingEffect,
    option_id: &str,
    db: &CardDb,
) -> String {
    match pending {
        PendingEffect::ReturnDon {
            player_id,
            origins,
            on_field_at_payment,
            ..
        } => {
            let pool = option_id.strip_prefix("return-don:").unwrap_or(option_id);
            let remaining = origins.len();
            let ordinal = if remaining > 1 {
                format!(" ({remaining} left)")
            } else {
                String::new()
            };
            let held = don_pool_size(state, *player_id, pool, on_field_at_payment.as_deref());
            let available = held + origins.iter().filter(|o| o.as_str() == pool).count();
            if pool == DON_POOL_ACTIVE || pool == DON_POOL_RESTED {
                let posture = if pool == DON_POOL_ACTIVE {
                    "an active"
                } else {
                    "a rested"
                };
                format!("Return {posture} DON!! ({available} there){ordinal}")
            } else {
                let name = describe_card_option(state, pool, db);
                format!("Return a DON!! given to {name} ({available} given){ordinal}")
            }
        }
        PendingEffect::CharacterAreaReplacement { card, .. } => {
            let target = describe_card_option(state, option_id, db);
            let incoming = &db.require(&card.card_number).name;
            format!("Trash {target} to make room for {incoming}")
        }
        PendingEffect::DamageReplacement { .. } => {
            if option_id == "skip" {
                "Take the damage".to_string()
            } else {
                let raw = option_id
                    .strip_prefix("replace:")
                    .or_else(|| option_id.strip_prefix("trash:"))
                    .unwrap_or(option_id);
                let name = describe_card_option(state, raw, db);
                format!("Trash {name} instead of taking the damage")
            }
        }
        PendingEffect::BattleKoReplacement {
            mechanic_options, ..
        } => {
            if option_id == "skip" {
                "Let the Character be K.O.'d".to_string()
            } else {
                mechanic_options
                    .as_deref()
                    .unwrap_or(&[])
                    .iter()
                    .find(|o| o.option_id == option_id)
                    .map(|o| o.summary.clone())
                    .unwrap_or_else(|| option_id.to_string())
            }
        }
        PendingEffect::ReplacementChoice {
            player_id,
            target_instance_id,
            source_card_number,
            options,
            ..
        } => {
            if option_id == "skip" {
                let cn = state
                    .players
                    .get(*player_id)
                    .board
                    .iter()
                    .find(|c| c.instance_id == *target_instance_id)
                    .map(|c| c.card_number.as_str())
                    .unwrap_or(source_card_number.as_str());
                format!("Allow {} to be K.O.'d", db.require(cn).name)
            } else {
                options
                    .iter()
                    .find(|o| o.option_id == option_id)
                    .map(|o| o.summary.clone())
                    .unwrap_or_else(|| option_id.to_string())
            }
        }
        PendingEffect::MechanicChoice {
            player_id,
            source_card_number,
            choice,
            ..
        } => match choice.as_ref() {
            MechanicPendingChoice::OrderToBottom {
                instance_ids,
                to,
                alternate,
                ..
            } => {
                let order = parse_order_option(option_id, instance_ids.len()).unwrap_or_default();
                let names: Vec<String> = order
                    .iter()
                    .filter_map(|&idx| instance_ids.get(idx))
                    .map(|id| describe_card_option(state, id, db))
                    .collect();
                match alternate {
                    None => {
                        let is_default_bottom = to.zone == CardZone::Deck
                            && matches!(
                                to.position,
                                Some(open_optcg_engine::mechanic_dsl::ZonePosition::Bottom)
                            );
                        let prim = if is_default_bottom {
                            None
                        } else {
                            Some(describe_move_destination(to))
                        };
                        order_summary(&names, prim.as_deref(), None, names.len())
                    }
                    Some(alt) => {
                        let prim = describe_move_destination(to);
                        let alt_s = describe_move_destination(alt);
                        let at_primary =
                            parse_order_split(option_id, names.len()).unwrap_or(names.len());
                        order_summary(&names, Some(&prim), Some(&alt_s), at_primary)
                    }
                }
            }
            MechanicPendingChoice::BlindHandPick {
                instance_ids,
                target_player_id,
                ..
            } => {
                let idx = option_id
                    .rsplit(':')
                    .next()
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(0);
                let whose = if target_player_id == player_id {
                    "your"
                } else {
                    "your opponent's"
                };
                format!(
                    "Choose face-down card {} of {} from {whose} hand",
                    idx + 1,
                    instance_ids.len()
                )
            }
            MechanicPendingChoice::Choice { branches, .. } => branches
                .iter()
                .find(|b| b.id == option_id)
                .map(|b| b.label.clone())
                .unwrap_or_else(|| option_id.to_string()),
            MechanicPendingChoice::AreaReplacement { card, .. } => {
                let target = describe_card_option(state, option_id, db);
                let incoming = &db.require(&card.card_number).name;
                format!("Trash {target} to make room for {incoming}")
            }
            MechanicPendingChoice::RestOpponentCards { .. } => {
                if option_id == "skip" {
                    "Rest no more cards".to_string()
                } else if option_id == "don" {
                    "Rest 1 opponent DON!!".to_string()
                } else {
                    format!("Rest {}", describe_card_option(state, option_id, db))
                }
            }
            MechanicPendingChoice::ReturnDonChoice { .. } => {
                let n = option_id.strip_prefix("return:").unwrap_or(option_id);
                format!("Return {n} DON!! to your DON!! deck")
            }
            MechanicPendingChoice::OrderReactions { reactions, .. } => {
                let inst_id = option_id.strip_prefix("reaction:").unwrap_or(option_id);
                if let Some(r) = reactions
                    .iter()
                    .find(|r| r.context.source.instance_id == inst_id)
                {
                    let cn = &r.context.source.card_number;
                    format!("Resolve {} [{cn}]'s effect first", db.require(cn).name)
                } else {
                    format!("Resolve {inst_id}'s effect first")
                }
            }
            MechanicPendingChoice::GiveRestedDon {
                player_id: choice_pid,
                eligible_instance_ids,
                count,
                from,
                either_owner,
                ..
            } => {
                if option_id == "skip" {
                    "Give no DON!!".to_string()
                } else {
                    let (recipient, gift_count) = open_optcg_engine::mechanic_choices::parse_gift_option(
                        state,
                        *choice_pid,
                        eligible_instance_ids,
                        *either_owner,
                        from.as_deref(),
                        *count,
                        option_id,
                    )
                    .unwrap_or_else(|| (option_id.to_string(), 1));
                    let posture = if from.as_deref() == Some("active") {
                        "active"
                    } else {
                        "rested"
                    };
                    let name = describe_card_option(state, &recipient, db);
                    format!("Give {gift_count} {posture} DON!! to {name}")
                }
            }
            other => {
                if option_id == "apply" {
                    let opt_eff = match other {
                        MechanicPendingChoice::Optional { effect, .. } => Some(effect.as_ref()),
                        _ => None,
                    };
                    return optional_effect_summary(source_card_number, opt_eff, db);
                }
                if option_id == "skip" {
                    if let MechanicPendingChoice::Optional { effect, .. } = other {
                        if once_key_of(Some(effect)).is_none()
                            && !is_clause_opening_optional(source_card_number, effect, db)
                        {
                            return format!(
                                "Skip this step of {} [{source_card_number}]'s effect",
                                db.require(source_card_number).name
                            );
                        }
                    }
                    return format!(
                        "Don't apply {} [{source_card_number}]'s effect",
                        db.require(source_card_number).name
                    );
                }
                if option_id == "done" {
                    return "Choose no more cards".to_string();
                }
                if let MechanicPendingChoice::Cards { effect, .. } = other {
                    if let MechanicEffect::ModifyPower {
                        amount,
                        expires_after_turns,
                        ..
                    } = effect.as_ref()
                    {
                        if *amount < 0
                            && *expires_after_turns == 0
                            && state.turn_player_id != *player_id
                        {
                            let turn_p = state.turn_player_id;
                            let on_turn_side = option_id == format!("{}-leader", turn_p.as_str())
                                || state
                                    .players
                                    .get(turn_p)
                                    .board
                                    .iter()
                                    .any(|c| c.instance_id == option_id);
                            if on_turn_side {
                                let timing =
                                    if could_attack_this_turn(state, turn_p, option_id, db) {
                                        "; it can still attack this turn"
                                    } else {
                                        "; it cannot attack this turn"
                                    };
                                let label = action_card_label(state, turn_p, option_id, true, db);
                                return format!("Choose the opponent's {label}{timing}");
                            }
                        }
                    }
                }
                format!("Choose {}", describe_card_option(state, option_id, db))
            }
        },
    }
}

pub fn legal_actions_protocol(
    state: &mut GameState,
    player_id: PlayerId,
    db: &CardDb,
) -> Vec<Value> {
    let rich = rich_legal_actions(state, player_id, db);
    if rich.is_empty() {
        return Vec::new();
    }

    // Precompute counter-step aggregates once for accurate outcome summaries.
    let counter_ctx = if state.phase == open_optcg_engine::model::Phase::Counter
        && state.pending_effect.is_none()
    {
        let (def_pid, target_id, ctr_pow) = match state.active_attack.as_ref() {
            Some(a) => (a.defender_player_id, Some(a.target_instance_id.as_str()), a.counter_power),
            None => (player_id, None, 0),
        };
        let attack_power = open_optcg_engine::battle::battle_attack_power(state, db);
        let defense_power = match target_id {
            Some(tid) => {
                let on_field = tid == format!("{}-leader", def_pid.as_str())
                    || state
                        .players
                        .get(def_pid)
                        .board
                        .iter()
                        .any(|c| c.instance_id == tid);
                (if on_field {
                    current_power(state, def_pid, tid, false, db)
                } else {
                    0
                }) + ctr_pow
            }
            None => 0,
        };
        let available: i64 = rich
            .iter()
            .map(|a| match a {
                RichLegalAction::Counter {
                    counter_power,
                    target_instance_id: None,
                    ..
                } => *counter_power,
                RichLegalAction::ActivateCounterEvent {
                    counter_power: Some(cp),
                    ..
                } => *cp,
                _ => 0,
            })
            .sum();
        Some((attack_power, defense_power, available))
    } else {
        None
    };

    let counter_outcome = |added: i64| -> String {
        let Some((attack_power, defense_power, available)) = counter_ctx else {
            return String::new();
        };
        let projected = defense_power + added;
        let remaining = counter_shortfall(attack_power, projected);
        let result = if remaining == 0 {
            "attack is stopped".to_string()
        } else if available - added >= remaining {
            format!("still hit; {remaining} more Counter power from other cards in hand stops it")
        } else {
            format!("still hit; {remaining} more Counter power needed and the hand cannot reach it")
        };
        format!("defense becomes {projected} vs {attack_power} attack: {result}")
    };

    let connecting_attacks = rich
        .iter()
        .filter(|a| matches!(a, RichLegalAction::Attack { counter_shortfall, .. } if *counter_shortfall > 0))
        .count() as i64;

    let mut out = Vec::with_capacity(rich.len());
    for action in &rich {
        let obj = match action {
            RichLegalAction::MulliganDecision { action_id, keep } => {
                let decision = if *keep { "keep" } else { "mulligan" };
                let summary = if *keep {
                    "Keep opening hand"
                } else {
                    "Mulligan hand"
                };
                json!({
                    "actionId": action_id,
                    "type": "mulligan-decision",
                    "decision": decision,
                    "summary": summary,
                })
            }
            RichLegalAction::PlayCard {
                action_id,
                card_instance_id,
                selects_nothing,
                grants,
                don_gift,
                cost,
                ramps,
                payoffs,
                semantics,
            } => {
                let card_num = state
                    .players
                    .get(player_id)
                    .hand
                    .iter()
                    .find(|c| c.instance_id == *card_instance_id)
                    .map(|c| c.card_number.as_str())
                    .unwrap_or("");
                let def = db.require(card_num);
                let play_cost = open_optcg_engine::static_eval::play_cost_from_hand(
                    state,
                    player_id,
                    card_num,
                    def.cost.unwrap_or(0),
                    db,
                );
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("play-card"));
                m.insert("cardInstanceId".to_string(), json!(card_instance_id));
                if *selects_nothing {
                    m.insert("selectsNothing".to_string(), json!(true));
                }
                if let Some(kw) = grants {
                    let expires = db
                        .on_play
                        .get(card_num)
                        .and_then(crate::action_costs::program_keyword_grant)
                        .or_else(|| {
                            db.activate_main
                                .get(card_num)
                                .and_then(|a| crate::action_costs::program_keyword_grant(&a.program))
                        })
                        .is_none_or(|(_, exp)| exp);
                    m.insert(
                        "grants".to_string(),
                        json!({ "keyword": keyword_name(*kw), "expiresThisTurn": expires }),
                    );
                }
                if let Some((count, from)) = don_gift {
                    let ctx = open_optcg_engine::mechanic_dsl::MechanicContext::from_card(
                        player_id,
                        open_optcg_engine::model::CardInstance {
                            instance_id: card_instance_id.clone(),
                            card_number: card_num.to_string(),
                            face_up: None,
                        },
                    );
                    let priced = db
                        .on_play
                        .get(card_num)
                        .and_then(|p| crate::action_costs::program_rested_don_gift_priced(&ctx, p, db))
                        .or_else(|| {
                            db.activate_main.get(card_num).and_then(|a| {
                                crate::action_costs::program_rested_don_gift_priced(
                                    &ctx,
                                    &a.program,
                                    db,
                                )
                            })
                        })
                        .is_some_and(|(_, _, pr)| pr);
                    let mut g = Map::new();
                    g.insert("count".to_string(), json!(count));
                    g.insert("from".to_string(), json!(from));
                    if priced {
                        g.insert("priced".to_string(), json!(true));
                    }
                    m.insert("donGift".to_string(), Value::Object(g));
                }
                if let Some(c) = cost {
                    if !c.is_empty() {
                        m.insert("cost".to_string(), action_cost_json(c));
                    }
                }
                if let Some((a, r)) = ramps {
                    m.insert("ramps".to_string(), json!({ "active": a, "rested": r }));
                }
                if *payoffs != 0 {
                    m.insert("payoff".to_string(), payoffs_json(*payoffs));
                }
                if let Some(sem) = semantics.as_ref().and_then(semantics_json) {
                    m.insert("semantics".to_string(), sem);
                }
                m.insert(
                    "summary".to_string(),
                    json!(format!(
                        "Play {} [{}] (cost {play_cost} DON!!)",
                        def.name, def.card_number
                    )),
                );
                Value::Object(m)
            }
            RichLegalAction::AttachDon {
                action_id,
                target_instance_id,
            } => {
                let target = action_card_label(state, player_id, target_instance_id, true, db);
                json!({
                    "actionId": action_id,
                    "type": "attach-don",
                    "targetInstanceId": target_instance_id,
                    "summary": format!("Attach 1 DON!! to {target} (+1000 power during this turn only; the DON!! stays under it until your next Refresh, so it cannot pay for a [Counter] Event)"),
                })
            }
            RichLegalAction::ActivateMain {
                action_id,
                option_id,
                source_card_number,
                source_instance_id,
                target_instance_id,
                amount,
                position,
                selects_nothing,
                changes_nothing,
                grants,
                don_gift,
                cost,
                ramps,
                semantics,
            } => {
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("activate-main"));
                m.insert("optionId".to_string(), json!(option_id));
                m.insert("sourceCardNumber".to_string(), json!(source_card_number));
                m.insert("sourceInstanceId".to_string(), json!(source_instance_id));
                if let Some(t) = target_instance_id {
                    m.insert("targetInstanceId".to_string(), json!(t));
                }
                if let Some(a) = amount {
                    m.insert("amount".to_string(), json!(a));
                }
                if let Some(p) = position {
                    m.insert("position".to_string(), json!(p));
                }
                if *selects_nothing {
                    m.insert("selectsNothing".to_string(), json!(true));
                }
                if *changes_nothing {
                    m.insert("changesNothing".to_string(), json!(true));
                }
                if let Some(kw) = grants {
                    let expires = db
                        .activate_main
                        .get(source_card_number)
                        .and_then(|a| crate::action_costs::program_keyword_grant(&a.program))
                        .or_else(|| {
                            db.event_main
                                .get(source_card_number)
                                .and_then(|e| crate::action_costs::program_keyword_grant(&e.program))
                        })
                        .is_none_or(|(_, exp)| exp);
                    m.insert(
                        "grants".to_string(),
                        json!({ "keyword": keyword_name(*kw), "expiresThisTurn": expires }),
                    );
                }
                if let Some((count, from)) = don_gift {
                    let ctx = open_optcg_engine::mechanic_dsl::MechanicContext::from_card(
                        player_id,
                        open_optcg_engine::model::CardInstance {
                            instance_id: source_instance_id.clone(),
                            card_number: source_card_number.clone(),
                            face_up: None,
                        },
                    );
                    let priced = db
                        .activate_main
                        .get(source_card_number)
                        .and_then(|a| {
                            crate::action_costs::program_rested_don_gift_priced(&ctx, &a.program, db)
                        })
                        .is_some_and(|(_, _, pr)| pr);
                    let mut g = Map::new();
                    g.insert("count".to_string(), json!(count));
                    g.insert("from".to_string(), json!(from));
                    if priced {
                        g.insert("priced".to_string(), json!(true));
                    }
                    m.insert("donGift".to_string(), Value::Object(g));
                }
                if let Some(c) = cost {
                    if !c.is_empty() {
                        m.insert("cost".to_string(), action_cost_json(c));
                    }
                }
                if let Some((a, r)) = ramps {
                    m.insert("ramps".to_string(), json!({ "active": a, "rested": r }));
                }
                if let Some(sem) = semantics.as_ref().and_then(semantics_json) {
                    m.insert("semantics".to_string(), sem);
                }
                let markers: &[&str] = if option_id.starts_with("mechanic-event:") {
                    &["[Main]", "[Activate: Main]"]
                } else {
                    &["[Activate: Main]", "[Main]"]
                };
                m.insert(
                    "summary".to_string(),
                    json!(activation_summary(source_card_number, markers, db)),
                );
                Value::Object(m)
            }
            RichLegalAction::Attack {
                action_id,
                attacker_instance_id,
                target_instance_id,
                attack_power,
                target_power,
                effective_target_power,
                counter_shortfall: shortfall,
                don_to_reach,
                don_to_win_battle,
                unspent_active_don,
                attacker_is_blocker,
                attacker_is_leader,
                when_attacking_inert,
            } => {
                let def_pid = player_id.opponent();
                let (pending_battle, pending_turn) = pending_defense_boost(
                    state,
                    def_pid,
                    target_instance_id,
                    attacker_instance_id,
                    db,
                );
                let pending_total = pending_battle + pending_turn;
                let later_target_power = target_power + pending_turn;
                let stake = battle_stake(
                    state,
                    def_pid,
                    target_instance_id,
                    Some((player_id, attacker_instance_id)),
                    db,
                );
                let pending_note = if pending_total > 0 {
                    let eff_shortfall = counter_shortfall(*attack_power, *effective_target_power);
                    if eff_shortfall == 0 {
                        format!("; the defender still holds an unused once-per-turn ability that raises this target to {effective_target_power}, so this attack fails outright once it is paid, and paying it costs the defender only 1 card")
                    } else {
                        let later = if pending_turn > 0 {
                            format!(" and every later attack this turn meets {later_target_power} too")
                        } else {
                            ", though that ability only lasts for this battle".to_string()
                        };
                        format!("; the defender still holds an unused once-per-turn ability that raises this target to {effective_target_power}, so the real requirement is {eff_shortfall} Counter power{later}")
                    }
                } else {
                    String::new()
                };
                let blocker_note = if *attacker_is_blocker {
                    "; declaring rests this Blocker, so it cannot block on the opponent's next turn"
                } else {
                    ""
                };
                let leader_note = if *attacker_is_leader {
                    "; the Leader can never block and is a legal target whether rested or active, so declaring here costs nothing beyond the attack itself"
                } else {
                    ""
                };
                let don_note = match don_to_reach {
                    None => unspent_don_note(*unspent_active_don, *attack_power, *target_power),
                    Some(need) if *need <= *unspent_active_don => {
                        format!("; giving this attacker {need} of your {unspent_active_don} active DON!! first would raise it into range")
                    }
                    Some(need) => {
                        format!("; no amount of your {unspent_active_don} active DON!! reaches this target, which needs {need}")
                    }
                };
                let summary = format!(
                    "Attack {} with {} ({}{pending_note}{blocker_note}{leader_note}{don_note})",
                    action_card_label(state, def_pid, target_instance_id, false, db),
                    action_card_label(state, player_id, attacker_instance_id, true, db),
                    battle_forecast(*attack_power, *target_power, Some(&stake)),
                );
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("attack"));
                m.insert("attackerInstanceId".to_string(), json!(attacker_instance_id));
                m.insert("targetInstanceId".to_string(), json!(target_instance_id));
                m.insert("attackPower".to_string(), json!(attack_power));
                m.insert("targetPower".to_string(), json!(target_power));
                m.insert(
                    "effectiveTargetPower".to_string(),
                    json!(effective_target_power),
                );
                m.insert("counterShortfall".to_string(), json!(shortfall));
                if let Some(d) = don_to_reach {
                    m.insert("donToReach".to_string(), json!(d));
                }
                if let Some(d) = don_to_win_battle {
                    m.insert("donToWinBattle".to_string(), json!(d));
                }
                m.insert("unspentActiveDon".to_string(), json!(unspent_active_don));
                m.insert("attackerIsBlocker".to_string(), json!(attacker_is_blocker));
                m.insert("attackerIsLeader".to_string(), json!(attacker_is_leader));
                if *when_attacking_inert {
                    m.insert("whenAttackingInert".to_string(), json!(true));
                }
                m.insert("summary".to_string(), json!(summary));
                Value::Object(m)
            }
            RichLegalAction::Block {
                action_id,
                blocker_instance_id,
                semantics,
            } => {
                let is_leader = blocker_instance_id == &format!("{}-leader", player_id.as_str());
                let label = action_card_label(state, player_id, blocker_instance_id, is_leader, db);
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("block"));
                m.insert("blockerInstanceId".to_string(), json!(blocker_instance_id));
                if let Some(sem) = semantics.as_ref().and_then(semantics_json) {
                    m.insert("semantics".to_string(), sem);
                }
                m.insert("summary".to_string(), json!(format!("Block with {label}")));
                Value::Object(m)
            }
            RichLegalAction::Counter {
                action_id,
                card_instance_id,
                counter_power,
                target_instance_id,
                semantics,
            } => {
                let cn = state
                    .players
                    .get(player_id)
                    .hand
                    .iter()
                    .find(|c| c.instance_id == *card_instance_id)
                    .map(|c| c.card_number.as_str())
                    .unwrap_or("");
                let def = db.require(cn);
                let summary = match target_instance_id {
                    None => format!(
                        "Counter with {} [{}] (+{counter_power}; {})",
                        def.name,
                        def.card_number,
                        counter_outcome(*counter_power)
                    ),
                    Some(tid) => {
                        let target_label = if tid == &format!("{}-leader", player_id.as_str()) {
                            let lcn = &state.players.get(player_id).leader_card_number;
                            format!("your Leader {}", db.require(lcn).name)
                        } else if let Some(c) = state
                            .players
                            .get(player_id)
                            .board
                            .iter()
                            .find(|c| c.instance_id == *tid)
                        {
                            format!("{} [{}]", db.require(&c.card_number).name, c.card_number)
                        } else {
                            tid.clone()
                        };
                        format!(
                            "Counter with {} [{}] onto {target_label}, not the card being attacked (+{counter_power} to it for this battle; {})",
                            def.name,
                            def.card_number,
                            counter_outcome(0)
                        )
                    }
                };
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("counter"));
                m.insert("cardInstanceId".to_string(), json!(card_instance_id));
                m.insert("counterPower".to_string(), json!(counter_power));
                if let Some(tid) = target_instance_id {
                    m.insert("targetInstanceId".to_string(), json!(tid));
                }
                if let Some(sem) = semantics.as_ref().and_then(semantics_json) {
                    m.insert("semantics".to_string(), sem);
                }
                m.insert("summary".to_string(), json!(summary));
                Value::Object(m)
            }
            RichLegalAction::ActivateCounterEvent {
                action_id,
                event_instance_id,
                source_card_number,
                counter_power,
                semantics,
            } => {
                let arithmetic = match counter_power {
                    None => "its Counter power is decided as it resolves".to_string(),
                    Some(0) => format!(
                        "adds nothing to this battle, whose target it cannot reach; {}",
                        counter_outcome(0)
                    ),
                    Some(p) => format!("+{p}; {}", counter_outcome(*p)),
                };
                let summary = format!(
                    "{} ({arithmetic})",
                    activation_summary(source_card_number, &["[Counter]"], db)
                );
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("activate-counter-event"));
                m.insert("eventInstanceId".to_string(), json!(event_instance_id));
                m.insert("sourceCardNumber".to_string(), json!(source_card_number));
                if let Some(p) = counter_power {
                    m.insert("counterPower".to_string(), json!(p));
                }
                if let Some(sem) = semantics.as_ref().and_then(semantics_json) {
                    m.insert("semantics".to_string(), sem);
                }
                m.insert("summary".to_string(), json!(summary));
                Value::Object(m)
            }
            RichLegalAction::ResolveTrigger {
                action_id,
                option_id,
                source_card_number,
                target_instance_id,
                selects_nothing,
                self_power_for_the_turn,
                ramps,
                semantics,
            } => {
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("resolve-trigger"));
                m.insert("optionId".to_string(), json!(option_id));
                m.insert("sourceCardNumber".to_string(), json!(source_card_number));
                if let Some(t) = target_instance_id {
                    m.insert("targetInstanceId".to_string(), json!(t));
                }
                if *selects_nothing {
                    m.insert("selectsNothing".to_string(), json!(true));
                }
                if *self_power_for_the_turn {
                    m.insert("selfPowerForTheTurn".to_string(), json!(true));
                }
                if let Some((a, r)) = ramps {
                    m.insert("ramps".to_string(), json!({ "active": a, "rested": r }));
                }
                if let Some(sem) = semantics.as_ref().and_then(semantics_json) {
                    m.insert("semantics".to_string(), sem);
                }
                let summary = if option_id == "activate" {
                    "Activate Trigger"
                } else {
                    "Add Life card to hand"
                };
                m.insert("summary".to_string(), json!(summary));
                Value::Object(m)
            }
            RichLegalAction::ResolveEffect {
                action_id,
                option_id,
                source_card_number,
                option,
                grants,
                don_gift,
                destination,
                modifies_power,
                cost,
                payoffs,
                ramps,
                semantics,
            } => {
                let pending = state.pending_effect.as_ref();
                let effect_kind = match pending {
                    Some(PendingEffect::MechanicChoice { choice, .. })
                        if matches!(
                            choice.as_ref(),
                            MechanicPendingChoice::AreaReplacement { .. }
                        ) =>
                    {
                        "area-replacement"
                    }
                    Some(PendingEffect::ReturnDon { .. }) => "return-don",
                    Some(PendingEffect::MechanicChoice { .. }) => "mechanic-choice",
                    Some(PendingEffect::CharacterAreaReplacement { .. }) => {
                        "character-area-replacement"
                    }
                    Some(PendingEffect::ReplacementChoice { .. }) => "replacement-choice",
                    Some(PendingEffect::BattleKoReplacement { .. }) => "battle-ko-replacement",
                    Some(PendingEffect::DamageReplacement { .. }) => "damage-replacement",
                    None => "unknown",
                };
                let opt_json = effect_option_to_json(state, player_id, option_id, option, db);
                let opt_card_num = effect_option_card_number(state, option_id);
                let summary = pending
                    .map(|p| effect_option_summary(state, p, option_id, db))
                    .unwrap_or_else(|| option_id.clone());
                let mut m = Map::new();
                m.insert("actionId".to_string(), json!(action_id));
                m.insert("type".to_string(), json!("resolve-effect"));
                m.insert("optionId".to_string(), json!(option_id));
                if let Some(cn) = opt_card_num {
                    m.insert("optionCardNumber".to_string(), json!(cn));
                }
                m.insert("effectKind".to_string(), json!(effect_kind));
                m.insert("sourceCardNumber".to_string(), json!(source_card_number));
                m.insert("option".to_string(), opt_json);
                if let Some(kw) = grants {
                    let expires = match pending {
                        Some(PendingEffect::MechanicChoice { choice, .. }) => match choice.as_ref() {
                            MechanicPendingChoice::Cards { effect, .. } => match effect.as_ref() {
                                MechanicEffect::GrantKeyword {
                                    expires_after_turns, ..
                                } => *expires_after_turns == 0,
                                _ => true,
                            },
                            _ => true,
                        },
                        _ => true,
                    };
                    m.insert(
                        "grants".to_string(),
                        json!({ "keyword": keyword_name(*kw), "expiresThisTurn": expires }),
                    );
                }
                if let Some((count, from)) = don_gift {
                    m.insert(
                        "donGift".to_string(),
                        json!({ "count": count, "from": from }),
                    );
                }
                if let Some((amount, expires)) = modifies_power {
                    m.insert(
                        "modifiesPower".to_string(),
                        json!({ "amount": amount, "expiresThisTurn": expires }),
                    );
                }
                if let Some((zone, player)) = destination {
                    m.insert(
                        "destination".to_string(),
                        json!({ "zone": zone, "player": player }),
                    );
                }
                if let Some(c) = cost {
                    if !c.is_empty() {
                        m.insert("cost".to_string(), action_cost_json(c));
                    }
                }
                if *payoffs != 0 {
                    m.insert("payoff".to_string(), payoffs_json(*payoffs));
                }
                if let Some((a, r)) = ramps {
                    m.insert("ramps".to_string(), json!({ "active": a, "rested": r }));
                }
                if let Some(sem) = semantics.as_ref().and_then(semantics_json) {
                    m.insert("semantics".to_string(), sem);
                }
                m.insert("summary".to_string(), json!(summary));
                Value::Object(m)
            }
            RichLegalAction::Pass {
                action_id,
                unspent_active_don,
                available_play_count,
                available_activation_count,
                eligible_attack_count,
            } => {
                if action_id.ends_with(":pass-block") {
                    let unblockable =
                        open_optcg_engine::engine::is_unblockable_attack(state, db);
                    json!({
                        "actionId": action_id,
                        "type": "pass",
                        "summary": if unblockable {
                            "Attack is unblockable"
                        } else {
                            "Do not block"
                        },
                    })
                } else if action_id.ends_with(":pass-counter") {
                    let (attack_power, defense_power, _) = counter_ctx.unwrap_or((0, 0, 0));
                    let stake = state.active_attack.as_ref().map(|a| {
                        battle_stake(
                            state,
                            player_id,
                            &a.target_instance_id,
                            Some((a.attacker_player_id, &a.attacker_instance_id)),
                            db,
                        )
                    });
                    json!({
                        "actionId": action_id,
                        "type": "pass",
                        "summary": format!(
                            "Resolve battle without more counters ({})",
                            battle_forecast(attack_power, defense_power, stake.as_deref())
                        ),
                    })
                } else {
                    json!({
                        "actionId": action_id,
                        "type": "pass",
                        "unspentActiveDon": unspent_active_don,
                        "availablePlayCount": available_play_count,
                        "availableActivationCount": available_activation_count,
                        "eligibleAttackCount": eligible_attack_count,
                        "summary": end_turn_summary(
                            *unspent_active_don,
                            *available_play_count,
                            *available_activation_count,
                            *eligible_attack_count,
                            connecting_attacks,
                        ),
                    })
                }
            }
        };
        out.push(obj);
    }
    out
}
