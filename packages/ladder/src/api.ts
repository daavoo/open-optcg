/**
 * The ladder's HTTP API: register a name, deal a match, report it, read the
 * table.
 *
 * The game itself never touches this Worker. The page plays it locally against
 * the learned model and reports the action list when it ends; this file only
 * deals the seed and the bot beforehand (so neither can be chosen) and rates
 * the result afterwards. Every handler is a few indexed queries, which keeps
 * the whole API inside a free Worker's CPU budget -- replaying the game to
 * check it is the nightly job's work (tools/ladder-nightly.ts).
 */
import type { Database } from "./db.js";
import { INITIAL_RATING, rateGame, type Score } from "./elo.js";
import { rateLimit, type RateLimitEnv } from "./rate-limit.js";
import {
  cleanName,
  LISTED_AFTER_GAMES,
  parseFinishRequest,
  parseStartRequest,
  type BotRow,
  type FinishResponse,
  type LadderConfig,
  type LadderRow,
  type LadderView,
  type StartResponse,
} from "./wire.js";

export interface LadderEnv extends RateLimitEnv {
  DB: Database;
  /** The build's config as JSON; read from the static assets when absent. */
  LADDER_CONFIG?: string;
  ASSETS?: { fetch(request: Request | string): Promise<Response> };
}

/**
 * How long a dealt match may go unreported before it counts as a loss.
 *
 * Two fifteen-minute clocks plus the bot's thinking and a reload's worth of
 * slack. Past it the player has closed the tab on a game they were losing,
 * and a game nobody reports must cost what conceding it would, or closing the
 * tab becomes the way to concede.
 */
export const MATCH_TTL_MS = 50 * 60 * 1000;

/** Longest request body accepted; a 3,000-action game is well under it. */
const MAX_BODY_BYTES = 256 * 1024;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, "Too large.");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Not JSON.");
  }
}

function randomHex(bytes: number): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return [...values]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function randomBelow(limit: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % limit;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * The player's id: the sha256 of the key their browser sends, or null.
 *
 * The key is 32 random bytes the page made; hashing it means the table holds
 * nothing that would let a reader of the database act as the player.
 */
async function playerId(request: Request): Promise<string | null> {
  const key = /^Bearer ([0-9a-f]{64})$/.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  return key ? sha256Hex(key) : null;
}

async function requirePlayer(request: Request): Promise<string> {
  const id = await playerId(request);
  if (!id) throw new HttpError(401, "No player key.");
  return id;
}

let cachedConfig: { source: string; config: LadderConfig } | null = null;

async function loadConfig(
  env: LadderEnv,
  request: Request,
): Promise<LadderConfig> {
  let source = env.LADDER_CONFIG;
  if (source === undefined) {
    const response = await env.ASSETS?.fetch(
      new URL("/ladder-config.json", request.url).toString(),
    );
    if (!response?.ok)
      throw new HttpError(503, "This deploy has no ladder config.");
    source = await response.text();
  }
  if (cachedConfig?.source === source) return cachedConfig.config;
  const config = JSON.parse(source) as LadderConfig;
  cachedConfig = { source, config };
  return config;
}

function day(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

interface PlayerRecord {
  name: string;
  tag: number;
  rating: number;
  games: number;
  wins: number;
}

function row(player: PlayerRecord): LadderRow {
  return {
    name: player.name,
    tag: player.tag,
    rating: Math.round(player.rating),
    games: player.games,
    wins: player.wins,
  };
}

async function findPlayer(
  db: Database,
  id: string,
): Promise<PlayerRecord | null> {
  return db
    .prepare("SELECT name, tag, rating, games, wins FROM players WHERE id = ?")
    .bind(id)
    .first<PlayerRecord>();
}

/** `POST /api/player`: take a name, or change it, keeping the rating. */
async function setName(
  request: Request,
  env: LadderEnv,
  now: number,
): Promise<Response> {
  const id = await requirePlayer(request);
  const body = await readJson(request);
  const name = cleanName((body as { name?: unknown } | null)?.name);
  if (!name)
    throw new HttpError(
      400,
      "A name is 3 to 20 letters, digits, spaces, dots, dashes or underscores.",
    );
  const existing = await findPlayer(env.DB, id);
  if (existing?.name === name) return json(row(existing));
  // The tag is what lets two people pick the same name; a handful of tries
  // is plenty while fewer than a few thousand players share one.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const tag = 1000 + randomBelow(9000);
    const taken = await env.DB.prepare(
      "SELECT 1 FROM players WHERE name = ? AND tag = ?",
    )
      .bind(name, tag)
      .first();
    if (taken) continue;
    if (existing) {
      await env.DB.prepare("UPDATE players SET name = ?, tag = ? WHERE id = ?")
        .bind(name, tag, id)
        .run();
    } else {
      await env.DB.prepare(
        "INSERT INTO players (id, name, tag, rating, created_day) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(id, name, tag, INITIAL_RATING, day(now))
        .run();
    }
    return json(row((await findPlayer(env.DB, id))!));
  }
  throw new HttpError(409, "That name is crowded; try another.");
}

/**
 * `DELETE /api/player`: forget this player.
 *
 * Their row goes, and their matches lose the link to it. Games already
 * published stay in the dataset -- they carry no player id, so there is
 * nothing in them to delete -- and games not yet published are dropped.
 */
async function deletePlayer(
  request: Request,
  env: LadderEnv,
): Promise<Response> {
  const id = await requirePlayer(request);
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM matches WHERE player_id = ? AND published = 0",
    ).bind(id),
    env.DB.prepare(
      "UPDATE matches SET player_id = NULL WHERE player_id = ?",
    ).bind(id),
    env.DB.prepare("DELETE FROM players WHERE id = ?").bind(id),
  ]);
  return json({ deleted: true });
}

