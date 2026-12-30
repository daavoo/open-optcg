use crate::observe::{conditional_self_keywords, leader_reaction_spent};
use crate::protocol_actions::legal_actions_protocol;
use crate::types::{keyword_str, KEYWORDS};
use open_optcg_engine::ability_availability::dormant_activation;
use open_optcg_engine::base_power::stored_base_power;
use open_optcg_engine::battle::battle_attack_power;
use open_optcg_engine::bundle::CardDefinition;
use open_optcg_engine::canonical::hash_state;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::engine::{can_block, could_attack_this_turn};
use open_optcg_engine::mechanic_dsl::{Keyword, PlayerId};
use open_optcg_engine::model::{
    BoardCard, CardInstance, GameResultReason, GameState, Phase, PlayerState, TimeLimitProcedure,
};
use open_optcg_engine::static_eval::{
    cost_of, current_power, effects_negated, hand_counter_power, has_keyword, has_leader_keyword,
    on_play_effects_negated, play_cost_from_hand, static_power_contributions,
};
use open_optcg_engine::time_limit::TIME_LIMIT_ADDITIONAL_TURNS;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

fn phase_str(phase: Phase) -> &'static str {
    match phase {
        Phase::Mulligan => "mulligan",
        Phase::Main => "main",
        Phase::Block => "block",
        Phase::Counter => "counter",
        Phase::Trigger => "trigger",
        Phase::Finished => "finished",
    }
}

fn reason_json(reason: Option<GameResultReason>) -> Value {
    match reason {
        None => Value::Null,
        Some(GameResultReason::DeckExhaustion) => json!("deck-exhaustion"),
        Some(GameResultReason::Life) => json!("life"),
        Some(GameResultReason::Time) => json!("time"),
    }
}

fn procedure_json(proc: Option<TimeLimitProcedure>) -> Value {
    match proc {
        None => Value::Null,
        Some(TimeLimitProcedure::Life) => json!("life"),
        Some(TimeLimitProcedure::Deck) => json!("deck"),
        Some(TimeLimitProcedure::Characters) => json!("characters"),
        Some(TimeLimitProcedure::LifeDrawn) => json!("life-drawn"),
        Some(TimeLimitProcedure::FinalTurn) => json!("final-turn"),
    }
}

fn kw_flags_to_json(flags: [bool; 6]) -> Vec<Value> {
    KEYWORDS
        .iter()
        .enumerate()
        .filter(|(i, _)| flags[*i])
        .map(|(_, kw)| json!(keyword_str(*kw)))
        .collect()
}

fn card_facts_json(def: &CardDefinition, db: &CardDb) -> Value {
    let mut m = Map::new();
    m.insert("cardNumber".to_string(), json!(def.card_number));
    m.insert("name".to_string(), json!(def.name));
    m.insert(
        "category".to_string(),
        json!(CardDb::category_str(def.category)),
    );
    m.insert("cost".to_string(), json!(def.cost.unwrap_or(0)));
    m.insert("power".to_string(), json!(def.power.unwrap_or(0)));
    m.insert("counter".to_string(), json!(def.counter.unwrap_or(0)));
    m.insert("colors".to_string(), json!(def.colors));
    m.insert("types".to_string(), json!(def.types));
    m.insert("attribute".to_string(), json!(def.attribute));
    m.insert(
        "keywords".to_string(),
        json!(def
            .rules
            .keywords
            .iter()
            .map(|k| keyword_str(*k))
            .collect::<Vec<_>>()),
    );
    m.insert(
        "donRequirement".to_string(),
        json!(def.rules.don_requirement),
    );
    m.insert("donDeckSize".to_string(), json!(def.rules.don_deck_size));
    m.insert("hasTrigger".to_string(), json!(def.rules.has_trigger));
    m.insert(
        "hasCounterEvent".to_string(),
        json!(def.rules.has_counter_event),
    );
    m.insert("rules".to_string(), serde_json::to_value(&def.rules).unwrap());
    if let Some((effect, trigger)) = db.printed_text.get(&def.card_number) {
        m.insert("effect".to_string(), json!(effect));
        m.insert("trigger".to_string(), json!(trigger));
    }
    Value::Object(m)
}

