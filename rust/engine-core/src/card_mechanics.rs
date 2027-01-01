use crate::bundle::{
    OnKoEntry, ReactionBy, ReactionController, ReactionRule, ReactionSignal, WhenAttackingEntry,
    WhenAttackingProgram, WhenRestedSource,
};
use crate::card_db::CardDb;
use crate::don::field_don_count;
use crate::mechanic_choices::{get_mechanic_choice_options, order_reaction_options};
use crate::mechanic_conditions::condition_matches;
use crate::mechanic_dsl::{
    CardZone, MechanicContext, MechanicEffect, MechanicExecution, MechanicInvocation,
    MechanicPendingChoice, MechanicProgram, MechanicSignal, PlayerId, SourceSnapshot,
};
use crate::mechanic_exec::execute_mechanic_program;
use crate::model::{CardInstance, GameState};
use crate::static_eval::{effects_negated, on_play_effects_negated};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub fn source_snapshot_for(
    state: &GameState,
    player_id: PlayerId,
    instance_id: &str,
) -> Option<SourceSnapshot> {
    let p = state.players.get(player_id);
    if let Some(bc) = p.board.iter().find(|c| c.instance_id == instance_id) {
        return Some(SourceSnapshot::Board(Box::new(bc.clone())));
    }
    if let Some(ref st) = p.stage {
        if st.instance_id == instance_id {
            return Some(SourceSnapshot::Stage(Box::new(st.clone())));
        }
    }
    None
}

pub struct MechanicDispatchResult {
    pub pending: Option<MechanicPendingChoice>,
    pub invocation: Option<MechanicInvocation>,
    pub continuations: Vec<MechanicInvocation>,
    pub events: Vec<Value>,
}

pub fn get_when_attacking_program(card_number: &str, db: &CardDb) -> Option<WhenAttackingProgram> {
    match db.when_attacking.get(card_number)? {
        WhenAttackingEntry::Wrapped(w) => Some((**w).clone()),
        WhenAttackingEntry::Bare(b) => Some(WhenAttackingProgram {
            once_per_turn: false,
            once_per_turn_key: None,
            requires: None,
            program: (**b).clone(),
        }),
    }
}

pub fn get_on_ko_mechanic_program(
    card_number: &str,
    cause: &str,
    by_own_effect: bool,
    db: &CardDb,
) -> Option<MechanicProgram> {
    match db.on_ko.get(card_number)? {
        OnKoEntry::Bare(p) => Some(p.clone()),
        OnKoEntry::Wrapped(w) => {
            if w.effect_only.unwrap_or(false) && cause == "battle" {
                return None;
            }
            if w.opponent_effect_only && (cause == "battle" || by_own_effect) {
                return None;
            }
            Some(w.program.clone())
        }
    }
}

pub fn get_trigger_mechanic_program(card_number: &str, db: &CardDb) -> Option<MechanicProgram> {
    let prog = db.trigger.get(card_number)?;
    Some(as_activated_trigger(prog.clone()))
}

fn as_activated_trigger(program: MechanicProgram) -> MechanicProgram {
    if let MechanicEffect::If {
        ref condition,
        ref then,
        ref else_branch,
    } = program.effect
    {
        if else_branch.is_none()
            && matches!(condition, crate::mechanic_dsl::MechanicCondition::FieldDon { .. })
        {
            if let MechanicEffect::Optional { ref effect, .. } = **then {
                return MechanicProgram {
                    effect: MechanicEffect::If {
                        condition: condition.clone(),
                        then: effect.clone(),
                        else_branch: None,
                    },
                    runs_on_play: program.runs_on_play,
                };
            }
        }
    }
    program
}

pub fn program_can_act(
    state: &GameState,
    context: &MechanicContext,
    program: &MechanicProgram,
    db: &CardDb,
    bindings: Option<&BTreeMap<String, Vec<String>>>,
) -> bool {
    let mut probe = state.clone();
    let before = serde_json::to_value(&probe).ok();
    let init_bindings = bindings.cloned().unwrap_or_default();
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        execute_mechanic_program(&mut probe, context.clone(), program, db, init_bindings)
    }));
    let Ok(result) = res else {
        return false;
    };
    if !result.events.is_empty() || !result.signals.is_empty() {
        return true;
    }
    if let Some(ref pending) = result.pending {
        return get_mechanic_choice_options(&probe, pending, db)
            .iter()
            .any(|o| o != "done");
    }
    let after = serde_json::to_value(&probe).ok();
    before != after
}

