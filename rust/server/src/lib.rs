use open_optcg_compact::{observe_protocol, CompactAssets, CompactFeatures};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, ResolvedDeck, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_checked;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::invariants::assert_game_state_invariants;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::{GameState, PendingEffect};
use open_optcg_scorer::CompactModel;
use open_optcg_search::{search_choose_from_state, SearchConfig};
use serde_json::{json, Value};

pub const PROTOCOL_VERSION: &str = "1";

pub struct Server {
    db: CardDb,
    assets: Option<CompactAssets>,
    scorer: Option<CompactModel>,
    bound_assets: Option<CompactAssets>,
    games: FxHashMap<String, GameState>,
    game_deck_counts: FxHashMap<String, [FxHashMap<String, i32>; 2]>,
    sequence: u64,
}

fn ok_response(id: &str, result: Value) -> String {
    json!({
        "v": PROTOCOL_VERSION,
        "id": id,
        "result": result,
    })
    .to_string()
}

fn err_response(id: Option<&str>, code: &str, message: impl Into<String>) -> String {
    let id_val = match id {
        Some(s) => Value::String(s.to_string()),
        None => Value::Null,
    };
    json!({
        "v": PROTOCOL_VERSION,
        "id": id_val,
        "error": {
            "code": code,
            "message": message.into(),
        },
    })
    .to_string()
}

fn parse_engine_error(raw: String) -> (String, String) {
    if let Some(rest) = raw.strip_prefix("ENGINE_ERROR:") {
        if let Some((code, msg)) = rest.split_once(':') {
            return (code.to_string(), msg.to_string());
        }
        return (rest.to_string(), rest.to_string());
    }
    ("ENGINE_ERROR".to_string(), raw)
}

fn parse_player_id(s: &str) -> Result<PlayerId, (&'static str, String)> {
    match s {
        "p1" => Ok(PlayerId::P1),
        "p2" => Ok(PlayerId::P2),
        other => Err(("INVALID_REQUEST", format!("Invalid playerId: {other}"))),
    }
}

fn count_cards(cards: &[String]) -> FxHashMap<String, i32> {
    let mut counts: FxHashMap<String, i32> = FxHashMap::default();
    for card in cards {
        *counts.entry(card.clone()).or_insert(0) += 1;
    }
    counts
}

fn deck_counts_from_state(state: &GameState, pid: PlayerId) -> FxHashMap<String, i32> {
    let player = state.players.get(pid);
    let mut counts: FxHashMap<String, i32> = FxHashMap::default();
    let mut add = |cn: &str| {
        *counts.entry(cn.to_string()).or_insert(0) += 1;
    };
    for c in &player.deck {
        add(&c.card_number);
    }
    for c in &player.hand {
        add(&c.card_number);
    }
    for c in &player.life {
        add(&c.card_number);
    }
    for c in &player.board {
        add(&c.card_number);
    }
    if let Some(ref st) = player.stage {
        add(&st.card_number);
    }
    for c in &player.trash {
        add(&c.card_number);
    }
    let mut pending = state.pending_effect.as_ref();
    while let Some(cur) = pending {
        match cur {
            PendingEffect::CharacterAreaReplacement {
                player_id, card, ..
            } if *player_id == pid => {
                add(&card.card_number);
                pending = None;
            }
            PendingEffect::ReturnDon { displaced, .. } => {
                pending = displaced.as_deref();
            }
            _ => pending = None,
        }
    }
    if let Some(ref trig) = state.pending_trigger {
        if trig.player_id == pid {
            add(&trig.card.card_number);
        }
    }
    counts
}

fn parse_inline_deck(v: &Value, label: &str) -> Result<ResolvedDeck, (&'static str, String)> {
    let leader = v
        .get("leader")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            (
                "INVALID_REQUEST",
                format!("{label}.leader must be a string"),
            )
        })?
        .to_string();
    let cards_arr = v
        .get("cards")
        .and_then(Value::as_array)
        .ok_or_else(|| ("INVALID_REQUEST", format!("{label}.cards must be an array")))?;
    let mut cards = Vec::with_capacity(cards_arr.len());
    for item in cards_arr {
        let cn = item.as_str().ok_or_else(|| {
            (
                "INVALID_REQUEST",
                format!("{label}.cards must hold strings"),
            )
        })?;
        cards.push(cn.to_string());
    }
    let seed_key = v.get("seedKey").and_then(Value::as_str).map(str::to_string);
    Ok(ResolvedDeck {
        leader,
        cards,
        seed_key,
    })
}