fn known_card_ref(card: &CardInstance, db: &CardDb) -> Value {
    let def = db.require(&card.card_number);
    json!({
        "instanceId": card.instance_id,
        "cardNumber": card.card_number,
        "name": def.name,
        "category": CardDb::category_str(def.category),
        "cost": def.cost,
        "power": def.power,
        "counter": def.counter,
    })
}

fn resolve_deck_top_json(
    knowledge: &Option<CardInstance>,
    actual_deck: &[CardInstance],
    db: &CardDb,
) -> Value {
    let Some(k) = knowledge.as_ref() else {
        return Value::Null;
    };
    match actual_deck.first() {
        Some(top) if top.instance_id == k.instance_id => known_card_ref(top, db),
        _ => Value::Null,
    }
}

fn visible_life_json(player: &PlayerState, db: &CardDb) -> Value {
    let arr: Vec<Value> = player
        .life
        .iter()
        .map(|c| {
            if c.face_up == Some(true) {
                json!({
                    "instanceId": c.instance_id,
                    "faceUp": true,
                    "cardNumber": c.card_number,
                    "name": db.require(&c.card_number).name,
                })
            } else {
                json!({ "faceUp": false })
            }
        })
        .collect();
    Value::Array(arr)
}

fn visible_trash_json(player: &PlayerState, db: &CardDb) -> Value {
    Value::Array(
        player
            .trash
            .iter()
            .map(|c| {
                json!({
                    "cardNumber": c.card_number,
                    "name": db.require(&c.card_number).name,
                })
            })
            .collect(),
    )
}

fn visible_installed_replacements(state: &GameState, player: &PlayerState) -> Option<Vec<Value>> {
    let live: Vec<Value> = player
        .installed_replacements
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|e| e.expires_at_turn >= state.turn)
        .map(|e| json!(e.card_number))
        .collect();
    if live.is_empty() {
        None
    } else {
        Some(live)
    }
}

fn power_modifiers_json(mods: &[open_optcg_engine::model::PowerModifier], turn: u32) -> Value {
    Value::Array(
        mods.iter()
            .filter(|m| m.expires_at_turn >= turn)
            .map(|m| serde_json::to_value(m).unwrap())
            .collect(),
    )
}

fn static_power_mods_json(contribs: Vec<(String, i64)>) -> Value {
    Value::Array(
        contribs
            .into_iter()
            .map(|(cn, amount)| {
                json!({
                    "sourceCardNumber": cn,
                    "amount": amount,
                })
            })
            .collect(),
    )
}

fn effective_keywords_board_json(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    db: &CardDb,
) -> Vec<Value> {
    let mut out = Vec::new();
    for kw in KEYWORDS {
        if has_keyword(state, player_id, card, kw, db) {
            out.push(json!(keyword_str(kw)));
        }
    }
    out
}

fn effective_keywords_leader_json(
    state: &GameState,
    player_id: PlayerId,
    db: &CardDb,
) -> Vec<Value> {
    let mut out = Vec::new();
    for kw in KEYWORDS {
        if has_leader_keyword(state, player_id, kw, db) {
            out.push(json!(keyword_str(kw)));
        }
    }
    out
}

