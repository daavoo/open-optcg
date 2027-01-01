use crate::base_power::stored_base_power;
use crate::bundle::{
    CardDefinition, DonCountRead, RemovalImmunity, StaticAbility, StaticScope,
};
use crate::card_db::CardDb;
use crate::don::field_don_count;
use crate::mechanic_dsl::{Keyword, PlayerId};
use crate::model::{BoardCard, CardInstance, GameState};
use crate::static_dsl::{
    CardCategory, LeaderPowerMode, StaticAttackerFilter, StaticBoardFilter, StaticCmp,
    StaticCondition, StaticCostRead, StaticDefFilter, StaticNumExpr, StaticPlayer,
    StaticPlayerOrEither, StaticPowerRead, StaticSetBaseExpr, StaticValueExpr, StaticZone,
};
use std::collections::HashSet;

pub struct StaticBattleKoAttacker<'a> {
    pub is_leader: bool,
    pub card_number: &'a str,
    pub attributes: Vec<&'a str>,
}

pub struct StaticEvalContext<'a> {
    pub state: &'a GameState,
    pub player_id: PlayerId,
    pub card: &'a CardInstance,
    pub board_card: Option<&'a BoardCard>,
    pub is_leader: bool,
    pub db: &'a CardDb,
    pub source_owner_id: Option<PlayerId>,
    pub attacker: Option<&'a StaticBattleKoAttacker<'a>>,
    pub target_card_number: Option<&'a str>,
}

impl<'a> StaticEvalContext<'a> {
    fn resolve_player(&self, player: StaticPlayer) -> PlayerId {
        match player {
            StaticPlayer::Self_ => self.player_id,
            StaticPlayer::Opponent => self.player_id.opponent(),
            StaticPlayer::SourceOwner => self.source_owner_id.unwrap_or(self.player_id),
        }
    }

    fn with_source_owner(&self, owner: PlayerId) -> StaticEvalContext<'a> {
        StaticEvalContext {
            state: self.state,
            player_id: self.player_id,
            card: self.card,
            board_card: self.board_card,
            is_leader: self.is_leader,
            db: self.db,
            source_owner_id: Some(owner),
            attacker: self.attacker,
            target_card_number: self.target_card_number,
        }
    }
}

fn source_owner_for(ability: &StaticAbility, player_id: PlayerId) -> PlayerId {
    match ability.scope {
        StaticScope::OpponentAura
        | StaticScope::OpponentBoardAura
        | StaticScope::OpponentStageAura => player_id.opponent(),
        _ => player_id,
    }
}

fn compare(left: i64, op: StaticCmp, right: i64) -> bool {
    match op {
        StaticCmp::Eq => left == right,
        StaticCmp::Neq => left != right,
        StaticCmp::Gt => left > right,
        StaticCmp::Gte => left >= right,
        StaticCmp::Lt => left < right,
        StaticCmp::Lte => left <= right,
    }
}

pub fn matches_def_filter(
    db: &CardDb,
    def: &CardDefinition,
    filter: &StaticDefFilter,
    base_power: Option<i64>,
) -> bool {
    matches_def_filter_with_trigger(db, def, filter, base_power, def.rules.has_trigger)
}

// A card whose effects are negated is no longer treated as having a [Trigger]
// while it is on the field (Bandai Q&A OP05-002#2, OP17-116#1), so a filter
// that reads a field card passes whether its [Trigger] is live, not printed.
pub fn field_card_has_trigger(
    state: &GameState,
    instance_id: &str,
    def: &CardDefinition,
    db: &CardDb,
) -> bool {
    def.rules.has_trigger && !effects_negated(state, instance_id, db)
}

pub fn matches_def_filter_with_trigger(
    db: &CardDb,
    def: &CardDefinition,
    filter: &StaticDefFilter,
    base_power: Option<i64>,
    has_trigger: bool,
) -> bool {
    if let Some(ref cn) = filter.card_number {
        if &def.card_number != cn {
            return false;
        }
    }
    if let Some(cat) = filter.category {
        if def.category != cat {
            return false;
        }
    }
    if let Some(ref colors) = filter.colors_any {
        if !colors.iter().any(|c| def.colors.contains(c)) {
            return false;
        }
    }
    if let Some(ref colors) = filter.colors_not {
        if colors.iter().any(|c| def.colors.contains(c)) {
            return false;
        }
    }
    if let Some(ref types) = filter.types_any {
        if !types.iter().any(|t| db.has_card_type(&def.card_number, t)) {
            return false;
        }
    }
    if let Some(ref types) = filter.types_all {
        if !types.iter().all(|t| db.has_card_type(&def.card_number, t)) {
            return false;
        }
    }
    if let Some(ref types) = filter.types_not {
        if types.iter().any(|t| db.has_card_type(&def.card_number, t)) {
            return false;
        }
    }
    if let Some(ref texts) = filter.types_including_any {
        if !texts
            .iter()
            .any(|t| db.has_card_type_including(&def.card_number, t))
        {
            return false;
        }
    }
    if let Some(ref texts) = filter.types_including_not {
        if texts
            .iter()
            .any(|t| db.has_card_type_including(&def.card_number, t))
        {
            return false;
        }
    }
    if let Some(ref names) = filter.names_any {
        if !names.iter().any(|n| db.has_card_name(&def.card_number, n)) {
            return false;
        }
    }
    if let Some(ref names) = filter.names_not {
        if names.iter().any(|n| db.has_card_name(&def.card_number, n)) {
            return false;
        }
    }
    if let Some(ref needle) = filter.name_includes {
        if !def.name.contains(needle.as_str()) {
            return false;
        }
    }
    if filter.attributes_any.is_some() || filter.attributes_not.is_some() {
        let attrs = db.card_attributes(def);
        if let Some(ref any) = filter.attributes_any {
            if !any.iter().any(|a| attrs.contains(&a.as_str())) {
                return false;
            }
        }
        if let Some(ref not) = filter.attributes_not {
            if not.iter().any(|a| attrs.contains(&a.as_str())) {
                return false;
            }
        }
    }
    if let Some(wanted) = filter.has_trigger {
        if has_trigger != wanted {
            return false;
        }
    }
    let printed_cost = def.cost.unwrap_or(0);
    if let Some(min) = filter.min_printed_cost {
        if printed_cost < min {
            return false;
        }
    }
    if let Some(max) = filter.max_printed_cost {
        if printed_cost > max {
            return false;
        }
    }
    if let Some(eq) = filter.printed_cost_eq {
        if printed_cost != eq {
            return false;
        }
    }
    let printed_power = def.power.unwrap_or(0);
    if let Some(min) = filter.min_printed_power {
        if printed_power < min {
            return false;
        }
    }
    if let Some(max) = filter.max_printed_power {
        if printed_power > max {
            return false;
        }
    }
    if let Some(eq) = filter.printed_power_eq {
        if printed_power != eq {
            return false;
        }
    }
    if filter.min_base_power.is_some() || filter.max_base_power.is_some() {
        let Some(resolved) = base_power.or(def.power) else {
            return false;
        };
        if let Some(min) = filter.min_base_power {
            if resolved < min {
                return false;
            }
        }
        if let Some(max) = filter.max_base_power {
            if resolved > max {
                return false;
            }
        }
    }
    let counter = def.counter.unwrap_or(0);
    if let Some(eq) = filter.counter_eq {
        if counter != eq {
            return false;
        }
    }
    if let Some(max) = filter.max_counter {
        if counter > max {
            return false;
        }
    }
    if let Some(min) = filter.min_counter {
        if counter < min {
            return false;
        }
    }
    true
}

fn continuously_negated(state: &GameState, instance_id: &str, db: &CardDb) -> bool {
    for player_id in [PlayerId::P1, PlayerId::P2] {
        let player = state.players.get(player_id);
        for ability in &db.static_abilities {
            let Some(ref except_type) = ability.negates_own_except_type_including else {
                continue;
            };
            let present = player
                .board
                .iter()
                .any(|card| card.card_number == ability.card_number);
            if !present {
                continue;
            }
            if instance_id == format!("{}-leader", player_id.as_str()) {
                return true;
            }
            if let Some(own) = player.board.iter().find(|c| c.instance_id == instance_id) {
                return !db.has_card_type_including(&own.card_number, except_type);
            }
        }
    }
    false
}

pub fn effects_negated(state: &GameState, instance_id: &str, db: &CardDb) -> bool {
    if state
        .negated_effects
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .any(|entry| entry.instance_id == instance_id && entry.expires_at_turn >= state.turn)
    {
        return true;
    }
    continuously_negated(state, instance_id, db)
}

