/**
 * The ladder's nightly job: check the day's ranked games, rebuild the ratings
 * without the ones that fail, and write the ones that pass as dataset rows.
 *
 *   pnpm ladder:nightly --out ladder-export
 *     expires abandoned games, verifies reported ones, rebuilds every rating,
 *     and writes ladder-export/data/<day>.jsonl plus ladder-export/published.json
 *   pnpm ladder:nightly --mark-published ladder-export/published.json
 *     after the upload: marks those games published and drops their traces
 *     from D1, so the public dataset is the only copy
 *
 * It reaches D1 over Cloudflare's HTTP API (CLOUDFLARE_ACCOUNT_ID,
 * CLOUDFLARE_API_TOKEN, LADDER_D1_ID), because replaying a game takes the
 * engine and ~100 ms, which a free Worker's 10 ms of CPU cannot spend. See
 * .github/workflows/ladder-nightly.yml and packages/ladder/README.md.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LADDER_CLOCK_MS,
  MATCH_TTL_MS,
  replayRatings,
  INITIAL_RATING,
  type Database,
  type Ending,
  type PreparedStatement,
  type Score,
} from "@one-piece-sim/ladder";
import type { PlayerId } from "@one-piece-sim/protocol";
import { verifyMatch, type Verdict } from "./ladder-verify.js";

/** Close every game dealt longer ago than the Worker would still rate it. */
export async function expireOpen(db: Database, now: number): Promise<number> {
  const stale = await db
    .prepare(
      "SELECT id FROM matches WHERE status = 'playing' AND started_at < ?",
    )
    .bind(now - MATCH_TTL_MS)
    .all<{ id: string }>();
  for (const { id } of stale.results) {
    await db
      .prepare(
        `UPDATE matches SET status = 'forfeit', ending = 'abandoned', winner = 'p2',
           finished_at = ? WHERE id = ?`,
      )
      .bind(now, id)
      .run();
  }
  return stale.results.length;
}

interface FinishedRow {
  id: string;
  seed: string;
  human_deck: string;
  bot_deck: string;
  starting_player: PlayerId;
  actions: string;
  ending: Ending;
  winner: PlayerId | null;
  rules: string | null;
  started_at: number;
  finished_at: number;
}

export interface VerifySummary {
  verified: number;
  rejected: { id: string; reason: string }[];
  unverifiable: number;
}

/**
 * One row's verdict. Anything that throws is the row's fault -- its fields came
 * from a player -- so it rejects that game instead of stopping the night's run
 * and leaving every other game unchecked.
 */
