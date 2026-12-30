use crate::mechanic_dsl::PlayerId;
use crate::model::{GameResultReason, GameState, Phase, TimeLimitProcedure, TimeLimitState};
use serde_json::{json, Value};

pub const TIME_LIMIT_ADDITIONAL_TURNS: u32 = 3;

fn final_turn_of(limit: &TimeLimitState) -> u32 {
    limit.turns + TIME_LIMIT_ADDITIONAL_TURNS
}

pub fn note_life_drawn(state: &mut GameState, events: &[Value]) {
    let Some(ref mut limit) = state.time_limit else {
        return;
    };
    for ev in events {
        if ev.get("type").and_then(Value::as_str) == Some("card-moved")
            && ev.get("from").and_then(Value::as_str) == Some("life")
            && ev.get("to").and_then(Value::as_str) == Some("hand")
        {
            if let Some(pid) = ev.get("playerId").and_then(Value::as_str) {
                limit.life_drawn_last = Some(match pid {
                    "p1" => PlayerId::P1,
                    "p2" => PlayerId::P2,
                    _ => continue,
                });
            }
        }
    }
}

pub fn call_time_if_due(state: &GameState, events: &mut Vec<Value>) {
    let Some(ref limit) = state.time_limit else {
        return;
    };
    if state.turn != limit.turns {
        return;
    }
    events.push(json!({
        "type": "time-called",
        "turn": state.turn,
        "turnPlayerId": state.turn_player_id.as_str(),
        "finalTurn": final_turn_of(limit),
    }));
}

fn time_limit_winner(state: &GameState) -> (PlayerId, TimeLimitProcedure) {
    let p1 = &state.players.p1;
    let p2 = &state.players.p2;
    let counts = [
        (TimeLimitProcedure::Life, p1.life.len(), p2.life.len()),
        (TimeLimitProcedure::Deck, p1.deck.len(), p2.deck.len()),
        (TimeLimitProcedure::Characters, p1.board.len(), p2.board.len()),
    ];
    for (procedure, mine, theirs) in counts {
        if mine != theirs {
            let winner = if mine > theirs {
                PlayerId::P1
            } else {
                PlayerId::P2
            };
            return (winner, procedure);
        }
    }
    if let Some(drawn) = state.time_limit.as_ref().and_then(|l| l.life_drawn_last) {
        return (drawn, TimeLimitProcedure::LifeDrawn);
    }
    (state.turn_player_id.opponent(), TimeLimitProcedure::FinalTurn)
}

pub fn end_on_time_if_due(state: &mut GameState, events: &mut Vec<Value>) -> bool {
    let due = state
        .time_limit
        .as_ref()
        .is_some_and(|l| state.turn == final_turn_of(l));
    if !due {
        return false;
    }
    note_life_drawn(state, events);
    let (winner, procedure) = time_limit_winner(state);
    if let Some(ref mut limit) = state.time_limit {
        limit.decided_by = Some(procedure);
    }
    state.phase = Phase::Finished;
    state.winner = Some(winner);
    state.result_reason = Some(GameResultReason::Time);
    let proc_str = match procedure {
        TimeLimitProcedure::Life => "life",
        TimeLimitProcedure::Deck => "deck",
        TimeLimitProcedure::Characters => "characters",
        TimeLimitProcedure::LifeDrawn => "life-drawn",
        TimeLimitProcedure::FinalTurn => "final-turn",
    };
    events.push(json!({
        "type": "game-ended",
        "winner": winner.as_str(),
        "reason": "time",
        "procedure": proc_str,
    }));
    true
}