pub fn leader_effects_negated(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    effects_negated(state, &format!("{}-leader", player_id.as_str()), db)
}

fn board_aura_copies(ability: &StaticAbility, ctx: &StaticEvalContext<'_>) -> usize {
    let target = match ability.scope {
        StaticScope::OpponentBoardAura => ctx.player_id.opponent(),
        _ => ctx.player_id,
    };
    ctx.state
        .players
        .get(target)
        .board
        .iter()
        .filter(|card| {
            card.card_number == ability.card_number
                && !effects_negated(ctx.state, &card.instance_id, ctx.db)
        })
        .count()
}

fn aura_reaches(ability: &StaticAbility, ctx: &StaticEvalContext<'_>) -> bool {
    match ability.scope {
        StaticScope::ControllerAura => {
            ctx.state.players.get(ctx.player_id).leader_card_number == ability.card_number
                && !leader_effects_negated(ctx.state, ctx.player_id, ctx.db)
        }
        StaticScope::OpponentAura => {
            let opp = ctx.player_id.opponent();
            ctx.state.players.get(opp).leader_card_number == ability.card_number
                && !leader_effects_negated(ctx.state, opp, ctx.db)
        }
        StaticScope::StageAura | StaticScope::OpponentStageAura => {
            let target = if ability.scope == StaticScope::OpponentStageAura {
                ctx.player_id.opponent()
            } else {
                ctx.player_id
            };
            ctx.state
                .players
                .get(target)
                .stage
                .as_ref()
                .is_some_and(|stage| {
                    stage.card_number == ability.card_number
                        && !effects_negated(ctx.state, &stage.instance_id, ctx.db)
                })
        }
        StaticScope::BoardAura | StaticScope::OpponentBoardAura => board_aura_copies(ability, ctx) > 0,
        StaticScope::Self_ => false,
    }
}

fn present_auras(state: &GameState, db: &CardDb) -> Vec<usize> {
    let mut found: Vec<usize> = Vec::new();
    let collect = |card_number: &str, found: &mut Vec<usize>| {
        if let Some(idxs) = db.static_non_self_by_card.get(card_number) {
            for &idx in idxs {
                if !found.contains(&idx) {
                    found.push(idx);
                }
            }
        }
    };
    for player_id in [PlayerId::P1, PlayerId::P2] {
        let player = state.players.get(player_id);
        collect(&player.leader_card_number, &mut found);
        if let Some(ref stage) = player.stage {
            collect(&stage.card_number, &mut found);
        }
        for card in &player.board {
            collect(&card.card_number, &mut found);
        }
    }
    found
}

fn abilities_for<'a>(ctx: &StaticEvalContext<'a>) -> Vec<&'a StaticAbility> {
    let mut result: Vec<&'a StaticAbility> = Vec::new();
    if !effects_negated(ctx.state, &ctx.card.instance_id, ctx.db) {
        if let Some(idxs) = ctx.db.static_by_card.get(&ctx.card.card_number) {
            for &idx in idxs {
                let ab = &ctx.db.static_abilities[idx];
                if ab.scope == StaticScope::Self_ {
                    result.push(ab);
                }
            }
        }
    }
    let mut reaching = present_auras(ctx.state, ctx.db);
    reaching.retain(|&idx| aura_reaches(&ctx.db.static_abilities[idx], ctx));
    if reaching.len() > 1 {
        reaching.sort_unstable();
    }
    for idx in reaching {
        let ab = &ctx.db.static_abilities[idx];
        let copies = if matches!(ab.scope, StaticScope::BoardAura | StaticScope::OpponentBoardAura)
        {
            board_aura_copies(ab, ctx)
        } else {
            1
        };
        for _ in 0..copies {
            result.push(ab);
        }
    }
    result
}

fn self_cost_reads(ability: &StaticAbility, ctx: &StaticEvalContext<'_>) -> bool {
    if ability.cost.is_none() {
        return true;
    }
    let player = ctx.state.players.get(ctx.player_id);
    if ability.scope == StaticScope::Self_ && ability.cost_zone.is_some() {
        return player.hand.iter().any(|c| c.instance_id == ctx.card.instance_id);
    }
    player.board.iter().any(|c| c.instance_id == ctx.card.instance_id)
        || player
            .stage
            .as_ref()
            .is_some_and(|s| s.instance_id == ctx.card.instance_id)
}