function checkRow(row: FinishedRow): Verdict {
  try {
    return verifyMatch({
      seed: row.seed,
      humanDeck: row.human_deck,
      botDeck: row.bot_deck,
      startingPlayer: row.starting_player,
      actions: JSON.parse(row.actions) as string[],
      ending: row.ending,
      winner: row.winner,
      rules: row.rules,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      clockMs: LADDER_CLOCK_MS,
    });
  } catch (error) {
    return {
      ok: false,
      reason: `could not be checked: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Replay every reported game not yet checked, and record each verdict. */
export async function verifyReported(db: Database): Promise<VerifySummary> {
  const rows = await db
    .prepare(
      `SELECT id, seed, human_deck, bot_deck, starting_player, actions, ending, winner,
         rules, started_at, finished_at
       FROM matches WHERE status = 'finished' ORDER BY seq`,
    )
    .all<FinishedRow>();
  const summary: VerifySummary = { verified: 0, rejected: [], unverifiable: 0 };
  for (const row of rows.results) {
    const verdict = checkRow(row);
    const status = verdict.ok
      ? "verified"
      : verdict.unverifiable
        ? "unverified"
        : "rejected";
    if (verdict.ok) summary.verified += 1;
    else if (verdict.unverifiable) summary.unverifiable += 1;
    else summary.rejected.push({ id: row.id, reason: verdict.reason });
    await db
      .prepare("UPDATE matches SET status = ?, verdict = ? WHERE id = ?")
      .bind(status, verdict.ok ? null : verdict.reason, row.id)
      .run();
  }
  return summary;
}

function scoreOf(winner: PlayerId | null): Score {
  if (winner === "p1") return 1;
  return winner === "p2" ? 0 : 0.5;
}

/**
 * Every rating from the start, in the order the games were dealt.
 *
 * Rebuilt whole each night rather than patched, so a rejected game's effect on
 * everyone it touched -- including the bot and, through the bot, every later
 * opponent -- is gone, and the table is exactly what the published games plus
 * the still-private recent ones produce. A game reported while this runs is
 * overwritten and comes back in tomorrow's rebuild.
 */
export async function rebuildRatings(db: Database): Promise<void> {
  const games = await db
    .prepare(
      `SELECT player_id, bot_id, winner FROM matches
       WHERE status IN ('finished', 'verified', 'unverified', 'forfeit') ORDER BY seq`,
    )
    .all<{
      player_id: string | null;
      bot_id: string;
      winner: PlayerId | null;
    }>();
  const table = replayRatings(
    games.results.map((game) => ({
      playerId: game.player_id,
      botId: game.bot_id,
      score: scoreOf(game.winner),
    })),
  );
  const writes: PreparedStatement[] = [
    db
      .prepare("UPDATE players SET rating = ?, games = 0, wins = 0")
      .bind(INITIAL_RATING),
    db
      .prepare("UPDATE bots SET rating = ?, games = 0, wins = 0")
      .bind(INITIAL_RATING),
  ];
  for (const [id, entry] of table.players)
    writes.push(
      db
        .prepare(
          "UPDATE players SET rating = ?, games = ?, wins = ? WHERE id = ?",
        )
        .bind(entry.rating, entry.games, entry.wins, id),
    );
  for (const [id, entry] of table.bots)
    writes.push(
      db
        .prepare("UPDATE bots SET rating = ?, games = ?, wins = ? WHERE id = ?")
        .bind(entry.rating, entry.games, entry.wins, id),
    );
  await db.batch(writes);
}

/**
 * One published game.
 *
 * No player, no name, no match id (the D1 row keeps that, and it is linked to a
 * player there): a fresh id and the day. The human's deck is there in full,
 * because a deck they built is part of what the game is -- which also means an
 * unusual list can tie one person's games together, and the consent line on the
 * ranked screen says so.
 */
export interface DatasetRow {
  id: string;
  day: string;
  model: string;
  rules: unknown;
  human: {
    seat: "p1";
    deck:
      | { id: string }
      | {
          id: "custom";
          leader: string;
          cards: Record<string, number>;
          format?: "standard" | "extra";
        };
  };
  bot: { seat: "p2"; deck: string; pilot: "scorer" };
  seed: string;
  startingPlayer: PlayerId;
  actions: string[];
  ending: Ending;
  winner: PlayerId | null;
}

/**
 * The human's deck as published: a shipped deck by its id, a built one by its
 * list. A built deck's own id is whatever the player's browser sent, so it is
 * replaced rather than published.
 */
function publishedDeck(stored: string): DatasetRow["human"]["deck"] {
  const deck = JSON.parse(stored) as {
    id: string;
    leader?: string;
    cards?: Record<string, number>;
    format?: "standard" | "extra";
  };
  if (!deck.leader || !deck.cards) return { id: deck.id };
  return {
    id: "custom",
    leader: deck.leader,
    cards: deck.cards,
    ...(deck.format ? { format: deck.format } : {}),
  };
}

export async function exportVerified(
  db: Database,
): Promise<{ rows: DatasetRow[]; matchIds: string[] }> {
  const verified = await db
    .prepare(
      `SELECT m.id, m.seed, m.human_deck, m.bot_deck, m.starting_player, m.actions,
         m.ending, m.winner, m.rules, m.finished_at, b.model
       FROM matches m JOIN bots b ON b.id = m.bot_id
       WHERE m.status = 'verified' AND m.published = 0 ORDER BY m.seq`,
    )
    .all<FinishedRow & { model: string }>();
  const rows = verified.results.map((row): DatasetRow => ({
    id: crypto.randomUUID(),
    day: new Date(row.finished_at).toISOString().slice(0, 10),
    model: row.model,
    rules: row.rules ? (JSON.parse(row.rules) as unknown) : null,
    human: { seat: "p1", deck: publishedDeck(row.human_deck) },
    bot: { seat: "p2", deck: row.bot_deck, pilot: "scorer" },
    seed: row.seed,
    startingPlayer: row.starting_player,
    actions: JSON.parse(row.actions) as string[],
    ending: row.ending,
    winner: row.winner,
  }));
  // Shuffled, so a row's place in the file says nothing about the order the
  // games were played in -- the order the D1 rows, and their players, share.
  for (let index = rows.length - 1; index > 0; index -= 1) {
    const other = crypto.getRandomValues(new Uint32Array(1))[0]! % (index + 1);
    [rows[index], rows[other]] = [rows[other]!, rows[index]!];
  }
  return { rows, matchIds: verified.results.map((row) => row.id) };
}

/** After the upload: the dataset holds the trace now, so D1 lets it go. */
export async function markPublished(
  db: Database,
  matchIds: readonly string[],
): Promise<void> {
  await db.batch(
    matchIds.map((id) =>
      db
        .prepare(
          `UPDATE matches SET published = 1, seed = NULL, actions = NULL, human_deck = NULL
           WHERE id = ? AND status = 'verified'`,
        )
        .bind(id),
    ),
  );
}

/**
 * D1 over Cloudflare's HTTP API. `batch` runs its statements one request at a
 * time, which is not atomic; every write this job makes is safe to repeat.
 */
export function d1OverHttp(
  accountId: string,
  databaseId: string,
  token: string,
): Database {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  const query = async (
    sql: string,
    params: unknown[],
  ): Promise<Record<string, unknown>[]> => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ sql, params }),
    });
    const body = (await response.json()) as {
      success: boolean;
      errors?: { message: string }[];
      result?: { results: Record<string, unknown>[] }[];
    };
    if (!response.ok || !body.success)
      throw new Error(
        `D1: ${body.errors?.map((e) => e.message).join("; ") ?? response.status}`,
      );
    return body.result?.[0]?.results ?? [];
  };
  /* eslint-disable @typescript-eslint/no-unnecessary-type-parameters -- see PreparedStatement */
  const statement = (
    sql: string,
    params: unknown[] = [],
  ): PreparedStatement => ({
    bind: (...values) => statement(sql, values),
    first: async <T>() =>
      ((await query(sql, params))[0] as T | undefined) ?? null,
    all: async <T>() => ({ results: (await query(sql, params)) as T[] }),
    run: () => query(sql, params),
  });
  /* eslint-enable @typescript-eslint/no-unnecessary-type-parameters */
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => {
      const results = [];
      for (const entry of statements) results.push(await entry.run());
      return results;
    },
  };
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set; see packages/ladder/README.md.`);
  return value;
}

async function main(argv: readonly string[]): Promise<void> {
  const db = d1OverHttp(
    requireEnv("CLOUDFLARE_ACCOUNT_ID"),
    requireEnv("LADDER_D1_ID"),
    requireEnv("CLOUDFLARE_API_TOKEN"),
  );
  const markIndex = argv.indexOf("--mark-published");
  if (markIndex >= 0) {
    const file = argv[markIndex + 1];
    if (!file)
      throw new Error("--mark-published needs the published.json path");
    const ids = JSON.parse(await readFile(file, "utf8")) as string[];
    await markPublished(db, ids);
    console.log(`Marked ${ids.length} games published.`);
    return;
  }
  const outIndex = argv.indexOf("--out");
  const out = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (!out)
    throw new Error(
      "usage: ladder-nightly --out <dir> | --mark-published <file>",
    );
  const now = Date.now();
  const expired = await expireOpen(db, now);
  const summary = await verifyReported(db);
  await rebuildRatings(db);
  const { rows, matchIds } = await exportVerified(db);
  await mkdir(join(out, "data"), { recursive: true });
  const day = new Date(now).toISOString().slice(0, 10);
  if (rows.length > 0)
    await writeFile(
      join(out, "data", `${day}.jsonl`),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
  await writeFile(join(out, "published.json"), JSON.stringify(matchIds));
  console.log(
    `Expired ${expired}; verified ${summary.verified}, rejected ${summary.rejected.length}, unverifiable ${summary.unverifiable}; exported ${rows.length}.`,
  );
  for (const { id, reason } of summary.rejected)
    console.log(`  rejected ${id}: ${reason}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main(process.argv.slice(2));
}
