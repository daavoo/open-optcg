/**
 * Which seat an agent takes when it wins the roll, by Leader.
 *
 * The roll is settled before the game exists (`turnOrderChooser` in the web app
 * draws the chooser from the match seed), so this is not a decision the engine
 * offers -- it is the answer the chooser gives. First is the default: the first
 * player's turn 1 is a full turn of development the second player has to answer.
 * A Leader answers second only where our own deck benchmark has measured the
 * second seat ahead for that Leader.
 *
 * The record is `turn-order-table.ts`, written by `pnpm turn-order:table` from a
 * benchmark report of the selectable decks with the rules agents on both seats.
 * The starting seat there is drawn from the seed, so a Leader's first and second
 * games are the same field and the same pilots and the difference is the seat
 * alone -- which the OPlayTCG meta stats cannot say, because who goes first
 * there is the roll winner's choice and so a selection, not an experiment.
 *
 * Every agent seat answers from it, the learned model included: the seat a
 * Leader wants is a property of the Leader's plan, and taking it is how the
 * seat is made hardest for the player across the table. The rules agents are
 * who the record was measured with, so measuring the model per Leader is the
 * open item, not a precondition.
 *
 * Revisit when the pool moves: a new set, a Leader that gains or loses a deck, a
 * policy that changes how a deck plays. `TURN_ORDER_MEASURED` is the date the
 * numbers were taken, and `pnpm turn-order:table <report>` rewrites them.
 */
import {
  LEADER_TURN_ORDER,
  TURN_ORDER_GAMES,
  TURN_ORDER_MEASURED,
  type LeaderTurnOrderRecord,
} from "./turn-order-table.js";

export { LEADER_TURN_ORDER, TURN_ORDER_GAMES, TURN_ORDER_MEASURED };
export type { LeaderTurnOrderRecord };
export type TurnOrderChoice = "first" | "second";

/** Games a Leader needs on each seat before its record is read at all. */
export const TURN_ORDER_MIN_GAMES = 100;

/** Points of win rate the second seat must be ahead by to take it. */
export const TURN_ORDER_MIN_GAP = 0.05;

/** Standard errors the gap must clear, so a thin sample cannot flip a Leader. */
export const TURN_ORDER_MIN_Z = 2;

/**
 * How far the second seat is ahead for a Leader, as a win-rate difference:
 * positive means second is the better seat. `undefined` when the record has no
 * games on either seat.
 */
export function secondSeatEdge(
  record: LeaderTurnOrderRecord,
): number | undefined {
  if (record.firstGames === 0 || record.secondGames === 0) return undefined;
  return (
    record.secondWins / record.secondGames -
    record.firstWins / record.firstGames
  );
}

/** Standard error of that difference, from the two binomial rates. */
export function secondSeatEdgeError(
  record: LeaderTurnOrderRecord,
): number | undefined {
  if (record.firstGames === 0 || record.secondGames === 0) return undefined;
  const first = record.firstWins / record.firstGames;
  const second = record.secondWins / record.secondGames;
  return Math.sqrt(
    (first * (1 - first)) / record.firstGames +
      (second * (1 - second)) / record.secondGames,
  );
}

/**
 * Whether the record says this Leader should take the second seat. A Leader the
 * table does not know, or one whose record is too thin to read, goes first.
 */
export function leaderWantsSecond(leader: string): boolean {
  const record = LEADER_TURN_ORDER[leader];
  if (!record) return false;
  if (
    record.firstGames < TURN_ORDER_MIN_GAMES ||
    record.secondGames < TURN_ORDER_MIN_GAMES
  )
    return false;
  const edge = secondSeatEdge(record);
  const error = secondSeatEdgeError(record);
  if (edge === undefined || error === undefined) return false;
  return edge >= TURN_ORDER_MIN_GAP && edge >= TURN_ORDER_MIN_Z * error;
}

/** The seat a Leader's agent takes when it wins the roll. */
export function turnOrderChoice(leader: string): TurnOrderChoice {
  return leaderWantsSecond(leader) ? "second" : "first";
}