pub fn base_effective_cost(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    board_card: Option<&BoardCard>,
    db: &CardDb,
) -> i64 {
    let printed = db.require(&card.card_number).cost.unwrap_or(0);
    if effects_negated(state, &card.instance_id, db) {
        return printed;
    }
    let ctx = StaticEvalContext {
        state,
        player_id,
        card,
        board_card,
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let mut total = printed;
    for ab in db.static_for_card(&card.card_number) {
        if ab.scope == StaticScope::Self_ && ab.cost.is_some() && self_cost_reads(ab, &ctx) {
            if let Some(ref expr) = ab.cost {
                total += eval_static_value(
                    expr,
                    &ctx.with_source_owner(source_owner_for(ab, player_id)),
                );
            }
        }
    }
    total
}

fn static_cost_delta_where<F>(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    board_card: Option<&BoardCard>,
    db: &CardDb,
    include: F,
) -> i64
where
    F: Fn(&StaticAbility) -> bool,
{
    let ctx = StaticEvalContext {
        state,
        player_id,
        card,
        board_card,
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let mut total = 0;
    for ab in abilities_for(&ctx) {
        if let Some(ref expr) = ab.cost {
            if include(ab) && self_cost_reads(ab, &ctx) {
                total += eval_static_value(
                    expr,
                    &ctx.with_source_owner(source_owner_for(ab, player_id)),
                );
            }
        }
    }
    total
}

pub fn cost_of(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    board_card: Option<&BoardCard>,
    db: &CardDb,
) -> i64 {
    let printed = db.require(&card.card_number).cost.unwrap_or(0);
    let temporary: i64 = board_card
        .and_then(|b| b.cost_modifiers.as_deref())
        .unwrap_or(&[])
        .iter()
        .filter(|m| m.expires_at_turn >= state.turn)
        .map(|m| m.amount)
        .sum();
    (printed + temporary + static_cost_delta_where(state, player_id, card, board_card, db, |_| true))
        .max(0)
}

fn cost_stays_at_least(
    ctx: &StaticEvalContext<'_>,
    exclude_card_number: &str,
    min: i64,
    delta: i64,
) -> bool {
    let Some(on_board) = ctx
        .state
        .players
        .get(ctx.player_id)
        .board
        .iter()
        .find(|c| c.instance_id == ctx.card.instance_id)
    else {
        return false;
    };
    let printed = ctx.db.require(&ctx.card.card_number).cost.unwrap_or(0);
    let first = static_cost_delta_where(
        ctx.state,
        ctx.player_id,
        ctx.card,
        Some(on_board),
        ctx.db,
        |ab| {
            ab.card_number != exclude_card_number
                && matches!(ab.scope, StaticScope::OpponentAura | StaticScope::OpponentBoardAura)
        },
    );
    if printed + first < min {
        return false;
    }
    let temporary: i64 = on_board
        .cost_modifiers
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|m| m.expires_at_turn >= ctx.state.turn)
        .map(|m| m.amount)
        .sum();
    let all_others = static_cost_delta_where(
        ctx.state,
        ctx.player_id,
        ctx.card,
        Some(on_board),
        ctx.db,
        |ab| ab.card_number != exclude_card_number,
    );
    printed + all_others + temporary + delta >= min
}

fn read_cost(ctx: &StaticEvalContext<'_>, mode: StaticCostRead) -> i64 {
    match mode {
        StaticCostRead::Printed => ctx.db.require(&ctx.card.card_number).cost.unwrap_or(0),
        StaticCostRead::BaseEffective => {
            base_effective_cost(ctx.state, ctx.player_id, ctx.card, ctx.board_card, ctx.db)
        }
        StaticCostRead::Effective => {
            cost_of(ctx.state, ctx.player_id, ctx.card, ctx.board_card, ctx.db)
        }
    }
}

fn read_board_power(
    ctx: &StaticEvalContext<'_>,
    player_id: PlayerId,
    card: &BoardCard,
    mode: StaticPowerRead,
) -> i64 {
    match mode {
        StaticPowerRead::Printed => ctx.db.require(&card.card_number).power.unwrap_or(0),
        StaticPowerRead::StoredBase => stored_base_power(card.base_power_overrides.as_deref(), ctx.state.turn)
            .unwrap_or_else(|| ctx.db.require(&card.card_number).power.unwrap_or(0)),
        StaticPowerRead::Base => {
            let inst = CardInstance {
                instance_id: card.instance_id.clone(),
                card_number: card.card_number.clone(),
                face_up: card.face_up,
            };
            card_base_power(ctx.state, player_id, &inst, Some(card), ctx.db)
                .unwrap_or_else(|| ctx.db.require(&card.card_number).power.unwrap_or(0))
        }
        StaticPowerRead::Board => board_card_power(ctx.state, player_id, card, true, ctx.db),
        StaticPowerRead::BoardOwnTurnDon => board_card_power(
            ctx.state,
            player_id,
            card,
            ctx.state.turn_player_id == player_id,
            ctx.db,
        ),
    }
}

fn matches_board_filter(
    ctx: &StaticEvalContext<'_>,
    player_id: PlayerId,
    card: &BoardCard,
    filter: &StaticBoardFilter,
) -> bool {
    if filter.exclude_self.unwrap_or(false) && card.instance_id == ctx.card.instance_id {
        return false;
    }
    let def = ctx.db.require(&card.card_number);
    let base_power = if filter.def.min_base_power.is_some() || filter.def.max_base_power.is_some() {
        stored_base_power(card.base_power_overrides.as_deref(), ctx.state.turn).or(def.power)
    } else {
        None
    };
    let has_trigger = if filter.def.has_trigger.is_some() {
        field_card_has_trigger(ctx.state, &card.instance_id, def, ctx.db)
    } else {
        def.rules.has_trigger
    };
    if !matches_def_filter_with_trigger(ctx.db, def, &filter.def, base_power, has_trigger) {
        return false;
    }
    if let Some(rested) = filter.rested {
        if card.rested != rested {
            return false;
        }
    }
    let don = card.attached_don.as_ref().map_or(0, Vec::len) as i64;
    if let Some(min) = filter.min_attached_don {
        if don < min {
            return false;
        }
    }
    if let Some(max) = filter.max_attached_don {
        if don > max {
            return false;
        }
    }
    if filter.min_cost.is_some() || filter.max_cost.is_some() || filter.cost_eq.is_some() {
        let inst = CardInstance {
            instance_id: card.instance_id.clone(),
            card_number: card.card_number.clone(),
            face_up: card.face_up,
        };
        let sub_ctx = StaticEvalContext {
            state: ctx.state,
            player_id,
            card: &inst,
            board_card: Some(card),
            is_leader: false,
            db: ctx.db,
            source_owner_id: ctx.source_owner_id,
            attacker: ctx.attacker,
            target_card_number: ctx.target_card_number,
        };
        let cost = read_cost(&sub_ctx, filter.cost_read.unwrap_or(StaticCostRead::Effective));
        if let Some(min) = filter.min_cost {
            if cost < min {
                return false;
            }
        }
        if let Some(max) = filter.max_cost {
            if cost > max {
                return false;
            }
        }
        if let Some(eq) = filter.cost_eq {
            if cost != eq {
                return false;
            }
        }
    }
    if filter.min_power.is_some() || filter.max_power.is_some() {
        let power = read_board_power(
            ctx,
            player_id,
            card,
            filter.power_read.unwrap_or(StaticPowerRead::Board),
        );
        if let Some(min) = filter.min_power {
            if power < min {
                return false;
            }
        }
        if let Some(max) = filter.max_power {
            if power > max {
                return false;
            }
        }
    }
    true
}

fn eval_leader_power(
    ctx: &StaticEvalContext<'_>,
    player_id: PlayerId,
    mode: LeaderPowerMode,
) -> i64 {
    let player = ctx.state.players.get(player_id);
    let override_val = stored_base_power(player.leader_base_powers.as_deref(), ctx.state.turn);
    let printed = override_val.unwrap_or_else(|| {
        ctx.db.require(&player.leader_card_number).power.unwrap_or(0)
    });
    if mode == LeaderPowerMode::StoredBase {
        return printed;
    }
    let modifiers: i64 = player
        .leader_power_modifiers
        .iter()
        .filter(|m| m.expires_at_turn >= ctx.state.turn)
        .map(|m| m.amount)
        .sum();
    if mode == LeaderPowerMode::NoStatic {
        return printed + modifiers + (player.leader_attached_don.len() as i64) * 1000;
    }
    let don = if ctx.state.turn_player_id == player_id {
        (player.leader_attached_don.len() as i64) * 1000
    } else {
        0
    };
    let leader_inst = CardInstance {
        instance_id: format!("{}-leader", player_id.as_str()),
        card_number: player.leader_card_number.clone(),
        face_up: None,
    };
    static_power(
        ctx.state,
        player_id,
        &leader_inst,
        None,
        true,
        printed,
        ctx.db,
        override_val.is_some(),
    ) + modifiers
        + don
}

pub fn eval_static_num(expr: &StaticNumExpr, ctx: &StaticEvalContext<'_>) -> i64 {
    match expr {
        StaticNumExpr::Const { value } => *value,
        StaticNumExpr::ZoneCount {
            player,
            zone,
            filter,
            distinct_names,
        } => {
            let pid = ctx.resolve_player(*player);
            let p = ctx.state.players.get(pid);
            let card_numbers: Vec<&str> = match zone {
                StaticZone::Hand => p.hand.iter().map(|c| c.card_number.as_str()).collect(),
                StaticZone::Life => p.life.iter().map(|c| c.card_number.as_str()).collect(),
                StaticZone::Trash => p.trash.iter().map(|c| c.card_number.as_str()).collect(),
                StaticZone::Board => p.board.iter().map(|c| c.card_number.as_str()).collect(),
                StaticZone::Deck => p.deck.iter().map(|c| c.card_number.as_str()).collect(),
            };
            let filtered: Vec<&CardDefinition> = card_numbers
                .into_iter()
                .map(|cn| ctx.db.require(cn))
                .filter(|def| {
                    filter
                        .as_ref()
                        .is_none_or(|f| matches_def_filter(ctx.db, def, f, None))
                })
                .collect();
            if distinct_names.unwrap_or(false) {
                filtered
                    .into_iter()
                    .map(|d| d.name.as_str())
                    .collect::<HashSet<_>>()
                    .len() as i64
            } else {
                filtered.len() as i64
            }
        }
        StaticNumExpr::BoardCount { player, filter } => {
            let pid = ctx.resolve_player(*player);
            let p = ctx.state.players.get(pid);
            let mut count = p
                .board
                .iter()
                .filter(|card| matches_board_filter(ctx, pid, card, filter))
                .count() as i64;
            if filter.include_leader.unwrap_or(false)
                && matches_def_filter(ctx.db, ctx.db.require(&p.leader_card_number), &filter.def, None)
            {
                count += 1;
            }
            count
        }
        StaticNumExpr::FieldDon { player } => {
            field_don_count(ctx.state, ctx.resolve_player(*player)) as i64
        }
        StaticNumExpr::ActiveDon { player } => {
            ctx.state.players.get(ctx.resolve_player(*player)).active_don.len() as i64
        }
        StaticNumExpr::RestedDon { player } => {
            ctx.state.players.get(ctx.resolve_player(*player)).rested_don.len() as i64
        }
        StaticNumExpr::AttachedDon {} => {
            if ctx.is_leader {
                ctx.state.players.get(ctx.player_id).leader_attached_don.len() as i64
            } else {
                ctx.board_card
                    .and_then(|b| b.attached_don.as_ref())
                    .map_or(0, Vec::len) as i64
            }
        }
        StaticNumExpr::LeaderAttachedDon { player } => {
            ctx.state
                .players
                .get(ctx.resolve_player(*player))
                .leader_attached_don
                .len() as i64
        }
        StaticNumExpr::TotalGivenDon { player } => {
            let p = ctx.state.players.get(ctx.resolve_player(*player));
            (p.leader_attached_don.len()
                + p.board
                    .iter()
                    .map(|c| c.attached_don.as_ref().map_or(0, Vec::len))
                    .sum::<usize>()) as i64
        }
        StaticNumExpr::RestedCards { player } => {
            let p = ctx.state.players.get(ctx.resolve_player(*player));
            (usize::from(p.leader_rested)
                + p.board.iter().filter(|c| c.rested).count()
                + usize::from(p.stage.as_ref().is_some_and(|s| s.rested))
                + p.rested_don.len()) as i64
        }
        StaticNumExpr::CardCost { cost_read } => read_cost(ctx, *cost_read),
        StaticNumExpr::CardPower { power_read } => {
            if ctx.is_leader {
                eval_leader_power(
                    ctx,
                    ctx.player_id,
                    if *power_read == StaticPowerRead::Board {
                        LeaderPowerMode::NoStatic
                    } else {
                        LeaderPowerMode::StoredBase
                    },
                )
            } else if let Some(board_card) = ctx.board_card {
                read_board_power(ctx, ctx.player_id, board_card, *power_read)
            } else {
                ctx.db.require(&ctx.card.card_number).power.unwrap_or(0)
            }
        }
        StaticNumExpr::LeaderPower { player, mode } => {
            eval_leader_power(ctx, ctx.resolve_player(*player), *mode)
        }
        StaticNumExpr::TrashEventCount { player } => ctx
            .state
            .players
            .get(ctx.resolve_player(*player))
            .trash
            .iter()
            .filter(|c| ctx.db.require(&c.card_number).category == CardCategory::Event)
            .count() as i64,
        StaticNumExpr::FloorDiv { expr, divisor } => {
            eval_static_num(expr, ctx).div_euclid(*divisor)
        }
        StaticNumExpr::Mul { expr, factor } => eval_static_num(expr, ctx) * factor,
        StaticNumExpr::Add { left, right } => eval_static_num(left, ctx) + eval_static_num(right, ctx),
        StaticNumExpr::Sub { left, right } => eval_static_num(left, ctx) - eval_static_num(right, ctx),
        StaticNumExpr::Min { left, right } => {
            eval_static_num(left, ctx).min(eval_static_num(right, ctx))
        }
        StaticNumExpr::Max { left, right } => {
            eval_static_num(left, ctx).max(eval_static_num(right, ctx))
        }
    }
}

fn attacker_matches(filter: &StaticAttackerFilter, attacker: &StaticBattleKoAttacker<'_>) -> bool {
    if let Some(is_leader) = filter.is_leader {
        if attacker.is_leader != is_leader {
            return false;
        }
    }
    if let Some(ref any) = filter.attributes_any {
        if !any.iter().any(|a| attacker.attributes.contains(&a.as_str())) {
            return false;
        }
    }
    if let Some(ref not) = filter.attributes_not {
        if not.iter().any(|a| attacker.attributes.contains(&a.as_str())) {
            return false;
        }
    }
    true
}

pub fn eval_static_condition(condition: &StaticCondition, ctx: &StaticEvalContext<'_>) -> bool {
    match condition {
        StaticCondition::Always {} => true,
        StaticCondition::Not { cond } => !eval_static_condition(cond, ctx),
        StaticCondition::And { all } => all.iter().all(|c| eval_static_condition(c, ctx)),
        StaticCondition::Or { any } => any.iter().any(|c| eval_static_condition(c, ctx)),
        StaticCondition::IsLeader {} => ctx.is_leader,
        StaticCondition::IsOwnTurn {} => ctx.state.turn_player_id == ctx.player_id,
        StaticCondition::IsSourceOwnerTurn {} => {
            ctx.state.turn_player_id == ctx.source_owner_id.unwrap_or(ctx.player_id)
        }
        StaticCondition::IsRested {} => ctx.board_card.is_some_and(|b| b.rested),
        StaticCondition::IsOnBoard {} => ctx
            .state
            .players
            .get(ctx.player_id)
            .board
            .iter()
            .any(|c| c.instance_id == ctx.card.instance_id),
        StaticCondition::IsAttacking {} => ctx
            .state
            .active_attack
            .as_ref()
            .is_some_and(|a| a.attacker_instance_id == ctx.card.instance_id),
        StaticCondition::IsAttackingTargetIsLeader {} => ctx.state.active_attack.as_ref().is_some_and(|a| {
            a.attacker_instance_id == ctx.card.instance_id
                && a.target_instance_id == format!("{}-leader", a.defender_player_id.as_str())
        }),
        StaticCondition::LeaderRested { player } => {
            ctx.state.players.get(ctx.resolve_player(*player)).leader_rested
        }
        StaticCondition::LeaderMulticolored { player } => {
            let leader = &ctx
                .state
                .players
                .get(ctx.resolve_player(*player))
                .leader_card_number;
            ctx.db.require(leader).colors.len() > 1
        }
        StaticCondition::LeaderHasType { player, card_type } => {
            let leader = &ctx
                .state
                .players
                .get(ctx.resolve_player(*player))
                .leader_card_number;
            ctx.db.has_card_type(leader, card_type)
        }
        StaticCondition::LeaderTypeIncluding { player, text } => {
            let leader = &ctx
                .state
                .players
                .get(ctx.resolve_player(*player))
                .leader_card_number;
            ctx.db.has_card_type_including(leader, text)
        }
        StaticCondition::LeaderHasName { player, name } => {
            let leader = &ctx
                .state
                .players
                .get(ctx.resolve_player(*player))
                .leader_card_number;
            ctx.db.has_card_name(leader, name)
        }
        StaticCondition::LeaderNameIncluding { player, text } => {
            let leader = &ctx
                .state
                .players
                .get(ctx.resolve_player(*player))
                .leader_card_number;
            ctx.db.require(leader).name.contains(text.as_str())
        }
        StaticCondition::LeaderCardNumber {
            player,
            card_number,
        } => {
            &ctx.state
                .players
                .get(ctx.resolve_player(*player))
                .leader_card_number
                == card_number
        }
        StaticCondition::LeaderNotNegated { player } => {
            !leader_effects_negated(ctx.state, ctx.resolve_player(*player), ctx.db)
        }
        StaticCondition::LeaderAttribute { player, attribute } => {
            let leader = &ctx
                .state
                .players
                .get(ctx.resolve_player(*player))
                .leader_card_number;
            ctx.db
                .card_attributes(ctx.db.require(leader))
                .contains(&attribute.as_str())
        }
        StaticCondition::CardMatches { filter } => {
            let cn = ctx
                .target_card_number
                .unwrap_or(ctx.card.card_number.as_str());
            let def = ctx.db.require(cn);
            let has_trigger = match (ctx.target_card_number, ctx.board_card, filter.has_trigger) {
                (None, Some(card), Some(_)) => {
                    field_card_has_trigger(ctx.state, &card.instance_id, def, ctx.db)
                }
                _ => def.rules.has_trigger,
            };
            matches_def_filter_with_trigger(ctx.db, def, filter, None, has_trigger)
        }
        StaticCondition::CardNumberIs { card_number } => {
            ctx.target_card_number
                .unwrap_or(ctx.card.card_number.as_str())
                == card_number.as_str()
        }
        StaticCondition::HandTrashedThisTurn { player } => {
            let pid = ctx.resolve_player(*player);
            ctx.state
                .hand_trashed_by_effect_on_turn
                .as_ref()
                .and_then(|c| match pid {
                    PlayerId::P1 => c.p1,
                    PlayerId::P2 => c.p2,
                })
                == Some(ctx.state.turn as i64)
        }
        StaticCondition::FieldHasName { player, name } => {
            let p = ctx.state.players.get(ctx.resolve_player(*player));
            ctx.db.has_card_name(&p.leader_card_number, name)
                || p.board.iter().any(|c| ctx.db.has_card_name(&c.card_number, name))
                || p.stage
                    .as_ref()
                    .is_some_and(|s| ctx.db.has_card_name(&s.card_number, name))
        }
        StaticCondition::TrashHasName { player, name } => ctx
            .state
            .players
            .get(ctx.resolve_player(*player))
            .trash
            .iter()
            .any(|c| ctx.db.has_card_name(&c.card_number, name)),
        StaticCondition::BoardSome { player, filter } => {
            let players: Vec<PlayerId> = match player {
                StaticPlayerOrEither::Either => vec![PlayerId::P1, PlayerId::P2],
                StaticPlayerOrEither::Self_ => vec![ctx.player_id],
                StaticPlayerOrEither::Opponent => vec![ctx.player_id.opponent()],
                StaticPlayerOrEither::SourceOwner => {
                    vec![ctx.source_owner_id.unwrap_or(ctx.player_id)]
                }
            };
            players.into_iter().any(|pid| {
                ctx.state
                    .players
                    .get(pid)
                    .board
                    .iter()
                    .any(|card| matches_board_filter(ctx, pid, card, filter))
            })
        }
        StaticCondition::BoardEvery {
            player,
            filter,
            non_empty,
        } => {
            let pid = ctx.resolve_player(*player);
            let board = &ctx.state.players.get(pid).board;
            if non_empty.unwrap_or(false) && board.is_empty() {
                return false;
            }
            board.iter().all(|card| matches_board_filter(ctx, pid, card, filter))
        }
        StaticCondition::Compare { left, op, right } => {
            compare(eval_static_num(left, ctx), *op, eval_static_num(right, ctx))
        }
        StaticCondition::AttackerMatches { filter } => ctx
            .attacker
            .is_some_and(|attacker| attacker_matches(filter, attacker)),
        StaticCondition::CostStaysAtLeast {
            exclude_card_number,
            min,
            delta,
        } => cost_stays_at_least(ctx, exclude_card_number, *min, *delta),
        StaticCondition::OpponentLeaderOrBoardBasePowerGte { value } => {
            let opp = ctx.state.players.get(ctx.player_id.opponent());
            let leader_base = stored_base_power(opp.leader_base_powers.as_deref(), ctx.state.turn)
                .unwrap_or_else(|| ctx.db.require(&opp.leader_card_number).power.unwrap_or(0));
            if leader_base >= *value {
                return true;
            }
            opp.board.iter().any(|card| {
                stored_base_power(card.base_power_overrides.as_deref(), ctx.state.turn)
                    .unwrap_or_else(|| ctx.db.require(&card.card_number).power.unwrap_or(0))
                    >= *value
            })
        }
        StaticCondition::EventActivatedThisTurn { player, min_cost } => {
            let pid = ctx.resolve_player(*player);
            let Some(ref record) = ctx.state.events_activated_on_turn else {
                return false;
            };
            if record.turn != ctx.state.turn {
                return false;
            }
            let Some(val) = (match pid {
                PlayerId::P1 => record.p1,
                PlayerId::P2 => record.p2,
            }) else {
                return false;
            };
            min_cost.is_none_or(|min| val >= min)
        }
        StaticCondition::CharacterKoedThisTurn { player } => {
            let pid = ctx.resolve_player(*player);
            ctx.state
                .character_koed_on_turn
                .as_ref()
                .and_then(|c| match pid {
                    PlayerId::P1 => c.p1,
                    PlayerId::P2 => c.p2,
                })
                == Some(ctx.state.turn as i64)
        }
    }
}

pub fn eval_static_value(expr: &StaticValueExpr, ctx: &StaticEvalContext<'_>) -> i64 {
    match expr {
        StaticValueExpr::Const { value } => *value,
        StaticValueExpr::Expr { expr } => eval_static_num(expr, ctx),
        StaticValueExpr::When {
            condition,
            then,
            else_expr,
        } => {
            if eval_static_condition(condition, ctx) {
                eval_static_num(then, ctx)
            } else {
                else_expr.as_deref().map_or(0, |e| eval_static_num(e, ctx))
            }
        }
    }
}

pub fn eval_static_set_base(expr: &StaticSetBaseExpr, ctx: &StaticEvalContext<'_>) -> Option<i64> {
    if eval_static_condition(&expr.when, ctx) {
        Some(eval_static_num(&expr.value, ctx))
    } else {
        None
    }
}

fn highest_static_set_base(abilities: &[&StaticAbility], ctx: &StaticEvalContext<'_>) -> Option<i64> {
    let mut highest: Option<i64> = None;
    for ab in abilities {
        if let Some(crate::bundle::PowerLayer::SetBase { ref value }) = ab.power {
            let owner = source_owner_for(ab, ctx.player_id);
            if let Some(v) = eval_static_set_base(value, &ctx.with_source_owner(owner)) {
                if highest.map(|h| v > h).unwrap_or(true) {
                    highest = Some(v);
                }
            }
        }
    }
    highest
}

#[allow(clippy::too_many_arguments)]
pub fn static_power_contributions(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    board_card: Option<&BoardCard>,
    is_leader: bool,
    printed: i64,
    db: &CardDb,
    base_is_set: bool,
) -> Vec<(String, i64)> {
    let ctx = StaticEvalContext {
        state,
        player_id,
        card,
        board_card,
        is_leader,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let abilities = abilities_for(&ctx);
    let mut contributions = Vec::new();
    let mut highest: Option<(&str, i64)> = None;
    for ab in &abilities {
        if let Some(crate::bundle::PowerLayer::SetBase { ref value }) = ab.power {
            let owner = source_owner_for(ab, ctx.player_id);
            if let Some(v) = eval_static_set_base(value, &ctx.with_source_owner(owner)) {
                if highest.map(|(_, h)| v > h).unwrap_or(true) {
                    highest = Some((ab.card_number.as_str(), v));
                }
            }
        }
    }
    if let Some((cn, set_base)) = highest {
        if (!base_is_set || set_base > printed) && set_base != printed {
            contributions.push((cn.to_string(), set_base - printed));
        }
    }
    for ab in abilities {
        if let Some(crate::bundle::PowerLayer::Add { ref value }) = ab.power {
            let owner = source_owner_for(ab, player_id);
            let amount = eval_static_value(value, &ctx.with_source_owner(owner));
            if amount != 0 {
                contributions.push((ab.card_number.clone(), amount));
            }
        }
    }
    contributions
}

#[allow(clippy::too_many_arguments)]
pub fn static_power(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    board_card: Option<&BoardCard>,
    is_leader: bool,
    printed: i64,
    db: &CardDb,
    base_is_set: bool,
) -> i64 {
    let ctx = StaticEvalContext {
        state,
        player_id,
        card,
        board_card,
        is_leader,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let abilities = abilities_for(&ctx);
    let mut total = printed;
    if let Some(set_base) = highest_static_set_base(&abilities, &ctx) {
        if !base_is_set || set_base > printed {
            total += set_base - printed;
        }
    }
    for ab in abilities {
        if let Some(crate::bundle::PowerLayer::Add { ref value }) = ab.power {
            let owner = source_owner_for(ab, player_id);
            total += eval_static_value(value, &ctx.with_source_owner(owner));
        }
    }
    total
}

pub fn board_card_power(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    include_attached_don: bool,
    db: &CardDb,
) -> i64 {
    let override_val = stored_base_power(card.base_power_overrides.as_deref(), state.turn);
    let printed = override_val.unwrap_or_else(|| db.require(&card.card_number).power.unwrap_or(0));
    let modifiers: i64 = card
        .power_modifiers
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|m| m.expires_at_turn >= state.turn)
        .map(|m| m.amount)
        .sum();
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    static_power(
        state,
        player_id,
        &inst,
        Some(card),
        false,
        printed,
        db,
        override_val.is_some(),
    ) + modifiers
        + if include_attached_don {
            (card.attached_don.as_ref().map_or(0, Vec::len) as i64) * 1000
        } else {
            0
        }
}

pub fn card_base_power(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    board_card: Option<&BoardCard>,
    db: &CardDb,
) -> Option<i64> {
    let player = state.players.get(player_id);
    if card.instance_id == format!("{}-leader", player_id.as_str()) {
        let override_val = stored_base_power(player.leader_base_powers.as_deref(), state.turn);
        let printed =
            override_val.unwrap_or_else(|| db.require(&player.leader_card_number).power.unwrap_or(0));
        let ctx = StaticEvalContext {
            state,
            player_id,
            card,
            board_card: None,
            is_leader: true,
            db,
            source_owner_id: None,
            attacker: None,
            target_card_number: None,
        };
        let set_base = highest_static_set_base(&abilities_for(&ctx), &ctx);
        return Some(match set_base {
            None => printed,
            Some(v) if override_val.is_some() => printed.max(v),
            Some(v) => v,
        });
    }
    let printed = db.require(&card.card_number).power;
    let on_board = board_card.or_else(|| player.board.iter().find(|c| c.instance_id == card.instance_id));
    let Some(bc) = on_board else {
        return printed;
    };
    let override_val = stored_base_power(bc.base_power_overrides.as_deref(), state.turn);
    let base = override_val.or(printed)?;
    let ctx = StaticEvalContext {
        state,
        player_id,
        card,
        board_card: Some(bc),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let set_base = highest_static_set_base(&abilities_for(&ctx), &ctx);
    Some(match set_base {
        None => base,
        Some(v) if override_val.is_some() => base.max(v),
        Some(v) => v,
    })
}

pub fn departed_card_base_power(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    db: &CardDb,
) -> Option<i64> {
    let bc = state
        .players
        .get(player_id)
        .board
        .iter()
        .find(|c| c.instance_id == card.instance_id);
    let printed = db.require(&card.card_number).power;
    let override_val = bc.and_then(|b| stored_base_power(b.base_power_overrides.as_deref(), state.turn));
    let base = override_val.or(printed)?;
    let ctx = StaticEvalContext {
        state,
        player_id,
        card,
        board_card: bc,
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let set_base = highest_static_set_base(&abilities_for(&ctx), &ctx);
    Some(match set_base {
        None => base,
        Some(v) if override_val.is_some() => base.max(v),
        Some(v) => v,
    })
}

pub fn hand_counter_power(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    db: &CardDb,
) -> i64 {
    let def = db.require(card_number);
    let synthetic = CardInstance {
        instance_id: format!("{}-hand-counter", player_id.as_str()),
        card_number: card_number.to_string(),
        face_up: None,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &synthetic,
        board_card: None,
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let leader = &state.players.get(player_id).leader_card_number;
    let mut leader_grants = Vec::new();
    if !leader_effects_negated(state, player_id, db) {
        for ab in db.static_for_card(leader) {
            if ab.scope == StaticScope::ControllerAura {
                if let Some(ref hc) = ab.hand_counter {
                    if let Some(add) = hc.add {
                        if matches_def_filter(db, def, &hc.filter, None)
                            && hc.when.as_ref().is_none_or(|w| eval_static_condition(w, &ctx))
                        {
                            leader_grants.push(add);
                        }
                    }
                }
            }
        }
    }
    if def.category != CardCategory::Character {
        return leader_grants.iter().sum();
    }

    let mut entries = Vec::new();
    for card in &state.players.get(player_id).board {
        if effects_negated(state, &card.instance_id, db) {
            continue;
        }
        for ab in db.static_for_card(&card.card_number) {
            if ab.scope == StaticScope::BoardAura {
                if let Some(ref hc) = ab.hand_counter {
                    entries.push(hc);
                }
            }
        }
    }
    for ab in db.static_for_card(card_number) {
        if ab.scope == StaticScope::Self_ {
            if let Some(ref hc) = ab.hand_counter {
                entries.push(hc);
            }
        }
    }

    // Counter grants on one Character card do not stack: only the highest
    // value applies (Bandai Q&A OP16-118#3, OP17-063#2, OP17-118#4).
    let printed_counter = def.counter.unwrap_or(0);
    let mut best: Option<i64> = None;
    let mut consider = |value: i64| best = Some(best.map_or(value, |b: i64| b.max(value)));
    for add in leader_grants {
        consider(printed_counter + add);
    }
    for hc in entries {
        if hc.zero_counter_only.unwrap_or(false) && printed_counter > 0 {
            continue;
        }
        if !(matches_def_filter(db, def, &hc.filter, None)
            && hc.when.as_ref().is_none_or(|w| eval_static_condition(w, &ctx)))
        {
            continue;
        }
        if let Some(set_to) = hc.set_to {
            consider(set_to);
        } else if let Some(add) = hc.add {
            consider(printed_counter + add);
        }
    }
    best.map_or(0, |value| value - printed_counter)
}

pub fn has_static_keyword(
    state: &GameState,
    player_id: PlayerId,
    card: &CardInstance,
    board_card: Option<&BoardCard>,
    keyword: Keyword,
    db: &CardDb,
    is_leader: bool,
) -> bool {
    let negated = effects_negated(state, &card.instance_id, db);
    let ctx = StaticEvalContext {
        state,
        player_id,
        card,
        board_card,
        is_leader,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let own_conditional = db.static_for_card(&card.card_number).any(|ab| {
        ab.scope == StaticScope::Self_
            && ab.keyword.as_ref().is_some_and(|k| k.keyword == keyword)
    });
    let abilities = abilities_for(&ctx);
    let own = if negated {
        false
    } else if own_conditional {
        abilities.iter().any(|ab| {
            ab.scope == StaticScope::Self_
                && ab.keyword.as_ref().is_some_and(|k| {
                    k.keyword == keyword
                        && eval_static_condition(
                            &k.when,
                            &ctx.with_source_owner(source_owner_for(ab, player_id)),
                        )
                })
        })
    } else {
        db.has_printed_keyword(&card.card_number, keyword)
    };
    if own {
        return true;
    }
    abilities.iter().any(|ab| {
        ab.scope != StaticScope::Self_
            && ab.keyword.as_ref().is_some_and(|k| {
                k.keyword == keyword
                    && eval_static_condition(
                        &k.when,
                        &ctx.with_source_owner(source_owner_for(ab, player_id)),
                    )
            })
    })
}

pub fn static_hand_play_discount(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    db: &CardDb,
) -> i64 {
    let synthetic = CardInstance {
        instance_id: format!("{}-hand-price", player_id.as_str()),
        card_number: card_number.to_string(),
        face_up: None,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &synthetic,
        board_card: None,
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    abilities_for(&ctx)
        .into_iter()
        .filter_map(|ab| {
            ab.hand_play_discount.as_ref().map(|expr| {
                eval_static_value(
                    expr,
                    &ctx.with_source_owner(source_owner_for(ab, player_id)),
                )
            })
        })
        .sum()
}

pub fn static_hand_cost_delta(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    db: &CardDb,
) -> i64 {
    let synthetic = CardInstance {
        instance_id: format!("{}-hand-price", player_id.as_str()),
        card_number: card_number.to_string(),
        face_up: None,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &synthetic,
        board_card: None,
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    db.static_for_card(card_number)
        .filter(|ab| ab.cost_zone.is_some())
        .filter_map(|ab| {
            ab.cost.as_ref().map(|expr| {
                eval_static_value(
                    expr,
                    &ctx.with_source_owner(source_owner_for(ab, player_id)),
                )
            })
        })
        .sum()
}

pub fn play_cost_from_hand(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    printed_cost: i64,
    db: &CardDb,
) -> i64 {
    let static_discount = -static_hand_cost_delta(state, player_id, card_number, db)
        + static_hand_play_discount(state, player_id, card_number, db);
    if let Some(ref discount) = state.players.get(player_id).play_discount {
        if discount.turn == state.turn
            && printed_cost >= discount.min_cost
            && db.has_card_name(card_number, &discount.name)
        {
            return (printed_cost - static_discount - discount.amount).max(0);
        }
    }
    (printed_cost - static_discount).max(0)
}

pub fn spend_play_cost_from_hand(
    state: &mut GameState,
    player_id: PlayerId,
    card_number: &str,
    printed_cost: i64,
    db: &CardDb,
) -> i64 {
    let cost = play_cost_from_hand(state, player_id, card_number, printed_cost, db);
    let matches_discount = state
        .players
        .get(player_id)
        .play_discount
        .as_ref()
        .is_some_and(|d| {
            d.turn == state.turn
                && printed_cost >= d.min_cost
                && db.has_card_name(card_number, &d.name)
        });
    if matches_discount {
        state.players.get_mut(player_id).play_discount = None;
    }
    cost
}

pub fn event_activation_cost(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    program_cost: i64,
    db: &CardDb,
) -> i64 {
    let static_discount = -static_hand_cost_delta(state, player_id, card_number, db)
        + static_hand_play_discount(state, player_id, card_number, db);
    (program_cost - static_discount).max(0)
}

pub fn negate_effects(state: &mut GameState, instance_id: &str, expires_at_turn: u32, db: &CardDb) {
    if effects_negated(state, instance_id, db) {
        return;
    }
    state
        .negated_effects
        .get_or_insert_with(Vec::new)
        .push(crate::model::NegatedEffectEntry {
            instance_id: instance_id.to_string(),
            expires_at_turn,
        });
}

pub fn clear_expired_negations(state: &mut GameState) {
    let turn = state.turn;
    if let Some(neg) = state.negated_effects.take() {
        let kept: Vec<_> = neg.into_iter().filter(|e| e.expires_at_turn > turn).collect();
        if !kept.is_empty() {
            state.negated_effects = Some(kept);
        }
    }
}

pub fn character_effects_switched_off(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    db: &CardDb,
) -> bool {
    if effects_negated(state, &card.instance_id, db) {
        return true;
    }
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &inst,
        board_card: Some(card),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    db.static_for_card(&card.card_number).any(|ab| {
        ab.scope == StaticScope::Self_
            && ab
                .self_negated_when
                .as_ref()
                .is_some_and(|c| eval_static_condition(c, &ctx))
    })
}

pub fn attacks_active_characters(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    db: &CardDb,
) -> bool {
    if effects_negated(state, &card.instance_id, db) {
        return false;
    }
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &inst,
        board_card: Some(card),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.attacks_active.as_ref().is_some_and(|c| {
            let owner = source_owner_for(ab, ctx.player_id);
            eval_static_condition(c, &ctx.with_source_owner(owner))
        })
    })
}

pub fn wins_on_opponent_block(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    state.players.get(player_id).board.iter().any(|card| {
        let inst = CardInstance {
            instance_id: card.instance_id.clone(),
            card_number: card.card_number.clone(),
            face_up: card.face_up,
        };
        let ctx = StaticEvalContext {
            state,
            player_id,
            card: &inst,
            board_card: Some(card),
            is_leader: false,
            db,
            source_owner_id: None,
            attacker: None,
            target_card_number: None,
        };
        abilities_for(&ctx).into_iter().any(|ab| {
            ab.wins_on_opponent_block.as_ref().is_some_and(|c| {
                let owner = source_owner_for(ab, ctx.player_id);
                eval_static_condition(c, &ctx.with_source_owner(owner))
            })
        })
    })
}

pub fn trash_play_grants_rush(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    db: &CardDb,
) -> bool {
    let leader_inst = CardInstance {
        instance_id: format!("{}-leader", player_id.as_str()),
        card_number: state.players.get(player_id).leader_card_number.clone(),
        face_up: None,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &leader_inst,
        board_card: None,
        is_leader: true,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: Some(card_number),
    };
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.trash_play_rush.as_ref().is_some_and(|c| {
            let owner = source_owner_for(ab, ctx.player_id);
            eval_static_condition(c, &ctx.with_source_owner(owner))
        })
    })
}

pub fn effect_play_barred(
    state: &GameState,
    player_id: PlayerId,
    card_number: &str,
    db: &CardDb,
) -> bool {
    let inst = CardInstance {
        instance_id: format!("{}-hand-play", player_id.as_str()),
        card_number: card_number.to_string(),
        face_up: None,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &inst,
        board_card: None,
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.effect_play_from_hand_barred.as_ref().is_some_and(|c| {
            let owner = source_owner_for(ab, ctx.player_id);
            eval_static_condition(c, &ctx.with_source_owner(owner))
        })
    })
}

#[allow(clippy::too_many_arguments)]
pub fn is_removal_immune(
    state: &GameState,
    owner_id: PlayerId,
    card: &BoardCard,
    source_player_id: PlayerId,
    source_card_number: Option<&str>,
    db: &CardDb,
    removal_kind: &str,
    source_instance_id: Option<&str>,
) -> bool {
    let source_def = source_card_number.and_then(|cn| db.get(cn));
    if source_player_id != owner_id {
        let source_leader_cn = state.players.get(source_player_id).leader_card_number.clone();
        if !leader_effects_negated(state, source_player_id, db) {
            let leader_inst = CardInstance {
                instance_id: format!("{}-leader", source_player_id.as_str()),
                card_number: source_leader_cn.clone(),
                face_up: None,
            };
            let ctx = leader_ctx(state, source_player_id, &leader_inst, db);
            if db.static_for_card(&source_leader_cn).any(|ab| {
                ab.scope == StaticScope::Self_
                    && ab
                        .blocks_own_removal_of_opponent
                        .as_ref()
                        .is_some_and(|c| eval_static_condition(c, &ctx))
            }) {
                return true;
            }
        }
    }
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    let card_ctx = StaticEvalContext {
        state,
        player_id: owner_id,
        card: &inst,
        board_card: Some(card),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    let source_base_power = source_def.and_then(|def| {
        if let Some(sid) = source_instance_id {
            if let Some(bc) = state
                .players
                .get(source_player_id)
                .board
                .iter()
                .find(|c| c.instance_id == sid)
            {
                let bc_inst = CardInstance {
                    instance_id: bc.instance_id.clone(),
                    card_number: bc.card_number.clone(),
                    face_up: bc.face_up,
                };
                return card_base_power(state, source_player_id, &bc_inst, Some(bc), db);
            }
        }
        def.power
    });
    let imm_holds = |imm: &RemovalImmunity, ctx: &StaticEvalContext<'_>| -> bool {
        if imm.ko_only.unwrap_or(false) && removal_kind != "ko" {
            return false;
        }
        if let Some(ref by_source) = imm.by_source {
            let Some(def) = source_def else { return false };
            if !matches_def_filter(db, def, by_source, source_base_power) {
                return false;
            }
        }
        let Some(ref when) = imm.when else {
            return true;
        };
        eval_static_condition(when, ctx)
    };
    if !effects_negated(state, &card.instance_id, db)
        && db
            .removal_immunities_by_card
            .get(&card.card_number)
            .is_some_and(|idxs| {
                idxs.iter().any(|&i| {
                    let imm = &db.removal_immunities[i];
                    imm.from == crate::bundle::ImmunityFrom::Any && imm_holds(imm, &card_ctx)
                })
            })
    {
        return true;
    }
    if removal_kind == "ko"
        && card
            .ko_immune_to_effects_until_turn
            .is_some_and(|t| t >= state.turn)
    {
        return true;
    }
    if source_player_id == owner_id {
        return false;
    }
    if removal_kind == "ko"
        && card
            .ko_immune_to_opponent_effects_until_turn
            .is_some_and(|t| t >= state.turn)
    {
        return true;
    }
    let def = db.require(&card.card_number);
    if db.removal_immunities_aura.iter().any(|&i| {
        let aura = &db.removal_immunities[i];
        aura.protects
            .as_ref()
            .is_some_and(|p| matches_def_filter(db, def, p, None))
            && state.players.get(owner_id).board.iter().any(|candidate| {
                if candidate.card_number != aura.card_number
                    || effects_negated(state, &candidate.instance_id, db)
                {
                    return false;
                }
                let c_inst = CardInstance {
                    instance_id: candidate.instance_id.clone(),
                    card_number: candidate.card_number.clone(),
                    face_up: candidate.face_up,
                };
                let c_ctx = StaticEvalContext {
                    state,
                    player_id: owner_id,
                    card: &c_inst,
                    board_card: Some(candidate),
                    is_leader: false,
                    db,
                    source_owner_id: None,
                    attacker: None,
                    target_card_number: None,
                };
                imm_holds(aura, &c_ctx)
            })
    }) {
        return true;
    }
    if effects_negated(state, &card.instance_id, db) {
        return false;
    }
    db.removal_immunities_by_card
        .get(&card.card_number)
        .is_some_and(|idxs| {
            idxs.iter().any(|&i| {
                let imm = &db.removal_immunities[i];
                imm.from == crate::bundle::ImmunityFrom::Opponent && imm_holds(imm, &card_ctx)
            })
        })
}

fn leader_ctx<'a>(state: &'a GameState, player_id: PlayerId, leader_inst: &'a CardInstance, db: &'a CardDb) -> StaticEvalContext<'a> {
    StaticEvalContext {
        state,
        player_id,
        card: leader_inst,
        board_card: None,
        is_leader: true,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    }
}

pub fn refresh_blocked(state: &GameState, player_id: PlayerId, card: &BoardCard, db: &CardDb) -> bool {
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &inst,
        board_card: Some(card),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.blocks_refresh.as_ref().is_some_and(|c| {
            eval_static_condition(c, &ctx.with_source_owner(source_owner_for(ab, player_id)))
        })
    })
}