impl Server {
    pub fn new(db: CardDb, assets: Option<CompactAssets>, scorer: Option<CompactModel>) -> Self {
        let bound_assets = match (&assets, &scorer) {
            (Some(a), Some(m)) => Some(a.clone_with_card_rows(m.card_rows().clone())),
            _ => None,
        };
        Self {
            db,
            assets,
            scorer,
            bound_assets,
            games: FxHashMap::default(),
            game_deck_counts: FxHashMap::default(),
            sequence: 0,
        }
    }

    pub fn rules_stamp_json(&self) -> Value {
        json!({
            "rulesVersion": self.db.rules_version,
            "cardDataHash": self.db.card_data_hash,
            "programHash": self.db.program_hash,
        })
    }

    fn resolve_deck(
        &self,
        params: &Value,
        inline_key: &str,
        name_key: &str,
    ) -> Result<ResolvedDeck, (&'static str, String)> {
        if let Some(inline) = params.get(inline_key) {
            return parse_inline_deck(inline, inline_key);
        }
        let name = params
            .get(name_key)
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST",
                    format!("game.create requires either {name_key} or {inline_key}"),
                )
            })?;
        let assets = self.assets.as_ref().ok_or_else(|| {
            (
                "INVALID_REQUEST",
                "Named decks require --assets <compact-assets.json>".to_string(),
            )
        })?;
        let deck = assets
            .decks
            .get(name)
            .ok_or_else(|| ("UNKNOWN_DECK", format!("Unknown deck: {name}")))?;
        Ok(deck.as_resolved())
    }

    pub fn handle_line(&mut self, line: &str) -> String {
        let parsed: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => return err_response(None, "INVALID_REQUEST", format!("Invalid JSON: {e}")),
        };
        let id = parsed
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let Some(id_str) = id else {
            return err_response(
                None,
                "INVALID_REQUEST",
                "Request id must be a non-empty string",
            );
        };
        if parsed.get("v").and_then(Value::as_str) != Some(PROTOCOL_VERSION) {
            return err_response(
                Some(id_str),
                "INVALID_REQUEST",
                format!("Protocol version v must be \"{PROTOCOL_VERSION}\""),
            );
        }
        let Some(method) = parsed.get("method").and_then(Value::as_str) else {
            return err_response(
                Some(id_str),
                "INVALID_REQUEST",
                "Request method is required",
            );
        };
        let empty = Value::Object(serde_json::Map::new());
        let params = parsed.get("params").unwrap_or(&empty);

        match self.dispatch(method, params) {
            Ok(result) => ok_response(id_str, result),
            Err((code, message)) => err_response(Some(id_str), code.as_str(), message),
        }
    }

    fn dispatch(&mut self, method: &str, params: &Value) -> Result<Value, (String, String)> {
        match method {
            "server.info" => Ok(json!({
                "protocolVersion": PROTOCOL_VERSION,
                "rules": self.rules_stamp_json(),
                "cardCount": self.db.cards.len(),
                "deckCount": self.assets.as_ref().map_or(0, |a| a.decks.len()),
                "scorerLoaded": self.scorer.is_some() && self.bound_assets.is_some(),
            })),
            "game.create" => self.handle_create(params),
            "game.observe" => self.handle_observe(params),
            "game.act" => self.handle_act(params),
            "game.save" => self.handle_save(params),
            "game.restore" => self.handle_restore(params),
            "game.drop" => self.handle_drop(params),
            "scorer.choose" => self.handle_scorer_choose(params),
            other => Err((
                "INVALID_REQUEST".to_string(),
                format!("Unknown method: {other}"),
            )),
        }
    }

    fn handle_create(&mut self, params: &Value) -> Result<Value, (String, String)> {
        let p1 = self
            .resolve_deck(params, "p1", "p1Deck")
            .map_err(|(c, m)| (c.to_string(), m))?;
        let p2 = self
            .resolve_deck(params, "p2", "p2Deck")
            .map_err(|(c, m)| (c.to_string(), m))?;
        let seed = params.get("seed").and_then(Value::as_str).ok_or_else(|| {
            (
                "INVALID_REQUEST".to_string(),
                "seed is required".to_string(),
            )
        })?;
        let game_id = match params.get("gameId").and_then(Value::as_str) {
            Some(id) if !id.is_empty() => id.to_string(),
            _ => {
                self.sequence += 1;
                format!("g-{}", self.sequence)
            }
        };
        if self.games.contains_key(&game_id) {
            return Err((
                "ILLEGAL_ACTION".to_string(),
                format!("Game {game_id} already exists"),
            ));
        }
        let seed_mode = match params.get("seedMode").and_then(Value::as_str) {
            None | Some("seat") => SeedMode::Seat,
            Some("matchup") => SeedMode::Matchup,
            Some(other) => {
                return Err((
                    "INVALID_REQUEST".to_string(),
                    format!("Invalid seedMode: {other}"),
                ));
            }
        };
        let starting_player = match params.get("startingPlayer").and_then(Value::as_str) {
            None | Some("p1") => StartingPlayer::Fixed(PlayerId::P1),
            Some("p2") => StartingPlayer::Fixed(PlayerId::P2),
            Some("random") => StartingPlayer::Random,
            Some(other) => {
                return Err((
                    "INVALID_REQUEST".to_string(),
                    format!("Invalid startingPlayer: {other}"),
                ));
            }
        };
        let time_limit = match params.get("timeLimit") {
            None | Some(Value::Null) => None,
            Some(tl) => {
                let turns = tl.get("turns").and_then(Value::as_i64).ok_or_else(|| {
                    (
                        "INVALID_TIME_LIMIT".to_string(),
                        "timeLimit.turns must be an integer >= 1".to_string(),
                    )
                })?;
                if turns < 1 {
                    return Err((
                        "INVALID_TIME_LIMIT".to_string(),
                        "timeLimit.turns must be >= 1".to_string(),
                    ));
                }
                Some(turns as u32)
            }
        };
        let mut state = create_game_with_db(
            &self.db,
            &CreateGameInput {
                game_id: &game_id,
                p1: &p1,
                p2: &p2,
                seed,
                seed_mode,
                starting_player,
                time_limit,
                recorded_shuffles: None,
            },
        );
        let active = state.active_player;
        let obs = observe_protocol(&mut state, active, &self.db, None);
        self.game_deck_counts.insert(
            game_id.clone(),
            [count_cards(&p1.cards), count_cards(&p2.cards)],
        );
        self.games.insert(game_id, state);
        Ok(obs)
    }

    fn handle_observe(&mut self, params: &Value) -> Result<Value, (String, String)> {
        let game_id = params
            .get("gameId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "gameId is required".to_string(),
                )
            })?;
        let pid_str = params
            .get("playerId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "playerId is required".to_string(),
                )
            })?;
        let pid = parse_player_id(pid_str).map_err(|(c, m)| (c.to_string(), m))?;
        let state = self.games.get_mut(game_id).ok_or_else(|| {
            (
                "ILLEGAL_ACTION".to_string(),
                format!("Unknown game: {game_id}"),
            )
        })?;
        Ok(observe_protocol(state, pid, &self.db, None))
    }

    fn handle_act(&mut self, params: &Value) -> Result<Value, (String, String)> {
        let game_id = params
            .get("gameId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "gameId is required".to_string(),
                )
            })?;
        let revision = params
            .get("revision")
            .and_then(Value::as_u64)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "revision must be a non-negative integer".to_string(),
                )
            })? as u32;
        let action_id = params
            .get("actionId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "actionId is required".to_string(),
                )
            })?;
        let current = self.games.get(game_id).ok_or_else(|| {
            (
                "ILLEGAL_ACTION".to_string(),
                format!("Unknown game: {game_id}"),
            )
        })?;
        let (mut next, _events) = apply_action_checked(current, revision, "", action_id, &self.db)
            .map_err(parse_engine_error)?;
        let active = next.active_player;
        let obs = observe_protocol(&mut next, active, &self.db, None);
        self.games.insert(game_id.to_string(), next);
        Ok(obs)
    }

    fn handle_save(&self, params: &Value) -> Result<Value, (String, String)> {
        let game_id = params
            .get("gameId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "gameId is required".to_string(),
                )
            })?;
        let state = self.games.get(game_id).ok_or_else(|| {
            (
                "ILLEGAL_ACTION".to_string(),
                format!("Unknown game: {game_id}"),
            )
        })?;
        let state_val = serde_json::to_value(state)
            .map_err(|e| ("INTERNAL_ERROR".to_string(), format!("STATE_SER: {e}")))?;
        Ok(json!({
            "rules": self.rules_stamp_json(),
            "state": state_val,
        }))
    }

    fn handle_restore(&mut self, params: &Value) -> Result<Value, (String, String)> {
        let saved = params.get("saved").ok_or_else(|| {
            (
                "INVALID_REQUEST".to_string(),
                "saved is required".to_string(),
            )
        })?;
        let rules = saved.get("rules").ok_or_else(|| {
            (
                "INCOMPATIBLE_SAVE".to_string(),
                "saved.rules is missing".to_string(),
            )
        })?;
        let rules_version = rules.get("rulesVersion").and_then(Value::as_str);
        let card_data_hash = rules.get("cardDataHash").and_then(Value::as_str);
        let program_hash = rules.get("programHash").and_then(Value::as_str);
        if rules_version != Some(self.db.rules_version.as_str())
            || card_data_hash != Some(self.db.card_data_hash.as_str())
            || program_hash != Some(self.db.program_hash.as_str())
        {
            return Err((
                "INCOMPATIBLE_SAVE".to_string(),
                "Save rules stamp does not match this server build".to_string(),
            ));
        }
        let state_val = saved.get("state").ok_or_else(|| {
            (
                "INVALID_REQUEST".to_string(),
                "saved.state is missing".to_string(),
            )
        })?;
        let mut state: GameState = serde_json::from_value(state_val.clone()).map_err(|e| {
            (
                "INVALID_STATE".to_string(),
                format!("Failed to parse saved.state: {e}"),
            )
        })?;
        assert_game_state_invariants(&state, true, true, &self.db)
            .map_err(|e| ("INVALID_STATE".to_string(), e.to_string()))?;
        let game_id = match params.get("gameId").and_then(Value::as_str) {
            Some(id) if !id.is_empty() => id.to_string(),
            _ => state.game_id.clone(),
        };
        if self.games.contains_key(&game_id) {
            return Err((
                "ILLEGAL_ACTION".to_string(),
                format!("Game {game_id} already exists"),
            ));
        }
        let active = state.active_player;
        let obs = observe_protocol(&mut state, active, &self.db, None);
        let counts = [
            deck_counts_from_state(&state, PlayerId::P1),
            deck_counts_from_state(&state, PlayerId::P2),
        ];
        self.game_deck_counts.insert(game_id.clone(), counts);
        self.games.insert(game_id, state);
        Ok(obs)
    }

    fn handle_drop(&mut self, params: &Value) -> Result<Value, (String, String)> {
        let game_id = params
            .get("gameId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "gameId is required".to_string(),
                )
            })?;
        let dropped = self.games.remove(game_id).is_some();
        self.game_deck_counts.remove(game_id);
        Ok(json!({ "dropped": dropped }))
    }

    fn handle_scorer_choose(&mut self, params: &Value) -> Result<Value, (String, String)> {
        let (Some(scorer), Some(bound_assets)) = (&self.scorer, &self.bound_assets) else {
            return Err((
                "SCORER_NOT_LOADED".to_string(),
                "Start open-optcg-server with --assets and --model to enable scorer.choose"
                    .to_string(),
            ));
        };
        let game_id = params
            .get("gameId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                (
                    "INVALID_REQUEST".to_string(),
                    "gameId is required".to_string(),
                )
            })?;
        let state = self.games.get_mut(game_id).ok_or_else(|| {
            (
                "ILLEGAL_ACTION".to_string(),
                format!("Unknown game: {game_id}"),
            )
        })?;
        let seat = match params.get("playerId").and_then(Value::as_str) {
            Some(s) => parse_player_id(s).map_err(|(c, m)| (c.to_string(), m))?,
            None => state.active_player,
        };
        let own_deck = self.game_deck_counts.get(game_id).map(|pair| match seat {
            PlayerId::P1 => &pair[0],
            PlayerId::P2 => &pair[1],
        });
        let search_cfg: Option<SearchConfig> = match params.get("search") {
            None | Some(Value::Null) | Some(Value::Bool(false)) => None,
            Some(Value::Bool(true)) => Some(SearchConfig::default()),
            Some(obj @ Value::Object(_)) => {
                Some(serde_json::from_value(obj.clone()).map_err(|e| {
                    (
                        "INVALID_REQUEST".to_string(),
                        format!("Invalid search config: {e}"),
                    )
                })?)
            }
            Some(_) => {
                return Err((
                    "INVALID_REQUEST".to_string(),
                    "search must be a boolean or object".to_string(),
                ));
            }
        };
        if let Some(cfg) = search_cfg {
            let choice = search_choose_from_state(
                state,
                seat,
                scorer,
                &self.db,
                bound_assets,
                own_deck,
                CompactFeatures::default(),
                cfg,
            )
            .map_err(|e| ("SCORER_ERROR".to_string(), e.to_string()))?;
            serde_json::to_value(&choice)
                .map_err(|e| ("INTERNAL_ERROR".to_string(), format!("SCORER_SER: {e}")))
        } else {
            let choice = scorer
                .choose_from_state(
                    state,
                    seat,
                    &self.db,
                    bound_assets,
                    own_deck,
                    CompactFeatures::default(),
                )
                .map_err(|e| ("SCORER_ERROR".to_string(), e.to_string()))?;
            serde_json::to_value(&choice)
                .map_err(|e| ("INTERNAL_ERROR".to_string(), format!("SCORER_SER: {e}")))
        }
    }
}
