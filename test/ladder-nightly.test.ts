import { describe, expect, it } from "vitest";
import { FirstLegalAgent, turnOrderChoice } from "@one-piece-sim/agents/local";
import {
  findDeckManifest,
  requireSupportedDeck,
  type DeckManifest,
} from "@one-piece-sim/decks";
import {
  handleApi,
  LADDER_CLOCK_MS,
  type LadderConfig,
  type LadderEnv,
} from "@one-piece-sim/ladder";
import type { PlayerId } from "@one-piece-sim/protocol";
import { BrowserGameController } from "../packages/web/src/controller.js";
import { ladderMatchConfig } from "../packages/web/src/ladder.js";
import {
  startingPlayerFor,
  turnOrderChooser,
} from "../packages/web/src/turn-order.js";
import {
  verifyMatch,
  type ReportedMatch,
  type Verdict,
} from "../tools/ladder-verify.js";
import {
  exportVerified,
  expireOpen,
  markPublished,
  rebuildRatings,
  verifyReported,
} from "../tools/ladder-nightly.js";
import { ladderDatabase } from "./support/ladder-db.js";

const HUMAN = "OP11-041#14";
const BOT = "OP12-020#11";

/** Why a game was rejected, or "" when it was accepted. */
function rejection(verdict: Verdict): string {
  return verdict.ok ? "" : verdict.reason;
}

/** Who goes first after the roll: the bot's own pick, or "first" for the human. */
function rolledStart(seed: string, botDeck = BOT): PlayerId {
  const chooser = turnOrderChooser(seed);
  const choice =
    chooser === "p2"
      ? turnOrderChoice(requireSupportedDeck(botDeck).leader)
      : "first";
  return startingPlayerFor(chooser, choice);
}

/**
 * A whole game as the page would report it, both seats played by the first
 * legal action -- the verifier checks legality and the ending, not skill.
 * `stopAfter` cuts it short, for a concession.
 */
async function playGame(
  seed: string,
  stopAfter?: number,
  humanList?: DeckManifest,
) {
  const startingPlayer = rolledStart(seed);
  const game = new BrowserGameController(
    ladderMatchConfig({
      seed,
      humanDeck: humanList?.id ?? HUMAN,
      ...(humanList ? { humanList } : {}),
      botDeck: BOT,
      startingPlayer,
    }),
  );
  const agent = new FirstLegalAgent();
  while (
    game.activeObservation.phase !== "finished" &&
    (stopAfter === undefined || game.save().actions.length < stopAfter)
  ) {
    game.act((await agent.chooseAction(game.activeObservation)).actionId);
  }
  const final = game.activeObservation;
  return {
    startingPlayer,
    actions: game.save().actions as string[],
    rules: JSON.stringify(game.save().rules),
    winner: final.winner ?? null,
    finished: final.phase === "finished",
  };
}

function report(
  seed: string,
  played: Awaited<ReturnType<typeof playGame>>,
  overrides: Partial<ReportedMatch> = {},
): ReportedMatch {
  return {
    seed,
    humanDeck: JSON.stringify({ id: HUMAN }),
    botDeck: BOT,
    startingPlayer: played.startingPlayer,
    actions: played.actions,
    ending: "engine",
    winner: played.winner,
    rules: played.rules,
    startedAt: 0,
    finishedAt: 20 * 60 * 1000,
    clockMs: LADDER_CLOCK_MS,
    ...overrides,
  };
}