fn visible_leader_json(
    state: &GameState,
    player_id: PlayerId,
    include_attached_don: bool,
    report_dormant: bool,
    db: &CardDb,
) -> Value {
    let player = state.players.get(player_id);
    let def = db.require(&player.leader_card_number);
    let stored_base = stored_base_power(player.leader_base_powers.as_deref(), state.turn);
    let printed = stored_base.unwrap_or_else(|| def.power.unwrap_or(0));
    let lid = format!("{}-leader", player_id.as_str());
    let linst = CardInstance {
        instance_id: lid.clone(),
        card_number: player.leader_card_number.clone(),
        face_up: None,
    };
    let mut grants: Vec<Value> = Vec::new();
    for (kw, until) in [
        ("Unblockable", player.leader_unblockable_until_turn),
        ("Double Attack", player.leader_double_attack_until_turn),
        ("Blocker", player.leader_blocker_until_turn),
    ] {
        if let Some(t) = until {
            if t >= state.turn {
                grants.push(json!({ "keyword": kw, "expiresAtTurn": t }));
            }
        }
    }
    let mut m = Map::new();
    m.insert("cardNumber".to_string(), json!(player.leader_card_number));
    m.insert("name".to_string(), json!(def.name));
    m.insert("power".to_string(), json!(def.power.unwrap_or(0)));
    m.insert("rested".to_string(), json!(player.leader_rested));
    m.insert(
        "couldAttack".to_string(),
        json!(could_attack_this_turn(state, player_id, &lid, db)),
    );
    if report_dormant {
        if let Some(t) = player.leader_cannot_refresh_until_turn {
            if t >= state.turn {
                m.insert("cannotRefreshUntilTurn".to_string(), json!(t));
            }
        }
    }
    m.insert(
        "attachedDon".to_string(),
        json!(player.leader_attached_don.len()),
    );
    m.insert(
        "currentPower".to_string(),
        json!(current_power(state, player_id, &lid, include_attached_don, db)),
    );
    if printed != def.power.unwrap_or(0) {
        m.insert("basePower".to_string(), json!(printed));
    }
    m.insert(
        "leaderReactionSpent".to_string(),
        json!(leader_reaction_spent(state, player_id, db)),
    );
    m.insert(
        "powerModifiers".to_string(),
        power_modifiers_json(&player.leader_power_modifiers, state.turn),
    );
    m.insert(
        "staticPowerModifiers".to_string(),
        static_power_mods_json(static_power_contributions(
            state,
            player_id,
            &linst,
            None,
            true,
            printed,
            db,
            stored_base.is_some(),
        )),
    );
    if !grants.is_empty() {
        m.insert("grantedKeywords".to_string(), Value::Array(grants));
    }
    if let Some(t) = player.leader_attacks_active_until_turn {
        if t >= state.turn {
            m.insert("attacksActiveUntilTurn".to_string(), json!(t));
        }
    }
    m.insert(
        "effectiveKeywords".to_string(),
        Value::Array(effective_keywords_leader_json(state, player_id, db)),
    );
    let cond = kw_flags_to_json(conditional_self_keywords(db, &player.leader_card_number));
    if !cond.is_empty() {
        m.insert("conditionalKeywords".to_string(), Value::Array(cond));
    }
    if report_dormant {
        if let Some(d) = dormant_activation(state, player_id, &linst, db) {
            m.insert(
                "dormantAbility".to_string(),
                json!({ "clause": d.clause, "reason": d.reason }),
            );
        }
    }
    Value::Object(m)
}

