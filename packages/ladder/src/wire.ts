/**
 * What the page and the Worker say to each other, and what a build tells both.
 *
 * Shared by `packages/web` (the ranked screen) and the Worker, so the two
 * cannot disagree on a field name. Only types and the shape checks the Worker
 * runs on what it is sent: whether a game was legal is the nightly job's
 * question (tools/ladder-nightly.ts), because answering it needs the engine
 * and the card pool, which do not fit a free Worker's CPU budget.
 */

/**
 * Written by the web build beside the page (`ladder-config.json`) and baked
 * into it, so the page and the Worker serving it read the same one.
 */
export interface LadderConfig {
  /**
   * Which build this is: a hash over the model version and the rules stamp.
   * A page that sends a different one is a cached copy from before a deploy,
   * and is asked to reload rather than rated against a model it is not running.
   */
  build: string;
  /** The learned model's release tag, e.g. `model-2027-01-01-2`. */
  model: string;
  /** Each seat's thinking time for the whole game. */
  clockMs: number;
  /** The decks the bot may be dealt, each a Leader's best build. */
  opponents: readonly { deck: string; leader: string }[];
}

/** Each seat's thinking time for a whole ranked game. */
export const LADDER_CLOCK_MS = 15 * 60 * 1000;

/** A deck the player built, as the deck editor saves it. */
export interface DeckList {
  leader: string;
  cards: Record<string, number>;
  /** Which card pool it was built for; Standard when absent. */
  format?: "standard" | "extra";
}

export interface StartRequest {
  build: string;
  /** A shipped deck id, or the id the player's own deck has in their browser. */
  deck: string;
  /** Present for a deck the player built; the whole list, published with the game. */
  list?: DeckList;
}

export interface StartResponse {
  matchId: string;
  seed: string;
  /** The bot's deck id; the human is always `p1` and the bot `p2`. */
  botDeck: string;
  clockMs: number;
}

/**
 * How a game ended. `engine` is a result the rules produced (Life, deck-out,
 * the turn limit); the other two end a game the engine would have played on,
 * and both lose it for the human.
 */
export type Ending = "engine" | "timeout" | "concede";

export interface FinishRequest {
  ending: Ending;
  /** The engine's winner, for `engine` endings; null when the turn limit drew. */
  winner?: "p1" | "p2" | null;
  /** Who went first, after the roll and its chooser's pick. */
  startingPlayer: "p1" | "p2";
  actions: string[];
  /** The engine's rules stamp the game was played under. */
  rules?: { rulesVersion: string; cardDataHash: string; programHash: string };
}

export interface FinishResponse {
  /** The human's score: 1 a win, 0.5 a draw at the turn limit, 0 a loss. */
  score: 1 | 0.5 | 0;
  rating: number;
  delta: number;
  games: number;
}

export interface LadderRow {
  name: string;
  tag: number;
  rating: number;
  games: number;
  wins: number;
}

export interface BotRow {
  deck: string;
  model: string;
  rating: number;
  games: number;
  wins: number;
}

export interface LadderView {
  players: LadderRow[];
  bots: BotRow[];
  /** The caller's own row, when the request carried their key. */
  you: LadderRow | null;
}

/** Fewer games than this and a player is not listed yet. */
export const LISTED_AFTER_GAMES = 3;

export const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,18}[\p{L}\p{N}]$/u;

/** A name as it will be stored, or null when it cannot be one. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  return NAME_PATTERN.test(name) ? name : null;
}

const CARD_NUMBER = /^[A-Z0-9]{2,6}-\d{3}[A-Za-z0-9_]*$/;
const DECK_ID = /^[A-Za-z0-9#:_.-]{1,80}$/;
const ACTION_ID = /^[\x21-\x7e]{1,160}$/;
/** A game longer than this is a loop or a forgery; real games run 100-250. */
export const MAX_ACTIONS = 3000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A 50-card list under one Leader, by shape only; legality is checked nightly. */
export function parseDeckList(raw: unknown): DeckList | null {
  if (!isRecord(raw) || typeof raw.leader !== "string") return null;
  if (!CARD_NUMBER.test(raw.leader) || !isRecord(raw.cards)) return null;
  const cards: Record<string, number> = {};
  let total = 0;
  for (const [card, count] of Object.entries(raw.cards)) {
    if (!CARD_NUMBER.test(card)) return null;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1)
      return null;
    cards[card] = count;
    total += count;
  }
  if (total !== 50) return null;
  if (raw.format === "standard" || raw.format === "extra")
    return { leader: raw.leader, cards, format: raw.format };
  return raw.format === undefined ? { leader: raw.leader, cards } : null;
}

export function parseStartRequest(raw: unknown): StartRequest | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.build !== "string" || typeof raw.deck !== "string")
    return null;
  if (!DECK_ID.test(raw.deck)) return null;
  if (raw.list === undefined) return { build: raw.build, deck: raw.deck };
  const list = parseDeckList(raw.list);
  return list ? { build: raw.build, deck: raw.deck, list } : null;
}

export function parseFinishRequest(raw: unknown): FinishRequest | null {
  if (!isRecord(raw)) return null;
  const { ending, winner, startingPlayer, actions, rules } = raw;
  if (ending !== "engine" && ending !== "timeout" && ending !== "concede")
    return null;
  if (startingPlayer !== "p1" && startingPlayer !== "p2") return null;
  if (
    !Array.isArray(actions) ||
    actions.length > MAX_ACTIONS ||
    !actions.every((id) => typeof id === "string" && ACTION_ID.test(id))
  )
    return null;
  if (
    winner !== undefined &&
    winner !== null &&
    winner !== "p1" &&
    winner !== "p2"
  )
    return null;
  const request: FinishRequest = {
    ending,
    startingPlayer,
    actions: actions as string[],
  };
  if (winner !== undefined) request.winner = winner;
  if (isRecord(rules)) {
    const { rulesVersion, cardDataHash, programHash } = rules;
    if (
      typeof rulesVersion === "string" &&
      typeof cardDataHash === "string" &&
      typeof programHash === "string"
    )
      request.rules = { rulesVersion, cardDataHash, programHash };
  }
  return request;
}