pub fn trigger_program_can_act(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    db: &CardDb,
) -> bool {
    let Some(program) = get_trigger_mechanic_program(&card.card_number, db) else {
        return false;
    };
    if matches!(program.effect, MechanicEffect::Draw { .. }) {
        return true;
    }
    if matches!(program.effect, MechanicEffect::Choose { min: 0, .. }) {
        return true;
    }
    program_can_act(
        state,
        &MechanicContext {
            source_player_id: player_id,
            source: card.clone(),
            via_trigger: None,
            source_snapshot: None,
        },
        &program,
        db,
        None,
    )
}

pub fn when_rested_invocation(
    state: &GameState,
    owner_id: PlayerId,
    card: &CardInstance,
    rested_by: Option<(PlayerId, bool)>,
    db: &CardDb,
) -> Option<MechanicInvocation> {
    let entry = db.when_rested.get(&card.card_number)?;
    if effects_negated(state, &card.instance_id, db) {
        return None;
    }
    if entry.your_turn_only && state.turn_player_id != owner_id {
        return None;
    }
    if let Some(src_req) = entry.source {
        let (source_player_id, source_is_character) = rested_by?;
        if source_player_id == owner_id {
            return None;
        }
        if src_req == WhenRestedSource::OpponentCharacterEffect && !source_is_character {
            return None;
        }
    }
    Some(MechanicInvocation {
        context: MechanicContext {
            source_player_id: owner_id,
            source: card.clone(),
            via_trigger: None,
            source_snapshot: source_snapshot_for(state, owner_id, &card.instance_id),
        },
        program: entry.program.clone(),
        bindings: None,
        automatic: None,
        declinable: None,
        order_group: None,
        on_field: None,
        during_effect: None,
        answers_own_exit: None,
    })
}

pub fn on_block_invocation(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    db: &CardDb,
) -> Option<(MechanicInvocation, String)> {
    let entry = db.on_block.get(&card.card_number)?;
    if effects_negated(state, &card.instance_id, db) {
        return None;
    }
    let player = state.players.get(player_id);
    if let Some(ref req) = entry.requires {
        if req.hand_cards.is_some_and(|h| (player.hand.len() as i64) < h)
            || req.active_don.is_some_and(|a| (player.active_don.len() as i64) < a)
            || req.field_don.is_some_and(|f| (field_don_count(state, player_id) as i64) < f)
        {
            return None;
        }
    }
    let key = format!("{}:{}:{}:on-block", state.turn, player_id.as_str(), card.instance_id);
    if entry.once_per_turn && state.once_per_turn.iter().any(|k| k == &key) {
        return None;
    }
    Some((
        MechanicInvocation {
            context: MechanicContext {
                source_player_id: player_id,
                source: card.clone(),
                via_trigger: None,
            source_snapshot: source_snapshot_for(state, player_id, &card.instance_id),
            },
            program: entry.program.clone(),
            bindings: None,
            automatic: None,
            declinable: None,
            order_group: None,
            on_field: None,
            during_effect: None,
            answers_own_exit: None,
        },
        key,
    ))
}

pub fn once_key_of(effect: Option<&MechanicEffect>) -> Option<String> {
    if let Some(MechanicEffect::Sequence { effects }) = effect {
        if let Some(MechanicEffect::SpendOncePerTurn { key }) = effects.first() {
            return Some(key.clone());
        }
    }
    None
}

fn once_program(rule: &ReactionRule, key: String) -> MechanicProgram {
    let spend = MechanicEffect::SpendOncePerTurn { key };
    let prog = &rule.program;
    if !rule.optional_activation.unwrap_or(false)
        && !matches!(prog.effect, MechanicEffect::Optional { .. })
    {
        return MechanicProgram {
            effect: MechanicEffect::Sequence {
                effects: vec![spend, prog.effect.clone()],
            },
            runs_on_play: prog.runs_on_play,
        };
    }
    let (body, chooser) = match &prog.effect {
        MechanicEffect::Optional { effect, chooser } => ((**effect).clone(), *chooser),
        other => (other.clone(), None),
    };
    MechanicProgram {
        effect: MechanicEffect::Optional {
            effect: Box::new(MechanicEffect::Sequence {
                effects: vec![spend, body],
            }),
            chooser,
        },
        runs_on_play: prog.runs_on_play,
    }
}