pub fn don_phase_gives_leader_don(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    let inst = CardInstance {
        instance_id: format!("{}-leader", player_id.as_str()),
        card_number: state.players.get(player_id).leader_card_number.clone(),
        face_up: None,
    };
    let ctx = leader_ctx(state, player_id, &inst, db);
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.don_phase_don_to_leader.as_ref().is_some_and(|c| {
            eval_static_condition(c, &ctx.with_source_owner(source_owner_for(ab, player_id)))
        })
    })
}

pub fn face_up_life_banks_to_deck(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    let inst = CardInstance {
        instance_id: format!("{}-leader", player_id.as_str()),
        card_number: state.players.get(player_id).leader_card_number.clone(),
        face_up: None,
    };
    let ctx = leader_ctx(state, player_id, &inst, db);
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.face_up_life_goes_to_deck_bottom.as_ref().is_some_and(|c| {
            eval_static_condition(c, &ctx.with_source_owner(source_owner_for(ab, player_id)))
        })
    })
}

pub fn on_play_effects_negated(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    if state
        .players
        .get(player_id)
        .on_play_negated_until_turn
        .is_some_and(|t| t >= state.turn)
    {
        return true;
    }
    let inst = CardInstance {
        instance_id: format!("{}-leader", player_id.as_str()),
        card_number: state.players.get(player_id).leader_card_number.clone(),
        face_up: None,
    };
    let ctx = leader_ctx(state, player_id, &inst, db);
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.on_play_negated.as_ref().is_some_and(|c| {
            eval_static_condition(c, &ctx.with_source_owner(source_owner_for(ab, player_id)))
        })
    })
}

