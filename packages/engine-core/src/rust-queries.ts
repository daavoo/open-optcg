import { cards, type CardDatabase } from "@one-piece-sim/cards";
import type { PlayerId } from "@one-piece-sim/protocol";
import { getEngineBackend } from "#backend";
import type { Keyword } from "./static-abilities.js";
import type { CardInstance, GameState } from "./model.js";

function stateJson(state: GameState): string {
  return JSON.stringify(
    state.events.length === 0 ? state : { ...state, events: [] },
  );
}

export function currentPower(
  state: GameState,
  playerId: PlayerId,
  instanceId: string,
  includeAttachedDon = true,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): number {
  return getEngineBackend().currentPower(
    stateJson(state),
    playerId,
    instanceId,
    includeAttachedDon,
  );
}

export function effectiveCost(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): number {
  return getEngineBackend().effectiveCost(
    stateJson(state),
    playerId,
    card.instanceId,
  );
}

export function hasKeyword(
  state: GameState,
  playerId: PlayerId,
  instanceId: string,
  keyword: Keyword,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): boolean {
  return getEngineBackend().hasKeyword(
    stateJson(state),
    playerId,
    instanceId,
    keyword,
  );
}

export function canAttack(
  state: GameState,
  playerId: PlayerId,
  instanceId: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): boolean {
  return getEngineBackend().canAttack(stateJson(state), playerId, instanceId);
}

export function couldAttackThisTurn(
  state: GameState,
  playerId: PlayerId,
  instanceId: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): boolean {
  return getEngineBackend().couldAttackThisTurn(
    stateJson(state),
    playerId,
    instanceId,
  );
}

export function playCostFromHand(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  printedCost: number,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _options?: { spend: boolean },
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): number {
  return getEngineBackend().playCostFromHand(
    stateJson(state),
    playerId,
    cardNumber,
    printedCost,
  );
}

export function battleAttackPower(
  state: GameState,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): number {
  return getEngineBackend().battleAttackPower(stateJson(state));
}

export function donPowerApplies(state: GameState, playerId: PlayerId): boolean {
  return getEngineBackend().donPowerApplies(stateJson(state), playerId);
}

export function fieldDonCount(state: GameState, playerId: PlayerId): number {
  return getEngineBackend().fieldDonCount(stateJson(state), playerId);
}

export function counterEventPower(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db?: CardDatabase,
): number | undefined {
  const result = getEngineBackend().counterEventPower(
    stateJson(state),
    playerId,
    cardNumber,
  );
  return result === null ? undefined : result;
}

export function leaderEffectsNegated(
  state: GameState,
  playerId: PlayerId,
): boolean {
  return getEngineBackend().leaderEffectsNegated(stateJson(state), playerId);
}

export function recordDeckTopKnowledge(
  state: GameState,
  knower: PlayerId,
  deckOwner: PlayerId,
): void {
  const card = state.players[deckOwner].deck[0];
  if (!card) return;
  const seen: CardInstance = {
    instanceId: card.instanceId,
    cardNumber: card.cardNumber,
  };
  if (knower === deckOwner) state.players[knower].knownOwnDeckTop = seen;
  else state.players[knower].knownOpponentDeckTop = seen;
}

export function searchRevealIsPublic(
  sourceCardNumber: string,
  db: CardDatabase = cards,
): boolean {
  return db.require(sourceCardNumber).rules.searchRevealPublic;
}