fn visible_board_json(
    state: &GameState,
    player_id: PlayerId,
    include_attached_don: bool,
    report_dormant: bool,
    db: &CardDb,
) -> Value {
    let player = state.players.get(player_id);
    let arr: Vec<Value> = player
        .board
        .iter()
        .map(|bc| {
            let def = db.require(&bc.card_number);
            let stored_base = stored_base_power(bc.base_power_overrides.as_deref(), state.turn);
            let base_power = stored_base.unwrap_or_else(|| def.power.unwrap_or(0));
            let inst = CardInstance {
                instance_id: bc.instance_id.clone(),
                card_number: bc.card_number.clone(),
                face_up: bc.face_up,
            };
            let rush = bc.rush_until_turn.is_some_and(|t| t >= state.turn)
                || has_keyword(state, player_id, bc, Keyword::Rush, db);
            let rush_char = bc.rush_character_until_turn.is_some_and(|t| t >= state.turn)
                || has_keyword(state, player_id, bc, Keyword::RushCharacter, db);
            let summoning_sick = bc.played_turn.unwrap_or(0) >= state.turn && !rush && !rush_char;
            let mut grants: Vec<Value> = Vec::new();
            for (kw, until) in [
                ("Rush", bc.rush_until_turn),
                ("Rush: Character", bc.rush_character_until_turn),
                ("Blocker", bc.blocker_until_turn),
                ("Unblockable", bc.unblockable_until_turn),
                ("Double Attack", bc.double_attack_until_turn),
                ("Banish", bc.banish_until_turn),
            ] {
                if let Some(t) = until {
                    if t >= state.turn {
                        grants.push(json!({ "keyword": kw, "expiresAtTurn": t }));
                    }
                }
            }
            let mut m = Map::new();
            m.insert("instanceId".to_string(), json!(bc.instance_id));
            m.insert("cardNumber".to_string(), json!(bc.card_number));
            m.insert("name".to_string(), json!(def.name));
            m.insert("cost".to_string(), json!(def.cost.unwrap_or(0)));
            m.insert(
                "currentCost".to_string(),
                json!(cost_of(state, player_id, &inst, Some(bc), db)),
            );
            m.insert("power".to_string(), json!(def.power.unwrap_or(0)));
            m.insert("rested".to_string(), json!(bc.rested));
            m.insert(
                "blocker".to_string(),
                json!(can_block(state, player_id, bc, db)),
            );
            m.insert(
                "couldAttack".to_string(),
                json!(could_attack_this_turn(state, player_id, &bc.instance_id, db)),
            );
            m.insert("playedTurn".to_string(), json!(bc.played_turn.unwrap_or(0)));
            if summoning_sick {
                m.insert("summoningSick".to_string(), json!(true));
            }
            if let Some(t) = bc.cannot_attack_until_turn {
                m.insert("cannotAttackUntilTurn".to_string(), json!(t));
            }
            if let Some(ref cn) = bc.cannot_attack_source_card_number {
                m.insert("cannotAttackSourceCardNumber".to_string(), json!(cn));
            }
            if let Some(t) = bc.cannot_rest_until_turn {
                m.insert("cannotRestUntilTurn".to_string(), json!(t));
            }
            if let Some(ref cn) = bc.cannot_rest_source_card_number {
                m.insert("cannotRestSourceCardNumber".to_string(), json!(cn));
            }
            if let Some(t) = bc.cannot_refresh_until_turn {
                m.insert("cannotRefreshUntilTurn".to_string(), json!(t));
            }
            if effects_negated(state, &bc.instance_id, db) {
                m.insert("negated".to_string(), json!(true));
            }
            if !grants.is_empty() {
                m.insert("grantedKeywords".to_string(), Value::Array(grants));
            }
            if let Some(t) = bc.attacks_active_until_turn {
                if t >= state.turn {
                    m.insert("attacksActiveUntilTurn".to_string(), json!(t));
                }
            }
            m.insert(
                "effectiveKeywords".to_string(),
                Value::Array(effective_keywords_board_json(state, player_id, bc, db)),
            );
            let cond = kw_flags_to_json(conditional_self_keywords(db, &bc.card_number));
            if !cond.is_empty() {
                m.insert("conditionalKeywords".to_string(), Value::Array(cond));
            }
            if report_dormant {
                if let Some(d) = dormant_activation(state, player_id, &inst, db) {
                    m.insert(
                        "dormantAbility".to_string(),
                        json!({ "clause": d.clause, "reason": d.reason }),
                    );
                }
            }
            m.insert(
                "attachedDon".to_string(),
                json!(bc.attached_don.as_ref().map_or(0, Vec::len)),
            );
            m.insert(
                "currentPower".to_string(),
                json!(current_power(
                    state,
                    player_id,
                    &bc.instance_id,
                    include_attached_don,
                    db
                )),
            );
            if base_power != def.power.unwrap_or(0) {
                m.insert("basePower".to_string(), json!(base_power));
            }
            m.insert(
                "powerModifiers".to_string(),
                power_modifiers_json(bc.power_modifiers.as_deref().unwrap_or(&[]), state.turn),
            );
            m.insert(
                "staticPowerModifiers".to_string(),
                static_power_mods_json(static_power_contributions(
                    state,
                    player_id,
                    &inst,
                    Some(bc),
                    false,
                    base_power,
                    db,
                    stored_base.is_some(),
                )),
            );
            Value::Object(m)
        })
        .collect();
    Value::Array(arr)
}

fn visible_stage_json(
    state: &GameState,
    player_id: PlayerId,
    report_dormant: bool,
    db: &CardDb,
) -> Value {
    let Some(ref st) = state.players.get(player_id).stage else {
        return Value::Null;
    };
    let def = db.require(&st.card_number);
    let mut m = Map::new();
    m.insert("instanceId".to_string(), json!(st.instance_id));
    m.insert("cardNumber".to_string(), json!(st.card_number));
    m.insert("name".to_string(), json!(def.name));
    m.insert("cost".to_string(), json!(def.cost.unwrap_or(0)));
    m.insert("rested".to_string(), json!(st.rested));
    if report_dormant {
        let inst = CardInstance {
            instance_id: st.instance_id.clone(),
            card_number: st.card_number.clone(),
            face_up: st.face_up,
        };
        if let Some(d) = dormant_activation(state, player_id, &inst, db) {
            m.insert(
                "dormantAbility".to_string(),
                json!({ "clause": d.clause, "reason": d.reason }),
            );
        }
    }
    Value::Object(m)
}