pub fn characters_arrive_rested(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    let inst = CardInstance {
        instance_id: format!("{}-leader", player_id.as_str()),
        card_number: state.players.get(player_id).leader_card_number.clone(),
        face_up: None,
    };
    let ctx = leader_ctx(state, player_id, &inst, db);
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.characters_play_rested.as_ref().is_some_and(|c| {
            eval_static_condition(c, &ctx.with_source_owner(source_owner_for(ab, player_id)))
        })
    })
}

pub fn attack_banned_by_own_text(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    db: &CardDb,
) -> bool {
    if effects_negated(state, &card.instance_id, db) {
        return false;
    }
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &inst,
        board_card: Some(card),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.attack_blocked.as_ref().is_some_and(|c| {
            eval_static_condition(c, &ctx.with_source_owner(source_owner_for(ab, player_id)))
        })
    })
}

pub fn taunt_target_ids(state: &GameState, defender_id: PlayerId, db: &CardDb) -> HashSet<String> {
    let mut out = HashSet::new();
    for card in &state.players.get(defender_id).board {
        if effects_negated(state, &card.instance_id, db) {
            continue;
        }
        let inst = CardInstance {
            instance_id: card.instance_id.clone(),
            card_number: card.card_number.clone(),
            face_up: card.face_up,
        };
        let ctx = StaticEvalContext {
            state,
            player_id: defender_id,
            card: &inst,
            board_card: Some(card),
            is_leader: false,
            db,
            source_owner_id: None,
            attacker: None,
            target_card_number: None,
        };
        if db.static_for_card(&card.card_number).any(|ab| {
            ab.scope == StaticScope::Self_
                && ab.taunt.as_ref().is_some_and(|c| eval_static_condition(c, &ctx))
        }) {
            out.insert(card.instance_id.clone());
        }
    }
    out
}