describe("ladder verification", () => {
  it("accepts a game that replays to its reported result", async () => {
    const played = await playGame("ranked-honest");
    expect(played.finished).toBe(true);
    expect(verifyMatch(report("ranked-honest", played))).toEqual({ ok: true });
  });

  it("rejects an action the engine never offered", async () => {
    const played = await playGame("ranked-forged");
    const actions = [...played.actions];
    actions.splice(5, 1, "r5:attack:p1-leader:p2-leader");
    const verdict = verifyMatch(report("ranked-forged", played, { actions }));
    expect(rejection(verdict)).toContain("replay failed");
  });

  it("rejects a winner the game did not have", async () => {
    const played = await playGame("ranked-winner");
    const winner = played.winner === "p1" ? "p2" : "p1";
    expect(
      rejection(verifyMatch(report("ranked-winner", played, { winner }))),
    ).toContain("different winner");
  });

  it("accepts a concession mid-game, but not one after the game had ended", async () => {
    const partial = await playGame("ranked-concede", 20);
    expect(partial.finished).toBe(false);
    expect(
      verifyMatch(
        report("ranked-concede", partial, { ending: "concede", winner: "p2" }),
      ),
    ).toEqual({ ok: true });
    const whole = await playGame("ranked-concede");
    expect(
      verifyMatch(
        report("ranked-concede", whole, { ending: "concede", winner: "p2" }),
      ),
    ).toMatchObject({ ok: false });
  });

  it("rejects a timeout reported sooner than the clock could run out", async () => {
    const partial = await playGame("ranked-timeout", 20);
    const early = report("ranked-timeout", partial, {
      ending: "timeout",
      winner: "p2",
      finishedAt: LADDER_CLOCK_MS - 1,
    });
    expect(rejection(verifyMatch(early))).toContain("faster");
  });

  it("rejects a turn order the bot would not have picked when it won the roll", async () => {
    let seed = "ranked-roll-0";
    for (let index = 1; turnOrderChooser(seed) !== "p2"; index += 1)
      seed = `ranked-roll-${index}`;
    const played = await playGame(seed, 10);
    const swapped = played.startingPlayer === "p1" ? "p2" : "p1";
    expect(
      rejection(
        verifyMatch(
          report(seed, played, {
            ending: "concede",
            winner: "p2",
            startingPlayer: swapped,
          }),
        ),
      ),
    ).toContain("turn order");
  });

  it("rejects a built deck that is not legal", async () => {
    const played = await playGame("ranked-deck", 10);
    const shipped = findDeckManifest(HUMAN)!;
    const [first] = Object.keys(shipped.cards);
    const cards = { ...shipped.cards, [first!]: 9 };
    const humanDeck = JSON.stringify({
      id: "CUSTOM-1",
      leader: shipped.leader,
      cards,
    });
    expect(
      rejection(
        verifyMatch(
          report("ranked-deck", played, {
            humanDeck,
            ending: "concede",
            winner: "p2",
          }),
        ),
      ),
    ).toContain("illegal deck");
  });
});

