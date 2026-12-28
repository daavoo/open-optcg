import { getActivateMainProgram } from "../../card-mechanics.js";
import { activateMainAvailable } from "../../ability-availability.js";
import { costOfProgram, donAddedByProgram } from "../action-costs.js";
import { activationSemantics } from "../effect-semantics.js";
import {
  actionCardLabel,
  activationSummary,
  canAttack,
  leaderInstanceId,
} from "../../board.js";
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
  const enelBoardless = player.board.length === 0;
  if (
    player.leaderCardNumber === "OP15-058" &&
    state.turn >= 3 &&
    (enelBoardless
      ? player.donDeck.length > 0
      : player.donDeck.length > 0 || player.restedDon.length > 0) &&
    !state.oncePerTurn.includes(`${state.turn}:${playerId}:enel-leader`)
  ) {
    if (enelBoardless) {
      const semantics = activationSemantics(
        state,
        playerId,
        {
          instanceId: leaderInstanceId(playerId),
          cardNumber: player.leaderCardNumber,
        },
        undefined,
        { ramps: { active: 1, rested: 4 } },
        db,
      );
      actions.push({
        actionId: `r${state.revision}:activate:enel-leader`,
        type: "activate-main",
        optionId: "enel-leader",
        sourceCardNumber: player.leaderCardNumber,
        sourceInstanceId: leaderInstanceId(playerId),
        ramps: { active: 1, rested: 4 },
        ...(semantics ? { semantics } : {}),
        summary:
          "Add DON!! from the DON!! deck (no Characters to give the rested DON!! to, so they stay in the cost area and become active at your next Refresh)",
      });
    }
    for (const target of player.board) {
      const optionId = `enel-leader:${target.instanceId}`;
      const attackTiming = canAttack(state, playerId, target.instanceId, db)
        ? "can still attack this turn"
        : "cannot attack this turn";
      const semantics = activationSemantics(
        state,
        playerId,
        {
          instanceId: leaderInstanceId(playerId),
          cardNumber: player.leaderCardNumber,
        },
        undefined,
        {
          targetInstanceId: target.instanceId,
          ramps: { active: 1, rested: 4 },
          donGift: { count: 4 },
        },
        db,
      );
      actions.push({
        actionId: `r${state.revision}:activate:${optionId}`,
        type: "activate-main",
        optionId,
        sourceCardNumber: player.leaderCardNumber,
        sourceInstanceId: leaderInstanceId(playerId),
        targetInstanceId: target.instanceId,
        ramps: { active: 1, rested: 4 },
        donGift: { count: 4, from: "rested" },
        ...(semantics ? { semantics } : {}),
        summary: `Add DON!! from the DON!! deck and give up to 4 rested DON!! to ${actionCardLabel(state, playerId, target.instanceId, true, db)} (${attackTiming}; given DON!! returns at your next Refresh)`,
      });
    }
  }
  return actions;
}