fn visible_card_numbers(
    state: &GameState,
    viewer: PlayerId,
    legal_actions: &[Value],
) -> BTreeSet<String> {
    let mut numbers = BTreeSet::new();
    for pid in [PlayerId::P1, PlayerId::P2] {
        let p = state.players.get(pid);
        numbers.insert(p.leader_card_number.clone());
        for c in &p.board {
            numbers.insert(c.card_number.clone());
        }
        for c in &p.trash {
            numbers.insert(c.card_number.clone());
        }
        if let Some(ref st) = p.stage {
            numbers.insert(st.card_number.clone());
        }
        for c in &p.life {
            if c.face_up == Some(true) {
                numbers.insert(c.card_number.clone());
            }
        }
        if pid == viewer {
            for c in &p.hand {
                numbers.insert(c.card_number.clone());
            }
        }
    }
    let self_p = state.players.get(viewer);
    if let Some(ref k) = self_p.known_own_deck_top {
        numbers.insert(k.card_number.clone());
    }
    if let Some(ref k) = self_p.known_opponent_deck_top {
        numbers.insert(k.card_number.clone());
    }
    if let Some(ref trig) = state.pending_trigger {
        if trig.player_id == viewer || trig.card.face_up == Some(true) {
            numbers.insert(trig.card.card_number.clone());
        }
    }
    for action in legal_actions {
        if action.get("type").and_then(Value::as_str) == Some("resolve-effect") {
            if let Some(cn) = action.get("sourceCardNumber").and_then(Value::as_str) {
                numbers.insert(cn.to_string());
            }
            if let Some(cn) = action.get("optionCardNumber").and_then(Value::as_str) {
                numbers.insert(cn.to_string());
            }
            if let Some(cn) = action
                .get("semantics")
                .and_then(|s| s.get("incomingCardNumber"))
                .and_then(Value::as_str)
            {
                numbers.insert(cn.to_string());
            }
            if let Some(opt) = action.get("option") {
                if opt.get("kind").and_then(Value::as_str) == Some("card") {
                    if let Some(cn) = opt
                        .get("card")
                        .and_then(|c| c.get("cardNumber"))
                        .and_then(Value::as_str)
                    {
                        numbers.insert(cn.to_string());
                    }
                    if let Some(cn) = opt
                        .get("via")
                        .and_then(|c| c.get("cardNumber"))
                        .and_then(Value::as_str)
                    {
                        numbers.insert(cn.to_string());
                    }
                }
            }
        }
    }
    numbers
}