describe("ladder nightly job", () => {
  const config: LadderConfig = {
    build: "build-a",
    model: "model-test",
    clockMs: LADDER_CLOCK_MS,
    opponents: [{ deck: BOT, leader: requireSupportedDeck(BOT).leader }],
  };
  const KEY = "ab".repeat(32);

  it("publishes verified games without a player, rates without rejected ones, and drops published traces", async () => {
    const db = ladderDatabase();
    const env: LadderEnv = { DB: db, LADDER_CONFIG: JSON.stringify(config) };
    const call = async (
      method: string,
      path: string,
      body?: unknown,
      now = 1_000,
    ) =>
      (await handleApi(
        new Request(`https://ladder.test${path}`, {
          method,
          headers: { authorization: `Bearer ${KEY}` },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        env,
        now,
      ).then((response) => response.json())) as Record<string, string>;
    await call("POST", "/api/player", { name: "Nami" });

    // One honest game, reported as played.
    const honest = await call("POST", "/api/match", {
      build: "build-a",
      deck: HUMAN,
    });
    const played = await playGameOn(honest.seed!);
    await call("POST", `/api/match/${honest.matchId!}/finish`, {
      ending: "engine",
      winner: played.winner,
      startingPlayer: played.startingPlayer,
      actions: played.actions,
      rules: JSON.parse(played.rules) as unknown,
    });
    // One forged win: a concession's actions reported as a win.
    const forged = await call("POST", "/api/match", {
      build: "build-a",
      deck: HUMAN,
    });
    const partial = await playGameOn(forged.seed!, 12);
    await call("POST", `/api/match/${forged.matchId!}/finish`, {
      ending: "engine",
      winner: "p1",
      startingPlayer: partial.startingPlayer,
      actions: partial.actions,
    });
    // One dealt and never reported.
    await call("POST", "/api/match", { build: "build-a", deck: HUMAN });
    db.sqlite
      .prepare("UPDATE matches SET started_at = 0 WHERE status = 'playing'")
      .run();

    expect(await expireOpen(db, 10 * 60 * 60 * 1000)).toBe(1);
    const summary = await verifyReported(db);
    expect(summary.verified).toBe(1);
    expect(summary.rejected).toEqual([
      {
        id: forged.matchId,
        reason: "reported finished, but the game was not over",
      },
    ]);

    await rebuildRatings(db);
    const player = db.sqlite.prepare("SELECT games, wins FROM players").get();
    // The honest game and the abandoned one; the forged win is gone.
    expect(player).toEqual({ games: 2, wins: played.winner === "p1" ? 1 : 0 });

    const { rows, matchIds } = await exportVerified(db);
    expect(matchIds).toEqual([honest.matchId]);
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain("Nami");
    expect(text).not.toContain(honest.matchId);
    expect(rows[0]).toMatchObject({
      human: { seat: "p1", deck: { id: HUMAN } },
      bot: { seat: "p2", deck: BOT, pilot: "scorer" },
      seed: honest.seed,
      actions: played.actions,
    });

    await markPublished(db, matchIds);
    expect(
      db.sqlite
        .prepare(
          "SELECT published, seed, actions, human_deck FROM matches WHERE id = ?",
        )
        .get(honest.matchId!),
    ).toEqual({ published: 1, seed: null, actions: null, human_deck: null });
    expect((await exportVerified(db)).rows).toEqual([]);
  });

  it("publishes a built deck under a neutral id, and rejects a row it cannot read without stopping", async () => {
    const db = ladderDatabase();
    const env: LadderEnv = { DB: db, LADDER_CONFIG: JSON.stringify(config) };
    const call = async (method: string, path: string, body?: unknown) =>
      (await handleApi(
        new Request(`https://ladder.test${path}`, {
          method,
          headers: { authorization: `Bearer ${KEY}` },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        env,
        1_000,
      ).then((response) => response.json())) as Record<string, string>;
    await call("POST", "/api/player", { name: "Nami" });
    const shipped = findDeckManifest(HUMAN)!;
    const list = { leader: shipped.leader, cards: shipped.cards };

    const built = await call("POST", "/api/match", {
      build: "build-a",
      deck: "CUSTOM-MYSECRETNAME",
      list,
    });
    const played = await playGame(built.seed!, undefined, {
      id: "CUSTOM-MYSECRETNAME",
      ...list,
    });
    await call("POST", `/api/match/${built.matchId!}/finish`, {
      ending: "engine",
      winner: played.winner,
      startingPlayer: played.startingPlayer,
      actions: played.actions,
    });
    const broken = await call("POST", "/api/match", {
      build: "build-a",
      deck: HUMAN,
    });
    await call("POST", `/api/match/${broken.matchId!}/finish`, {
      ending: "concede",
      startingPlayer: "p1",
      actions: [],
    });
    db.sqlite
      .prepare("UPDATE matches SET human_deck = '{not json' WHERE id = ?")
      .run(broken.matchId!);

    const summary = await verifyReported(db);
    expect(summary.verified).toBe(1);
    expect(summary.rejected.map((entry) => entry.id)).toEqual([broken.matchId]);
    expect(summary.rejected[0]!.reason).toContain("could not be checked");

    const { rows } = await exportVerified(db);
    expect(rows[0]!.human.deck).toEqual({ id: "custom", ...list });
    expect(JSON.stringify(rows)).not.toContain("MYSECRETNAME");
  });
});

/** Like playGame, on a seed the Worker dealt. */
function playGameOn(seed: string, stopAfter?: number) {
  return playGame(seed, stopAfter);
}
