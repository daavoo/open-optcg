/**
 * Whether one reported ranked game is a game the engine would have played.
 *
 * The page plays ranked games locally, so the Worker rates whatever it is
 * told; this is where that is checked. It rebuilds the game through the same
 * controller the page used (`BrowserGameController`) from the server's seed,
 * the dealt decks and the reported actions, and accepts it only when every
 * action was legal, the turn order is one the roll allowed, and the game ended
 * the way it was reported.
 *
 * What this does not check is the bot's seat: a client could have played the
 * bot's moves itself, badly. That needs the learned model run at every bot
 * decision, with the same WASM build the page ran.
 */
import { turnOrderChoice } from "@one-piece-sim/agents/local";
import {
  requireSupportedDeck,
  validateDeck,
  type DeckManifest,
} from "@one-piece-sim/decks";
import { describeStampMismatch } from "@one-piece-sim/engine-core";
import type { PlayerId } from "@one-piece-sim/protocol";
import type { Ending } from "@one-piece-sim/ladder";
import { BrowserGameController } from "../packages/web/src/controller.js";
import { ladderMatchConfig } from "../packages/web/src/ladder.js";
import {
  startingPlayerFor,
  turnOrderChooser,
} from "../packages/web/src/turn-order.js";

/** A finished match as the nightly job reads it out of D1. */
export interface ReportedMatch {
  seed: string;
  /** `{"id": ...}`, plus `leader` and `cards` for a deck the player built. */
  humanDeck: string;
  botDeck: string;
  startingPlayer: PlayerId;
  actions: readonly string[];
  ending: Ending;
  /** The winner the Worker rated; null for a draw. */
  winner: PlayerId | null;
  rules: string | null;
  startedAt: number;
  finishedAt: number;
  clockMs: number;
}

export type Verdict =
  { ok: true } | { ok: false; unverifiable?: true; reason: string };

function humanDeck(raw: string): { id: string; list?: DeckManifest } {
  const parsed = JSON.parse(raw) as {
    id: string;
    leader?: string;
    cards?: Record<string, number>;
    format?: DeckManifest["format"];
  };
  if (parsed.leader && parsed.cards)
    return {
      id: parsed.id,
      list: {
        id: parsed.id,
        leader: parsed.leader,
        cards: parsed.cards,
        ...(parsed.format ? { format: parsed.format } : {}),
      },
    };
  return { id: parsed.id };
}

export function verifyMatch(match: ReportedMatch): Verdict {
  const rules = match.rules
    ? (JSON.parse(match.rules) as Parameters<typeof describeStampMismatch>[0])
    : undefined;
  const mismatch = describeStampMismatch(rules);
  // A game from a build whose rules have since changed may no longer replay,
  // through no fault of its player. It keeps its rating and is not published.
  if (mismatch) return { ok: false, unverifiable: true, reason: mismatch };

  const human = humanDeck(match.humanDeck);
  if (human.list) {
    const { errors } = validateDeck(human.list);
    if (errors.length > 0)
      return { ok: false, reason: `illegal deck: ${errors[0]!}` };
  } else {
    try {
      requireSupportedDeck(human.id);
    } catch {
      return { ok: false, reason: `unknown deck ${human.id}` };
    }
  }

  const chooser = turnOrderChooser(match.seed);
  if (chooser === "p2") {
    const botLeader = requireSupportedDeck(match.botDeck).leader;
    const expected = startingPlayerFor("p2", turnOrderChoice(botLeader));
    if (match.startingPlayer !== expected)
      return { ok: false, reason: "turn order the bot did not choose" };
  }

  const config = ladderMatchConfig({
    seed: match.seed,
    humanDeck: human.id,
    ...(human.list ? { humanList: human.list } : {}),
    botDeck: match.botDeck,
    startingPlayer: match.startingPlayer,
  });
  let final;
  try {
    final = BrowserGameController.load({
      version: 1,
      config,
      actions: [...match.actions],
    }).activeObservation;
  } catch (error) {
    return {
      ok: false,
      reason: `replay failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (match.ending === "engine") {
    if (final.phase !== "finished")
      return {
        ok: false,
        reason: "reported finished, but the game was not over",
      };
    if ((final.winner ?? null) !== match.winner)
      return {
        ok: false,
        reason: "reported a different winner than the game had",
      };
    return { ok: true };
  }
  if (final.phase === "finished")
    return {
      ok: false,
      reason: `reported ${match.ending}, but the game had ended`,
    };
  if (
    match.ending === "timeout" &&
    match.finishedAt - match.startedAt < match.clockMs
  )
    return { ok: false, reason: "timed out faster than the clock allows" };
  return { ok: true };
}