interface OpenMatch {
  id: string;
  bot_id: string;
}

/** Rate one game for both sides and close it with `status`. */
async function settle(
  db: Database,
  playerIdValue: string,
  match: OpenMatch,
  score: Score,
  fields: {
    status: string;
    finishedAt: number;
    ending: string;
    winner: string | null;
    startingPlayer?: string;
    actions?: string;
    rules?: string;
  },
): Promise<FinishResponse> {
  const player = await db
    .prepare("SELECT rating, games FROM players WHERE id = ?")
    .bind(playerIdValue)
    .first<{ rating: number; games: number }>();
  const bot = await db
    .prepare("SELECT rating FROM bots WHERE id = ?")
    .bind(match.bot_id)
    .first<{ rating: number }>();
  const before = player?.rating ?? INITIAL_RATING;
  const next = rateGame(before, bot?.rating ?? INITIAL_RATING, score);
  await db.batch([
    db
      .prepare(
        `UPDATE matches SET status = ?, finished_at = ?, ending = ?, winner = ?,
           starting_player = ?, actions = ?, rules = ? WHERE id = ?`,
      )
      .bind(
        fields.status,
        fields.finishedAt,
        fields.ending,
        fields.winner,
        fields.startingPlayer ?? null,
        fields.actions ?? null,
        fields.rules ?? null,
        match.id,
      ),
    db
      .prepare(
        "UPDATE players SET rating = ?, games = games + 1, wins = wins + ? WHERE id = ?",
      )
      .bind(next.human, score === 1 ? 1 : 0, playerIdValue),
    db
      .prepare(
        "UPDATE bots SET rating = ?, games = games + 1, wins = wins + ? WHERE id = ?",
      )
      .bind(next.bot, score === 0 ? 1 : 0, match.bot_id),
  ]);
  return {
    score,
    rating: Math.round(next.human),
    delta: Math.round(next.human - before),
    games: (player?.games ?? 0) + 1,
  };
}

/**
 * Close every match this player left open as a loss.
 *
 * Run before dealing a new one, so a player has at most one game in play: a
 * second deal while the first is open would let them play both and report
 * only the better.
 */
async function forfeitOpen(
  db: Database,
  id: string,
  now: number,
): Promise<void> {
  const open = await db
    .prepare(
      "SELECT id, bot_id FROM matches WHERE player_id = ? AND status = 'playing'",
    )
    .bind(id)
    .all<OpenMatch>();
  for (const match of open.results) {
    await settle(db, id, match, 0, {
      status: "forfeit",
      finishedAt: now,
      ending: "abandoned",
      winner: "p2",
    });
  }
}

/** `POST /api/match`: deal a seed and a bot for one ranked game. */
async function startMatch(
  request: Request,
  env: LadderEnv,
  now: number,
): Promise<Response> {
  const id = await requirePlayer(request);
  const start = parseStartRequest(await readJson(request));
  if (!start)
    throw new HttpError(400, "That is not a deck this ladder can deal.");
  const config = await loadConfig(env, request);
  if (start.build !== config.build)
    throw new HttpError(
      409,
      "A new version of the app is out. Reload the page to play ranked.",
    );
  if (!(await findPlayer(env.DB, id)))
    throw new HttpError(403, "Choose a name first.");
  if (config.opponents.length === 0)
    throw new HttpError(503, "No bots are configured.");
  await forfeitOpen(env.DB, id, now);

  const opponent = config.opponents[randomBelow(config.opponents.length)]!;
  const botId = `${config.model}/${opponent.deck}`;
  const matchId = randomHex(12);
  const seed = `ranked-${randomHex(16)}`;
  const humanDeck = start.list
    ? JSON.stringify({ id: start.deck, ...start.list })
    : JSON.stringify({ id: start.deck });
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO bots (id, model, deck, rating) VALUES (?, ?, ?, ?)",
    ).bind(botId, config.model, opponent.deck, INITIAL_RATING),
    env.DB.prepare(
      `INSERT INTO matches (id, seq, player_id, bot_id, build, seed, human_deck, bot_deck, started_at, status)
       VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM matches), ?, ?, ?, ?, ?, ?, ?, 'playing')`,
    ).bind(
      matchId,
      id,
      botId,
      config.build,
      seed,
      humanDeck,
      opponent.deck,
      now,
    ),
  ]);
  const response: StartResponse = {
    matchId,
    seed,
    botDeck: opponent.deck,
    clockMs: config.clockMs,
  };
  return json(response);
}

