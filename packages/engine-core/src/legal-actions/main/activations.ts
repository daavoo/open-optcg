import { getActivateMainProgram } from "../../card-mechanics.js";
import { activateMainAvailable } from "../../ability-availability.js";
import { costOfProgram, donAddedByProgram } from "../action-costs.js";
import { activationSemantics } from "../effect-semantics.js";
import { activationSummary, leaderInstanceId } from "../../board.js";
import {
  programChangesNothing,
  programKeywordGrant,
  programRestedDonGift,
  programSelectsNothing,
} from "../../mechanics.js";
import type { CardInstance, GameState } from "../../model.js";
import { type CardDatabase } from "@one-piece-sim/cards";
import type { LegalAction, PlayerId } from "@one-piece-sim/protocol";

export function mechanicActivationOffers(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase,
): LegalAction[] {
  const player = state.players[playerId];
  const actions: LegalAction[] = [];
  for (const source of [
    ...player.board,
    ...(player.stage ? [player.stage] : []),
  ]) {
    const activation = getActivateMainProgram(source.cardNumber);
    if (!activation) continue;
    if (!activateMainAvailable(state, playerId, source, activation, db)) {
      continue;
    }
    const grant = programKeywordGrant(activation.program);
    const activationGift = programRestedDonGift(
      { sourcePlayerId: playerId, source },
      activation.program,
    );
    const activationCost = costOfProgram(activation.program);
    const activationRamps = donAddedByProgram(activation.program);
    const selectsNothing = programSelectsNothing(
      state,
      { sourcePlayerId: playerId, source },
      activation.program,
      db,
    );
    const changesNothing = programChangesNothing(
      state,
      { sourcePlayerId: playerId, source },
      activation.program,
      db,
    );
    const semantics = activationSemantics(
      state,
      playerId,
      source,
      activation.program,
      { inert: selectsNothing || changesNothing },
      db,
    );
    const optionId = `mechanic-main:${source.instanceId}`;
    actions.push({
      actionId: `r${state.revision}:activate:${optionId}`,
      type: "activate-main",
      optionId,
      sourceCardNumber: source.cardNumber,
      sourceInstanceId: source.instanceId,
      ...(selectsNothing ? { selectsNothing: true as const } : {}),
      ...(changesNothing ? { changesNothing: true as const } : {}),
      ...(grant ? { grants: grant } : {}),
      ...(activationGift ? { donGift: activationGift } : {}),
      ...(activationCost ? { cost: activationCost } : {}),
      ...(activationRamps ? { ramps: activationRamps } : {}),
      ...(semantics ? { semantics } : {}),
      summary: activationSummary(
        source.cardNumber,
        "[Activate: Main]",
        "[Main]",
      ),
    });
  }
  {
    const leaderActivation = getActivateMainProgram(player.leaderCardNumber);
    if (leaderActivation) {
      const leaderSourceInstanceId = leaderInstanceId(playerId);
      const leaderSource: CardInstance = {
        instanceId: leaderSourceInstanceId,
        cardNumber: player.leaderCardNumber,
      };
      if (
        activateMainAvailable(
          state,
          playerId,
          leaderSource,
          leaderActivation,
          db,
        )
      ) {
        const leaderGrant = programKeywordGrant(leaderActivation.program);
        const leaderGift = programRestedDonGift(
          { sourcePlayerId: playerId, source: leaderSource },
          leaderActivation.program,
        );
        const leaderCost = costOfProgram(leaderActivation.program);
        const leaderRamps = donAddedByProgram(leaderActivation.program);
        const leaderSelectsNothing = programSelectsNothing(
          state,
          { sourcePlayerId: playerId, source: leaderSource },
          leaderActivation.program,
          db,
        );
        const leaderChangesNothing = programChangesNothing(
          state,
          { sourcePlayerId: playerId, source: leaderSource },
          leaderActivation.program,
          db,
        );
        const leaderSemantics = activationSemantics(
          state,
          playerId,
          leaderSource,
          leaderActivation.program,
          { inert: leaderSelectsNothing || leaderChangesNothing },
          db,
        );
        const optionId = `mechanic-main:${leaderSourceInstanceId}`;
        actions.push({
          actionId: `r${state.revision}:activate:${optionId}`,
          type: "activate-main",
          optionId,
          sourceCardNumber: player.leaderCardNumber,
          sourceInstanceId: leaderSourceInstanceId,
          ...(leaderSelectsNothing ? { selectsNothing: true as const } : {}),
          ...(leaderChangesNothing ? { changesNothing: true as const } : {}),
          ...(leaderGrant ? { grants: leaderGrant } : {}),
          ...(leaderGift ? { donGift: leaderGift } : {}),
          ...(leaderCost ? { cost: leaderCost } : {}),
          ...(leaderRamps ? { ramps: leaderRamps } : {}),
          ...(leaderSemantics ? { semantics: leaderSemantics } : {}),
          summary: activationSummary(
            player.leaderCardNumber,
            "[Activate: Main]",
            "[Main]",
          ),
        });
      }
    }
  }
  return actions;
}