pub fn is_rest_immune(state: &GameState, player_id: PlayerId, card: &BoardCard, db: &CardDb) -> bool {
    if effects_negated(state, &card.instance_id, db) {
        return false;
    }
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    let ctx = StaticEvalContext {
        state,
        player_id,
        card: &inst,
        board_card: Some(card),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: None,
        target_card_number: None,
    };
    db.static_for_card(&card.card_number).any(|ab| {
        ab.scope == StaticScope::Self_
            && ab
                .rest_immune
                .as_ref()
                .is_some_and(|c| eval_static_condition(c, &ctx))
    })
}

pub fn survives_battle_ko(
    state: &GameState,
    owner_id: PlayerId,
    card: &BoardCard,
    attacker: &StaticBattleKoAttacker<'_>,
    db: &CardDb,
) -> bool {
    if card
        .battle_ko_immune_until_turn
        .is_some_and(|t| t >= state.turn)
    {
        return true;
    }
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    let ctx = StaticEvalContext {
        state,
        player_id: owner_id,
        card: &inst,
        board_card: Some(card),
        is_leader: false,
        db,
        source_owner_id: None,
        attacker: Some(attacker),
        target_card_number: None,
    };
    abilities_for(&ctx).into_iter().any(|ab| {
        ab.battle_ko_immune.as_ref().is_some_and(|c| {
            eval_static_condition(c, &ctx.with_source_owner(source_owner_for(ab, owner_id)))
        })
    })
}

