/**
 * The turn-order experiment pins `startingPlayer` and reads the difference in
 * the outcome as the first-turn effect. That holds only if the deal does not
 * move with the starting seat: `createGame` derives each player's hand and
 * deck from the seed and the deck's seed slot, and the starting-player roll
 * is read from its own RNG, so pinning it should change only who moves first.
 *
 * This checks that on the decks and seeds the run uses, by creating the same
 * game with `p1`, `p2` and the roll and comparing both hands and both deck
 * orders. Exits non-zero if any of them differ.
 *
 *   SYS1_EXTRA_DECKS=... SYS1_EXTRA_DECKS_ONLY=1 \
 *     pnpm exec tsx ml/bridge/turn-order-check.ts <seed> <deck id> <deck id>
 */
import { createGame } from "@one-piece-sim/engine-core";
import { resolveTrainingDeck } from "./decks.js";

const [seed = "turn-order-1", ...ids] = process.argv.slice(2);
if (ids.length < 2) throw new Error("need two deck ids");
const p1 = resolveTrainingDeck(ids[0]!);
const p2 = resolveTrainingDeck(ids[1]!);

/** Both hands and both deck orders, as one string to compare. */
function deal(startingPlayer: "p1" | "p2" | "random"): string {
  const state = createGame({ gameId: "check", p1, p2, seed, startingPlayer });
  return JSON.stringify({
    p1Hand: state.players.p1.hand,
    p2Hand: state.players.p2.hand,
    p1Deck: state.players.p1.deck,
    p2Deck: state.players.p2.deck,
  });
}

const pinned = deal("p1");
const other = deal("p2");
const rolled = deal("random");
const ok = pinned === other && pinned === rolled;
console.log(
  ok
    ? `deal is fixed across starting seats: ${ids[0]} vs ${ids[1]} @ ${seed}`
    : `DEAL MOVED WITH THE STARTING SEAT: ${ids[0]} vs ${ids[1]} @ ${seed}`,
);
if (!ok) {
  console.log(`  p1 pinned: ${pinned.slice(0, 160)}`);
  console.log(`  p2 pinned: ${other.slice(0, 160)}`);
  console.log(`  rolled:    ${rolled.slice(0, 160)}`);
}
process.exit(ok ? 0 : 1);