pub fn order_simultaneous(
    state: &GameState,
    invocations: Vec<MechanicInvocation>,
) -> Vec<MechanicInvocation> {
    let tp = state.turn_player_id;
    let mut ordered: Vec<MechanicInvocation> = Vec::with_capacity(invocations.len());
    let mut second = Vec::new();
    for inv in invocations {
        if inv.context.source_player_id == tp {
            ordered.push(inv);
        } else {
            second.push(inv);
        }
    }
    ordered.extend(second);
    for pid in [tp, tp.opponent()] {
        let group_idxs: Vec<usize> = ordered
            .iter()
            .enumerate()
            .filter(|(_, inv)| inv.context.source_player_id == pid)
            .map(|(i, _)| i)
            .collect();
        let cards: HashSet<&str> = group_idxs
            .iter()
            .map(|&i| ordered[i].context.source.card_number.as_str())
            .collect();
        if cards.len() < 2 {
            continue;
        }
        let ids: Vec<&str> = group_idxs
            .iter()
            .map(|&i| ordered[i].context.source.instance_id.as_str())
            .collect();
        let id = format!("{}:{}:{}", state.revision, pid.as_str(), ids.join(","));
        for i in group_idxs {
            ordered[i].order_group = Some(id.clone());
        }
    }
    ordered
}

fn departed_card_base_power(
    state: &GameState,
    owner_id: PlayerId,
    card: &CardInstance,
    db: &CardDb,
) -> Option<i64> {
    crate::static_eval::departed_card_base_power(state, owner_id, card, db)
}

