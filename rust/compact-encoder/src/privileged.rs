use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::mechanic_dsl::{Keyword, PlayerId};
use open_optcg_engine::model::{GameState, PlayerState};
use open_optcg_engine::static_dsl::CardCategory;

pub const PRIVILEGED_FEATURES: usize = 2 + 2 * (3 * 7 + 12);
const DECK_TOP: usize = 5;

fn push_zone<'a>(out: &mut Vec<f32>, numbers: impl Iterator<Item = &'a str>, db: &CardDb) {
    let mut len = 0usize;
    let mut counter = 0i64;
    let mut counter_events = 0i64;
    let mut triggers = 0i64;
    let mut characters = 0i64;
    let mut blockers = 0i64;
    let mut cost = 0i64;
    for n in numbers {
        len += 1;
        if let Some(def) = db.get(n) {
            counter += def.counter.unwrap_or(0);
            if def.rules.has_counter_event {
                counter_events += 1;
            }
            if def.rules.has_trigger {
                triggers += 1;
            }
            if def.category == CardCategory::Character {
                characters += 1;
            }
            if def.rules.keywords.contains(&Keyword::Blocker) {
                blockers += 1;
            }
            cost += def.cost.unwrap_or(0);
        }
    }
    let denom = len.max(1) as f32;
    out.push(len as f32 / 10.0);
    out.push(counter as f32 / 10000.0);
    out.push(counter_events as f32 / 5.0);
    out.push(triggers as f32 / 5.0);
    out.push(characters as f32 / 10.0);
    out.push(blockers as f32 / 5.0);
    out.push((cost as f32 / denom) / 10.0);
}

fn push_player(out: &mut Vec<f32>, p: &PlayerState, db: &CardDb) {
    let mut power = 0i64;
    let mut blockers = 0i64;
    let mut rested = 0i64;
    let mut attached = 0i64;
    for body in &p.board {
        let def = db.get(&body.card_number);
        let don_len = body.attached_don.as_ref().map_or(0, Vec::len) as i64;
        power += def.and_then(|d| d.power).unwrap_or(0) + 1000 * don_len;
        if def.is_some_and(|d| d.rules.keywords.contains(&Keyword::Blocker)) {
            blockers += 1;
        }
        if body.rested {
            rested += 1;
        }
        attached += don_len;
    }
    let leader_power = db
        .get(&p.leader_card_number)
        .and_then(|d| d.power)
        .unwrap_or(0);
    push_zone(out, p.hand.iter().map(|c| c.card_number.as_str()), db);
    push_zone(out, p.life.iter().map(|c| c.card_number.as_str()), db);
    push_zone(
        out,
        p.deck.iter().take(DECK_TOP).map(|c| c.card_number.as_str()),
        db,
    );
    out.push(p.deck.len() as f32 / 50.0);
    out.push(p.trash.len() as f32 / 20.0);
    out.push(p.board.len() as f32 / 5.0);
    out.push(power as f32 / 30000.0);
    out.push(blockers as f32 / 3.0);
    out.push(rested as f32 / 5.0);
    out.push((leader_power + 1000 * p.leader_attached_don.len() as i64) as f32 / 10000.0);
    out.push(if p.leader_rested { 1.0 } else { 0.0 });
    out.push(p.active_don.len() as f32 / 10.0);
    out.push(p.rested_don.len() as f32 / 10.0);
    out.push((attached + p.leader_attached_don.len() as i64) as f32 / 10.0);
    out.push(p.don_deck.len() as f32 / 10.0);
}

pub fn privileged_features_into(out: &mut Vec<f32>, state: &GameState, seat: PlayerId, db: &CardDb) {
    let op = seat.opponent();
    out.push(state.turn as f32 / 20.0);
    out.push(if state.turn_player_id == seat { 1.0 } else { 0.0 });
    push_player(out, state.players.get(seat), db);
    push_player(out, state.players.get(op), db);
}

pub fn privileged_features(state: &GameState, seat: PlayerId, db: &CardDb) -> Vec<f32> {
    let mut out = Vec::with_capacity(PRIVILEGED_FEATURES);
    privileged_features_into(&mut out, state, seat, db);
    out
}