pub fn observe_protocol(
    state: &mut GameState,
    viewer: PlayerId,
    db: &CardDb,
    precomputed_legal: Option<Vec<Value>>,
) -> Value {
    let legal_actions = precomputed_legal.unwrap_or_else(|| {
        if state.phase == Phase::Finished || viewer != state.active_player {
            Vec::new()
        } else {
            legal_actions_protocol(state, viewer, db)
        }
    });
    let opp_id = viewer.opponent();
    let self_p = state.players.get(viewer);
    let opp_p = state.players.get(opp_id);
    let turn_player = state.turn_player_id;

    let self_hand: Vec<Value> = self_p
        .hand
        .iter()
        .map(|c| {
            let def = db.require(&c.card_number);
            let printed_cost = def.cost.unwrap_or(0);
            let printed_counter = def.counter.unwrap_or(0);
            json!({
                "instanceId": c.instance_id,
                "cardNumber": c.card_number,
                "name": def.name,
                "cost": printed_cost,
                "currentCost": play_cost_from_hand(state, viewer, &c.card_number, printed_cost, db),
                "counter": printed_counter,
                "currentCounter": printed_counter + hand_counter_power(state, viewer, &c.card_number, db),
            })
        })
        .collect();

    let mut self_map = Map::new();
    self_map.insert("hand".to_string(), Value::Array(self_hand));
    self_map.insert(
        "onPlayNegated".to_string(),
        json!(on_play_effects_negated(state, viewer, db)),
    );
    self_map.insert("deckCount".to_string(), json!(self_p.deck.len()));
    self_map.insert("lifeCount".to_string(), json!(self_p.life.len()));
    self_map.insert("life".to_string(), visible_life_json(self_p, db));
    self_map.insert("activeDon".to_string(), json!(self_p.active_don.len()));
    self_map.insert("restedDon".to_string(), json!(self_p.rested_don.len()));
    self_map.insert("donDeckCount".to_string(), json!(self_p.don_deck.len()));
    if let Some(v) = self_p.don_held_from_refresh {
        if v != 0 {
            self_map.insert("donHeldFromRefresh".to_string(), json!(v));
        }
    }
    if let Some(v) = self_p.don_rested_at_next_main {
        if v != 0 {
            self_map.insert("donRestedAtNextMain".to_string(), json!(v));
        }
    }
    if let Some(v) = self_p.extra_turns {
        if v != 0 {
            self_map.insert("extraTurns".to_string(), json!(v));
        }
    }
    if let Some(ir) = visible_installed_replacements(state, self_p) {
        self_map.insert("installedReplacements".to_string(), Value::Array(ir));
    }
    self_map.insert("trash".to_string(), visible_trash_json(self_p, db));
    self_map.insert(
        "leader".to_string(),
        visible_leader_json(state, viewer, viewer == turn_player, true, db),
    );
    self_map.insert(
        "board".to_string(),
        visible_board_json(state, viewer, viewer == turn_player, true, db),
    );
    self_map.insert(
        "stage".to_string(),
        visible_stage_json(state, viewer, true, db),
    );
    self_map.insert(
        "knowledge".to_string(),
        json!({
            "ownDeckTop": resolve_deck_top_json(&self_p.known_own_deck_top, &self_p.deck, db),
            "opponentDeckTop": resolve_deck_top_json(&self_p.known_opponent_deck_top, &opp_p.deck, db),
        }),
    );

    let mut opp_map = Map::new();
    opp_map.insert("handCount".to_string(), json!(opp_p.hand.len()));
    opp_map.insert(
        "onPlayNegated".to_string(),
        json!(on_play_effects_negated(state, opp_id, db)),
    );
    opp_map.insert("deckCount".to_string(), json!(opp_p.deck.len()));
    opp_map.insert("lifeCount".to_string(), json!(opp_p.life.len()));
    opp_map.insert("life".to_string(), visible_life_json(opp_p, db));
    opp_map.insert("activeDon".to_string(), json!(opp_p.active_don.len()));
    opp_map.insert("restedDon".to_string(), json!(opp_p.rested_don.len()));
    opp_map.insert("donDeckCount".to_string(), json!(opp_p.don_deck.len()));
    if let Some(v) = opp_p.don_held_from_refresh {
        if v != 0 {
            opp_map.insert("donHeldFromRefresh".to_string(), json!(v));
        }
    }
    if let Some(v) = opp_p.don_rested_at_next_main {
        if v != 0 {
            opp_map.insert("donRestedAtNextMain".to_string(), json!(v));
        }
    }
    if let Some(v) = opp_p.extra_turns {
        if v != 0 {
            opp_map.insert("extraTurns".to_string(), json!(v));
        }
    }
    if let Some(ir) = visible_installed_replacements(state, opp_p) {
        opp_map.insert("installedReplacements".to_string(), Value::Array(ir));
    }
    opp_map.insert("trash".to_string(), visible_trash_json(opp_p, db));
    opp_map.insert(
        "leader".to_string(),
        visible_leader_json(state, opp_id, opp_id == turn_player, false, db),
    );
    opp_map.insert(
        "board".to_string(),
        visible_board_json(state, opp_id, opp_id == turn_player, false, db),
    );
    opp_map.insert(
        "stage".to_string(),
        visible_stage_json(state, opp_id, false, db),
    );

    let active_battle = match state.active_attack.as_ref() {
        None => Value::Null,
        Some(attack) => {
            let def_p = state.players.get(attack.defender_player_id);
            let target_is_leader = attack.target_instance_id
                == format!("{}-leader", attack.defender_player_id.as_str());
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
                            has_keyword(
                                state,
                                attack.attacker_player_id,
                                c,
                                Keyword::DoubleAttack,
                                db,
                            )
                        })
                };
                (if is_da { 2 } else { 1 }).min(def_p.life.len() as i64)
            } else {
                0
            };
            json!({
                "attackerInstanceId": attack.attacker_instance_id,
                "targetInstanceId": attack.target_instance_id,
                "attackPower": offense,
                "targetPower": target_power,
                "counterPower": attack.counter_power,
                "counterShortfall": shortfall,
                "lifeCost": life_cost,
            })
        }
    };

    let pending_trigger_cn = state
        .pending_trigger
        .as_ref()
        .filter(|t| t.player_id == viewer || t.card.face_up == Some(true))
        .map(|t| t.card.card_number.clone());

    let mut card_facts = Map::new();
    for cn in visible_card_numbers(state, viewer, &legal_actions) {
        if let Some(def) = db.get(&cn) {
            card_facts.insert(cn, card_facts_json(def, db));
        }
    }

    let viewer_s = viewer.as_str();
    let public_events: Vec<Value> = state
        .events
        .iter()
        .filter(|ev| {
            if ev.get("type").and_then(Value::as_str) != Some("card-revealed") {
                return true;
            }
            match ev.get("visibleTo").and_then(Value::as_str) {
                None => true,
                Some(v) => v == viewer_s,
            }
        })
        .map(|ev| {
            if ev.get("type").and_then(Value::as_str) == Some("card-moved") {
                if let Some(vis) = ev.get("identityVisibleTo").and_then(Value::as_str) {
                    if vis != viewer_s {
                        let mut redacted = ev.clone();
                        if let Some(obj) = redacted.as_object_mut() {
                            obj.insert("cardInstanceId".to_string(), Value::Null);
                            obj.insert("cardNumber".to_string(), Value::Null);
                        }
                        return redacted;
                    }
                }
            }
            ev.clone()
        })
        .collect();

    let mut state_val = serde_json::to_value(&*state).expect("serialize state");
    if let Some(obj) = state_val.as_object_mut() {
        obj.remove("events");
    }
    let state_hash = hash_state(&state_val);

    let mut root = Map::new();
    root.insert("gameId".to_string(), json!(state.game_id));
    root.insert("revision".to_string(), json!(state.revision));
    root.insert("viewer".to_string(), json!(viewer_s));
    root.insert("turn".to_string(), json!(state.turn));
    root.insert(
        "activePlayer".to_string(),
        json!(state.active_player.as_str()),
    );
    root.insert("turnPlayer".to_string(), json!(turn_player.as_str()));
    root.insert("phase".to_string(), json!(phase_str(state.phase)));
    root.insert(
        "winner".to_string(),
        json!(state.winner.map(|w| w.as_str())),
    );
    root.insert("resultReason".to_string(), reason_json(state.result_reason));
    if let Some(ref lim) = state.time_limit {
        let final_turn = lim.turns + TIME_LIMIT_ADDITIONAL_TURNS;
        let called = state.turn >= lim.turns;
        let turns_left = if called {
            json!(final_turn.saturating_sub(state.turn))
        } else {
            Value::Null
        };
        root.insert(
            "timeLimit".to_string(),
            json!({
                "calledOnTurn": lim.turns,
                "finalTurn": final_turn,
                "called": called,
                "turnsLeft": turns_left,
                "decidedBy": procedure_json(lim.decided_by),
            }),
        );
    }
    root.insert("self".to_string(), Value::Object(self_map));
    root.insert("opponent".to_string(), Value::Object(opp_map));
    root.insert("activeBattle".to_string(), active_battle);
    root.insert(
        "pendingTriggerCardNumber".to_string(),
        json!(pending_trigger_cn),
    );
    root.insert("cardFacts".to_string(), Value::Object(card_facts));
    root.insert("legalActions".to_string(), Value::Array(legal_actions));
    root.insert("publicEvents".to_string(), Value::Array(public_events));
    root.insert("stateHash".to_string(), json!(state_hash));
    Value::Object(root)
}