pub fn has_keyword(
    state: &GameState,
    player_id: PlayerId,
    card: &BoardCard,
    keyword: Keyword,
    db: &CardDb,
) -> bool {
    let flag = match keyword {
        Keyword::Blocker => card.blocker_until_turn,
        Keyword::Rush => card.rush_until_turn,
        Keyword::RushCharacter => card.rush_character_until_turn,
        Keyword::Unblockable => card.unblockable_until_turn,
        Keyword::DoubleAttack => card.double_attack_until_turn,
        Keyword::Banish => card.banish_until_turn,
    };
    if flag.is_some_and(|t| t >= state.turn) {
        return true;
    }
    let inst = CardInstance {
        instance_id: card.instance_id.clone(),
        card_number: card.card_number.clone(),
        face_up: card.face_up,
    };
    has_static_keyword(state, player_id, &inst, Some(card), keyword, db, false)
}

pub fn current_power(
    state: &GameState,
    player_id: PlayerId,
    instance_id: &str,
    include_attached_don: bool,
    db: &CardDb,
) -> i64 {
    let player = state.players.get(player_id);
    if instance_id == format!("{}-leader", player_id.as_str()) {
        let override_val = stored_base_power(player.leader_base_powers.as_deref(), state.turn);
        let printed =
            override_val.unwrap_or_else(|| db.require(&player.leader_card_number).power.unwrap_or(0));
        let modifiers: i64 = player
            .leader_power_modifiers
            .iter()
            .filter(|m| m.expires_at_turn >= state.turn)
            .map(|m| m.amount)
            .sum();
        let inst = CardInstance {
            instance_id: instance_id.to_string(),
            card_number: player.leader_card_number.clone(),
            face_up: None,
        };
        return static_power(
            state,
            player_id,
            &inst,
            None,
            true,
            printed,
            db,
            override_val.is_some(),
        ) + modifiers
            + if include_attached_don {
                (player.leader_attached_don.len() as i64) * 1000
            } else {
                0
            };
    }
    if player
        .stage
        .as_ref()
        .is_some_and(|s| s.instance_id == instance_id)
    {
        return 0;
    }
    let card = player
        .board
        .iter()
        .find(|c| c.instance_id == instance_id)
        .unwrap_or_else(|| panic!("MISSING_CARD: {instance_id}"));
    board_card_power(state, player_id, card, include_attached_don, db)
}