/**
 * `POST /api/match/:id/finish`: rate a finished game.
 *
 * The result is taken as reported and rated at once; the nightly job replays
 * it, and a game that does not replay to this result is struck and every
 * rating rebuilt without it. Reporting late is a loss (`MATCH_TTL_MS`).
 */
async function finishMatch(
  request: Request,
  env: LadderEnv,
  matchId: string,
  now: number,
): Promise<Response> {
  const id = await requirePlayer(request);
  const finish = parseFinishRequest(await readJson(request));
  if (!finish) throw new HttpError(400, "That is not a finished game.");
  const match = await env.DB.prepare(
    "SELECT id, bot_id, started_at, status FROM matches WHERE id = ? AND player_id = ?",
  )
    .bind(matchId, id)
    .first<OpenMatch & { started_at: number; status: string }>();
  if (!match) throw new HttpError(404, "No such match.");
  if (match.status !== "playing")
    throw new HttpError(409, "That match is already over.");
  const late = now - match.started_at > MATCH_TTL_MS;
  const score: Score = late
    ? 0
    : finish.ending !== "engine"
      ? 0
      : finish.winner === "p1"
        ? 1
        : finish.winner === "p2"
          ? 0
          : 0.5;
  const result = await settle(env.DB, id, match, score, {
    status: late ? "forfeit" : "finished",
    finishedAt: now,
    ending: late ? "late" : finish.ending,
    winner: score === 1 ? "p1" : score === 0 ? "p2" : null,
    startingPlayer: finish.startingPlayer,
    actions: JSON.stringify(finish.actions),
    ...(finish.rules ? { rules: JSON.stringify(finish.rules) } : {}),
  });
  return json(result);
}

/** `GET /api/ladder`: the table, the bots, and the caller's own row. */
async function ladder(request: Request, env: LadderEnv): Promise<Response> {
  const id = await playerId(request);
  const players = await env.DB.prepare(
    `SELECT name, tag, rating, games, wins FROM players
     WHERE games >= ? ORDER BY rating DESC LIMIT 100`,
  )
    .bind(LISTED_AFTER_GAMES)
    .all<PlayerRecord>();
  const bots = await env.DB.prepare(
    "SELECT deck, model, rating, games, wins FROM bots WHERE games > 0 ORDER BY rating DESC",
  ).all<BotRow>();
  const you = id ? await findPlayer(env.DB, id) : null;
  const view: LadderView = {
    players: players.results.map(row),
    bots: bots.results.map((bot) => ({
      ...bot,
      rating: Math.round(bot.rating),
    })),
    you: you ? row(you) : null,
  };
  return json(view);
}

/**
 * Answer one `/api/*` request. `now` is passed in so the suite can move time
 * without waiting for it.
 */
export async function handleApi(
  request: Request,
  env: LadderEnv,
  now: number = Date.now(),
): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (request.method !== "GET") {
      const verdict = await rateLimit(env, request);
      if (verdict === "unconfigured")
        throw new HttpError(503, "This deploy is missing its rate limiter.");
      if (verdict === "refused")
        throw new HttpError(429, "Too many requests; wait a minute.");
    }
    if (url.pathname === "/api/ladder" && request.method === "GET")
      return await ladder(request, env);
    if (url.pathname === "/api/player" && request.method === "POST")
      return await setName(request, env, now);
    if (url.pathname === "/api/player" && request.method === "DELETE")
      return await deletePlayer(request, env);
    if (url.pathname === "/api/match" && request.method === "POST")
      return await startMatch(request, env, now);
    const finish = /^\/api\/match\/([0-9a-f]{24})\/finish$/.exec(url.pathname);
    if (finish && request.method === "POST")
      return await finishMatch(request, env, finish[1]!, now);
    throw new HttpError(404, "Not found.");
  } catch (error) {
    if (error instanceof HttpError)
      return json({ error: error.message }, error.status);
    throw error;
  }
}