pub fn get_mechanic_signal_invocations(
    state: &GameState,
    signals: &[MechanicSignal],
    include_on_ko: bool,
    db: &CardDb,
    include_on_play: bool,
) -> Vec<MechanicInvocation> {
    let mut invocations: Vec<MechanicInvocation> = Vec::new();
    for signal in signals {
        match signal {
            MechanicSignal::CardPlayed { card, player_id, .. } => {
                if effects_negated(state, &card.instance_id, db) {
                    continue;
                }
                if include_on_play && !on_play_effects_negated(state, *player_id, db) {
                    if let Some(prog) = db.on_play.get(&card.card_number) {
                        invocations.push(MechanicInvocation {
                            context: MechanicContext {
                                source_player_id: *player_id,
                                source: card.clone(),
                                via_trigger: None,
            source_snapshot: None,
                            },
                            program: prog.clone(),
                            bindings: None,
                            automatic: None,
                            declinable: None,
                            order_group: None,
                            on_field: Some(true),
                            during_effect: None,
                            answers_own_exit: None,
                        });
                    }
                }
            }
            MechanicSignal::CardRested {
                card,
                owner_id,
                source_player_id,
                source_is_character,
            } => {
                if effects_negated(state, &card.instance_id, db) {
                    continue;
                }
                if let Some(mut inv) = when_rested_invocation(
                    state,
                    *owner_id,
                    card,
                    Some((*source_player_id, *source_is_character)),
                    db,
                ) {
                    // TS `rest` / `update` emit plain `{ instanceId, cardNumber }` on `card-rested` signals.
                    inv.context.source_snapshot = None;
                    inv.automatic = Some(true);
                    invocations.push(inv);
                }
            }
            MechanicSignal::CardMoved {
                card,
                card_snapshot,
                owner_id,
                from,
                ko,
                source_player_id,
                ..
            } => {
                if effects_negated(state, &card.instance_id, db) {
                    continue;
                }
                if include_on_ko && *from == CardZone::Board && *ko {
                    let by_own = *source_player_id == Some(*owner_id);
                    if let Some(prog) = get_on_ko_mechanic_program(&card.card_number, "effect", by_own, db) {
                        invocations.push(MechanicInvocation {
                            context: MechanicContext {
                                source_player_id: *owner_id,
                                source: card.clone(),
                                via_trigger: None,
                                source_snapshot: card_snapshot.clone(),
                            },
                            program: prog,
                            bindings: None,
                            automatic: Some(true),
                            declinable: None,
                            order_group: None,
                            on_field: None,
                            during_effect: None,
                            answers_own_exit: None,
                        });
                    }
                }
            }
            _ => {}
        }
    }

    let turn_player_id = state.turn_player_id;
    let mut offered_keys: HashSet<String> = HashSet::new();
    let empty_bindings = BTreeMap::new();
    let mut candidate_rules: Vec<usize> = Vec::new();
    for signal in signals {
        for pid in [PlayerId::P1, PlayerId::P2] {
            let p = state.players.get(pid);
            candidate_rules.clear();
            if let Some(idxs) = db.reaction_rules_by_card.get(&p.leader_card_number) {
                candidate_rules.extend_from_slice(idxs);
            }
            if let Some(ref st) = p.stage {
                if let Some(idxs) = db.reaction_rules_by_card.get(&st.card_number) {
                    candidate_rules.extend_from_slice(idxs);
                }
            }
            for c in &p.board {
                if let Some(idxs) = db.reaction_rules_by_card.get(&c.card_number) {
                    candidate_rules.extend_from_slice(idxs);
                }
            }
            if let MechanicSignal::CardMoved {
                card,
                owner_id,
                from: CardZone::Board,
                ..
            } = signal
            {
                if *owner_id == pid {
                    if let Some(idxs) = db.reaction_rules_by_card.get(&card.card_number) {
                        candidate_rules.extend_from_slice(idxs);
                    }
                }
            }
            if candidate_rules.len() > 1 {
                candidate_rules.sort_unstable();
                candidate_rules.dedup();
            }
            for &rule_idx in &candidate_rules {
                let rule = &db.reaction_rules[rule_idx];
                let mut sources: Vec<(CardInstance, bool, usize, Option<SourceSnapshot>)> = match rule.controller {
                    ReactionController::Leader => {
                        if p.leader_card_number == rule.card_number {
                            vec![(
                                CardInstance {
                                    instance_id: format!("{}-leader", pid.as_str()),
                                    card_number: rule.card_number.clone(),
                                    face_up: None,
                                },
                                false,
                                p.leader_attached_don.len(),
                                None,
                            )]
                        } else {
                            Vec::new()
                        }
                    }
                    ReactionController::Stage => match &p.stage {
                        Some(st) if st.card_number == rule.card_number => vec![(
                            CardInstance {
                                instance_id: st.instance_id.clone(),
                                card_number: st.card_number.clone(),
                                face_up: st.face_up,
                            },
                            false,
                            0,
                            None,
                        )],
                        _ => Vec::new(),
                    },
                    ReactionController::Board => p
                        .board
                        .iter()
                        .filter(|c| c.card_number == rule.card_number)
                        .map(|c| {
                            (
                                CardInstance {
                                    instance_id: c.instance_id.clone(),
                                    card_number: c.card_number.clone(),
                                    face_up: c.face_up,
                                },
                                false,
                                c.attached_don.as_ref().map_or(0, Vec::len),
                                None,
                            )
                        })
                        .collect(),
                };
                if rule.answers_own_exit.unwrap_or(false) {
                    if let MechanicSignal::CardMoved {
                        card,
                        card_snapshot,
                        owner_id,
                        from: CardZone::Board,
                        ..
                    } = signal
                    {
                        if *owner_id == pid
                            && card.card_number == rule.card_number
                            && !sources.iter().any(|(s, _, _, _)| s.instance_id == card.instance_id)
                        {
                            let attached_len = card_snapshot
                                .as_ref()
                                .map_or(0, SourceSnapshot::attached_don_len);
                            sources.push((card.clone(), true, attached_len, card_snapshot.clone()));
                        }
                    }
                }
                sources.retain(|(s, _, _, _)| !effects_negated(state, &s.instance_id, db));
                if sources.is_empty() {
                    continue;
                }
                if (rule.own_turn && turn_player_id != pid)
                    || (rule.opponent_turn.unwrap_or(false) && turn_player_id == pid)
                    || rule.max_hand_size.is_some_and(|m| (p.hand.len() as i64) > m)
                    || rule
                        .leader_attached_don
                        .is_some_and(|m| (p.leader_attached_don.len() as i64) < m)
                {
                    continue;
                }
                let matched_signal = match (signal, &rule.signal) {
                    (
                        MechanicSignal::CardPlayed {
                            card,
                            player_id: spid,
                            by_source_category,
                        },
                        ReactionSignal::CardPlayed {
                            category,
                            played_by,
                            min_base_cost,
                            has_trigger,
                            by_source_category: req_bsc,
                        },
                    ) => {
                        let def = db.require(&card.card_number);
                        let want_pid = match played_by {
                            ReactionBy::Self_ => pid,
                            ReactionBy::Opponent => pid.opponent(),
                        };
                        *spid == want_pid
                            && CardDb::category_str(def.category) == category.as_str()
                            && min_base_cost.is_none_or(|m| def.cost.unwrap_or(0) >= m)
                            && has_trigger.is_none_or(|ht| def.rules.has_trigger == ht)
                            && req_bsc.as_ref().is_none_or(|b| by_source_category.as_deref() == Some(b.as_str()))
                    }
                    (
                        MechanicSignal::CardMoved {
                            card,
                            card_snapshot,
                            owner_id,
                            from,
                            to,
                            source_card_number,
                            source_player_id,
                            by_leader_attack,
                            ko,
                        },
                        ReactionSignal::CardMoved {
                            from: r_from,
                            to: r_to,
                            ko: r_ko,
                            source_type,
                            source_leader_name,
                            moved_type,
                            moved_type_including,
                            moved_any_of_types,
                            moved_min_power,
                            moved_attribute,
                            moved_lacks_keyword,
                            moved_owner,
                            by_source,
                            by_leader_attack: r_bla,
                        },
                    ) => {
                        let def = db.require(&card.card_number);
                        let ok = *from == *r_from
                            && *to != *from
                            && r_to.is_none_or(|rt| *to == rt)
                            && (*r_ko != Some(true) || *ko)
                            && moved_owner.is_none_or(|mo| match mo {
                                ReactionBy::Self_ => *owner_id == pid,
                                ReactionBy::Opponent => *owner_id != pid,
                            })
                            && moved_type.as_deref().is_none_or(|t| db.has_card_type(&card.card_number, t))
                            && moved_type_including.as_deref().is_none_or(|t| db.has_card_type_including(&card.card_number, t))
                            && moved_any_of_types.as_ref().is_none_or(|ts| ts.iter().any(|t| db.has_card_type(&card.card_number, t)))
                            && moved_min_power.is_none_or(|mp| {
                                let pval = if *from == CardZone::Board {
                                    departed_card_base_power(state, *owner_id, card, db)
                                } else {
                                    def.power
                                };
                                pval.unwrap_or(0) >= mp
                            })
                            && moved_attribute.as_deref().is_none_or(|attr| {
                                db.card_attributes(def).contains(&attr)
                            })
                            // The keyword as the card had it when it left: a negated card has
                            // lost its own [Blocker] but keeps one another card gave it
                            // (Bandai Q&A EB05-010#1-#3).
                            && moved_lacks_keyword.is_none_or(|kw| match card_snapshot {
                                Some(crate::mechanic_dsl::SourceSnapshot::Board(bc)) => {
                                    !crate::static_eval::has_keyword(state, *owner_id, bc, kw, db)
                                }
                                _ => !def.rules.keywords.contains(&kw),
                            })
                            && source_type.as_deref().is_none_or(|st| {
                                source_card_number
                                    .as_deref()
                                    .is_some_and(|scn| db.has_card_type(scn, st))
                            })
                            && source_leader_name.as_deref().is_none_or(|sln| {
                                *source_player_id == Some(pid)
                                    && source_card_number.as_deref() == Some(p.leader_card_number.as_str())
                                    && db.require(&p.leader_card_number).category == crate::static_dsl::CardCategory::Leader
                                    && db.has_card_name(&p.leader_card_number, sln)
                            })
                            && by_source.is_none_or(|bs| match bs {
                                ReactionBy::Self_ => *source_player_id == Some(pid),
                                ReactionBy::Opponent => source_player_id.is_some_and(|sp| sp != pid),
                            })
                            && (*r_bla != Some(true) || *by_leader_attack);
                        ok
                    }
                    (
                        MechanicSignal::EventActivated { player_id: spid },
                        ReactionSignal::EventActivated { activated_by },
                    ) => {
                        let want = match activated_by {
                            ReactionBy::Self_ => pid,
                            ReactionBy::Opponent => pid.opponent(),
                        };
                        *spid == want
                    }
                    (
                        MechanicSignal::BlockerActivated { player_id: spid },
                        ReactionSignal::BlockerActivated { activated_by },
                    ) => {
                        let want = match activated_by {
                            ReactionBy::Self_ => pid,
                            ReactionBy::Opponent => pid.opponent(),
                        };
                        *spid == want
                    }
                    (
                        MechanicSignal::CardRested { source_player_id, .. },
                        ReactionSignal::CardRested { rested_by },
                    ) => {
                        let want = match rested_by {
                            ReactionBy::Self_ => pid,
                            ReactionBy::Opponent => pid.opponent(),
                        };
                        *source_player_id == want
                    }
                    (MechanicSignal::TriggerActivated { .. }, ReactionSignal::TriggerActivated {}) => true,
                    (
                        MechanicSignal::DonReturned { player_id: spid, count },
                        ReactionSignal::DonReturned { min_count, .. },
                    ) => *spid == pid && *count >= min_count.unwrap_or(1),
                    (
                        MechanicSignal::CardDrawn { player_id: spid, .. },
                        ReactionSignal::CardDrawn { drawn_by },
                    ) => {
                        let want = match drawn_by {
                            ReactionBy::Self_ => pid,
                            ReactionBy::Opponent => pid.opponent(),
                        };
                        *spid == want
                    }
                    _ => false,
                };
                if !matched_signal {
                    continue;
                }
                let per_copy =
                    rule.once_per_copy.unwrap_or(false) || rule.controller == ReactionController::Board;
                let key = format!("{}:{}:{}:reaction", state.turn, pid.as_str(), rule.card_number);
                if rule.once_per_turn && !per_copy && state.once_per_turn.iter().any(|k| k == &key) {
                    continue;
                }
                if let Some(ref cond) = rule.condition {
                    let ctx = MechanicContext {
                        source_player_id: pid,
                        source: sources[0].0.clone(),
                        via_trigger: None,
            source_snapshot: None,
                    };
                    if !condition_matches(state, &ctx, cond, &empty_bindings, db) {
                        continue;
                    }
                }
                for (source, is_exited, attached_len, exited_snap) in sources {
                    let copy_key = format!("{}:{}:{}:reaction", state.turn, pid.as_str(), source.instance_id);
                    if rule.once_per_turn && per_copy && state.once_per_turn.iter().any(|k| k == &copy_key) {
                        continue;
                    }
                    if let Some(sad) = rule.source_attached_don {
                        if (attached_len as i64) < sad {
                            continue;
                        }
                    }
                    let use_key = if per_copy { copy_key } else { key.clone() };
                    if rule.once_per_turn && !offered_keys.insert(use_key.clone()) {
                        continue;
                    }
                    let snap = if is_exited {
                        exited_snap
                    } else {
                        source_snapshot_for(state, pid, &source.instance_id)
                    };
                    invocations.push(MechanicInvocation {
                        context: MechanicContext {
                            source_player_id: pid,
                            source,
                            via_trigger: None,
                            source_snapshot: snap,
                        },
                        program: if rule.once_per_turn {
                            once_program(rule, use_key)
                        } else {
                            rule.program.clone()
                        },
                        bindings: None,
                        automatic: Some(true),
                        declinable: if rule.once_per_turn {
                            Some(rule.program.clone())
                        } else {
                            None
                        },
                        order_group: None,
                        on_field: None,
                        during_effect: None,
                        answers_own_exit: if is_exited { Some(true) } else { None },
                    });
                }
            }
        }
    }
    order_simultaneous(state, invocations)
}