pub fn immunity_holds(
    immunity: &RemovalImmunity,
    ctx: &StaticEvalContext<'_>,
    removal_kind: &str,
    source_def: Option<&CardDefinition>,
) -> bool {
    if immunity.ko_only.unwrap_or(false) && removal_kind != "ko" {
        return false;
    }
    if let Some(ref by_source) = immunity.by_source {
        let Some(def) = source_def else { return false };
        if !matches_def_filter(ctx.db, def, by_source, def.power) {
            return false;
        }
    }
    let Some(ref when) = immunity.when else {
        return true;
    };
    eval_static_condition(when, ctx)
}

pub fn don_reader_cards(db: &CardDb, kind: DonCountRead) -> HashSet<&str> {
    let mut out = HashSet::new();
    for ab in &db.static_abilities {
        if ab.reads_don.as_ref().is_some_and(|r| r.contains(&kind)) {
            out.insert(ab.card_number.as_str());
        }
    }
    for imm in &db.removal_immunities {
        if imm.reads_don.as_ref().is_some_and(|r| r.contains(&kind)) {
            out.insert(imm.card_number.as_str());
        }
    }
    out
}

pub fn has_leader_keyword(
    state: &GameState,
    player_id: PlayerId,
    keyword: Keyword,
    db: &CardDb,
) -> bool {
    let player = state.players.get(player_id);
    match keyword {
        Keyword::Unblockable if player.leader_unblockable_until_turn.is_some_and(|t| t >= state.turn) => {
            return true;
        }
        Keyword::DoubleAttack if player.leader_double_attack_until_turn.is_some_and(|t| t >= state.turn) => {
            return true;
        }
        Keyword::Blocker if player.leader_blocker_until_turn.is_some_and(|t| t >= state.turn) => {
            return true;
        }
        Keyword::Banish if player.leader_banish_until_turn.is_some_and(|t| t >= state.turn) => {
            return true;
        }
        _ => {}
    }
    let leader_inst = CardInstance {
        instance_id: format!("{}-leader", player_id.as_str()),
        card_number: player.leader_card_number.clone(),
        face_up: None,
    };
    has_static_keyword(state, player_id, &leader_inst, None, keyword, db, true)
}

pub fn survives_empty_deck(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    let leader = &state.players.get(player_id).leader_card_number;
    db.require(leader).rules.survives_empty_deck
}

pub fn wins_on_empty_deck(state: &GameState, player_id: PlayerId, db: &CardDb) -> bool {
    let leader = &state.players.get(player_id).leader_card_number;
    db.require(leader).rules.wins_on_empty_deck
}
