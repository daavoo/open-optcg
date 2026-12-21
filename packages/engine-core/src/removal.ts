import type { PlayerId, PublicEvent } from "@one-piece-sim/protocol";
import type { BoardCard, GameState } from "./model.js";

export function knockOut(
  state: GameState,
  ownerId: PlayerId,
  instanceId: string,
  sourceCardNumber: string,
): { card: BoardCard; events: PublicEvent[] } | undefined {
  const player = state.players[ownerId];
  const index = player.board.findIndex(
    (card) => card.instanceId === instanceId,
  );
  if (index < 0) return undefined;
  const [card] = player.board.splice(index, 1);
  if (!card) return undefined;
  player.restedDon.push(...(card.attachedDon ?? []));
  player.trash.push({
    instanceId: card.instanceId,
    cardNumber: card.cardNumber,
  });
  state.characterKoedOnTurn = {
    ...state.characterKoedOnTurn,
    [ownerId]: state.turn,
  };
  return {
    card,
    events: [
      {
        type: "character-ko",
        playerId: ownerId,
        cardInstanceId: card.instanceId,
        cardNumber: card.cardNumber,
        sourceCardNumber,
      },
    ],
  };
}

export interface ReplacementOption {
  optionId: string;
  summary: string;
  mandatory?: true;
}

export const replacementKey = (
  state: GameState,
  playerId: PlayerId,
  ownerId: string,
): string => `${state.turn}:${playerId}:${ownerId}:replacement`;