fn is_field_reaction(inv: &MechanicInvocation, db: &CardDb) -> bool {
    let prog = inv.declinable.as_ref().unwrap_or(&inv.program);
    db.reaction_rules.iter().any(|r| {
        r.controller != ReactionController::Leader
            && r.card_number == inv.context.source.card_number
            && r.program == *prog
    })
}

fn left_field_before_activating(state: &GameState, inv: &MechanicInvocation, db: &CardDb) -> bool {
    if inv.on_field != Some(true) {
        if !inv.automatic.unwrap_or(false) {
            return false;
        }
        if inv.answers_own_exit.unwrap_or(false) {
            return false;
        }
        if !is_field_reaction(inv, db) {
            return false;
        }
    }
    let p = state.players.get(inv.context.source_player_id);
    let iid = &inv.context.source.instance_id;
    !p.board.iter().any(|c| c.instance_id == *iid)
        && p.stage.as_ref().is_none_or(|s| s.instance_id != *iid)
}

pub fn during_effect(mut inv: MechanicInvocation) -> MechanicInvocation {
    inv.during_effect = Some(true);
    inv
}

pub fn without_during_effect(mut inv: MechanicInvocation) -> MechanicInvocation {
    inv.during_effect = None;
    inv
}

fn take_order_group(
    queue: &mut Vec<MechanicInvocation>,
) -> Option<(MechanicPendingChoice, MechanicInvocation)> {
    let head = queue.first()?;
    let og = head.order_group.as_ref()?.clone();
    let mut end = 1;
    while end < queue.len() && queue[end].order_group.as_ref() == Some(&og) {
        end += 1;
    }
    if order_reaction_options(&queue[..end]).len() < 2 {
        for inv in &mut queue[..end] {
            inv.order_group = None;
        }
        return None;
    }
    let group: Vec<MechanicInvocation> = queue.drain(0..end).collect();
    let first = group[0].clone();
    Some((
        MechanicPendingChoice::OrderReactions {
            execution: Box::new(MechanicExecution {
                context: first.context.clone(),
                bindings: BTreeMap::new(),
                queue: Vec::new(),
            }),
            reactions: group,
        },
        first,
    ))
}

