import { cards, hasCardName, type CardDatabase } from "@one-piece-sim/cards";
import type { PlayerId } from "@one-piece-sim/protocol";
import type { GameState } from "./model.js";
import {
  staticHandCostDelta,
  staticHandPlayDiscount,
} from "./static-abilities.js";

function staticHandDiscount(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  db: CardDatabase,
): number {
  return (
    -staticHandCostDelta(state, playerId, cardNumber, db) +
    staticHandPlayDiscount(state, playerId, cardNumber, db)
  );
}

export function playCostFromHand(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  printedCost: number,
  options: { spend: boolean } = { spend: false },
  db: CardDatabase = cards,
): number {
  const player = state.players[playerId];
  const staticDiscount = staticHandDiscount(state, playerId, cardNumber, db);
  const discount = player.playDiscount;
  if (
    !discount ||
    discount.turn !== state.turn ||
    printedCost < discount.minCost ||
    !hasCardName(cardNumber, discount.name)
  ) {
    return Math.max(0, printedCost - staticDiscount);
  }
  if (options.spend) delete player.playDiscount;
  return Math.max(0, printedCost - staticDiscount - discount.amount);
}

// Events are activated, never played, so player.playDiscount (which reduces cost to play a card) deliberately does not apply here.
export function eventActivationCost(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  programCost: number,
  db: CardDatabase = cards,
): number {
  return Math.max(
    0,
    programCost - staticHandDiscount(state, playerId, cardNumber, db),
  );
}