pub fn dispatch_mechanic_invocations(
    state: &mut GameState,
    queued: Vec<MechanicInvocation>,
    db: &CardDb,
) -> MechanicDispatchResult {
    let mut continuations: Vec<MechanicInvocation> = queued
        .into_iter()
        .filter(|inv| !left_field_before_activating(state, inv, db))
        .map(without_during_effect)
        .collect();
    let mut events = Vec::new();
    while !continuations.is_empty() {
        if state
            .pending_trigger
            .as_ref()
            .is_some_and(|t| t.from_effect.unwrap_or(false))
        {
            state
                .pending_continuations
                .get_or_insert_with(Vec::new)
                .extend(continuations);
            return MechanicDispatchResult {
                pending: None,
                invocation: None,
                continuations: Vec::new(),
                events,
            };
        }
        if let Some((pending, invocation)) = take_order_group(&mut continuations) {
            return MechanicDispatchResult {
                pending: Some(pending),
                invocation: Some(invocation),
                continuations,
                events,
            };
        }
        let inv = continuations.remove(0);
        let once_key = if inv.declinable.is_some() {
            let eff = match &inv.program.effect {
                MechanicEffect::Optional { effect, .. } => effect.as_ref(),
                other => other,
            };
            once_key_of(Some(eff))
        } else {
            None
        };
        if let Some(ref ok) = once_key {
            if state.once_per_turn.iter().any(|k| k == ok) {
                continue;
            }
        }
        if let Some(ref decl) = inv.declinable {
            if !program_can_act(state, &inv.context, decl, db, inv.bindings.as_ref()) {
                if let Some(ok) = once_key {
                    if !matches!(inv.program.effect, MechanicEffect::Optional { .. }) {
                        state.once_per_turn.push(ok);
                    }
                }
                continue;
            }
        }
        let result = execute_mechanic_program(
            state,
            inv.context.clone(),
            &inv.program,
            db,
            inv.bindings.clone().unwrap_or_default(),
        );
        if inv.automatic.unwrap_or(false) && inv.declinable.is_none() && !result.events.is_empty() {
            events.push(serde_json::json!({
                "type": "ability-triggered",
                "playerId": inv.context.source_player_id.as_str(),
                "sourceCardNumber": inv.context.source.card_number,
                "sourceInstanceId": inv.context.source.instance_id,
            }));
        }
        events.extend(result.events);
        let raised = get_mechanic_signal_invocations(state, &result.signals, true, db, true);
        if let Some(pending) = result.pending {
            continuations.extend(raised.into_iter().map(during_effect));
            return MechanicDispatchResult {
                pending: Some(pending),
                invocation: Some(inv),
                continuations,
                events,
            };
        }
        continuations.extend(raised);
    }
    MechanicDispatchResult {
        pending: None,
        invocation: None,
        continuations: Vec::new(),
        events,
    }
}

pub fn dispatch_mechanic_signals(
    state: &mut GameState,
    signals: &[MechanicSignal],
    db: &CardDb,
) -> MechanicDispatchResult {
    let invs = get_mechanic_signal_invocations(state, signals, true, db, true);
    dispatch_mechanic_invocations(state, invs, db)
}

pub fn apply_mechanic_reactions(
    state: &mut GameState,
    signals: &[MechanicSignal],
    db: &CardDb,
) -> MechanicDispatchResult {
    let invs = get_mechanic_signal_invocations(state, signals, false, db, true);
    dispatch_mechanic_invocations(state, invs, db)
}
