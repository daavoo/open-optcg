import {
  getTriggerMechanicProgram,
  triggerProgramCanAct,
} from "../card-mechanics.js";
import {
  programBuffsOwnPowerForTheTurn,
  programSelectsNothing,
} from "../mechanics.js";
import { donAddedByOptionalPayoff } from "./action-costs.js";
import { triggerSemantics } from "./effect-semantics.js";
import { type CardInstance, type GameState } from "../model.js";
import { type LegalAction } from "@one-piece-sim/protocol";
import { type PlayerId } from "@one-piece-sim/protocol";

// Do not gate legality on selectsNothing: "up to" Triggers are legal with 0 targets and still count as Trigger activations
function triggerSelectsNothing(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
): boolean {
  const program = getTriggerMechanicProgram(card.cardNumber);
  if (!program) return false;
  return programSelectsNothing(
    state,
    { sourcePlayerId: playerId, source: card },
    program,
  );
}

function donAddedByTrigger(
  cardNumber: string,
): { active: number; rested: number } | undefined {
  const program = getTriggerMechanicProgram(cardNumber);
  if (!program) return undefined;
  const effect =
    program.effect.kind === "optional" ? program.effect.effect : program.effect;
  return donAddedByOptionalPayoff(effect);
}

export function triggerActions(state: GameState): LegalAction[] {
  const trigger = state.pendingTrigger;
  if (!trigger) return [];
  const canActivate = triggerProgramCanAct(
    state,
    trigger.playerId,
    trigger.card,
  );
  const sourceCardNumber = trigger.card.cardNumber;
  const selectsNothing =
    canActivate && triggerSelectsNothing(state, trigger.playerId, trigger.card);
  const triggerProgram = getTriggerMechanicProgram(sourceCardNumber);
  const selfPowerForTheTurn =
    triggerProgram !== undefined &&
    programBuffsOwnPowerForTheTurn(triggerProgram);
  const ramps = donAddedByTrigger(sourceCardNumber);
  const activateSemantics = canActivate
    ? triggerSemantics(
        state,
        trigger.playerId,
        trigger.card,
        "activate",
        undefined,
        selectsNothing,
      )
    : undefined;
  const skipSemantics = triggerSemantics(
    state,
    trigger.playerId,
    trigger.card,
    "skip",
    undefined,
    false,
  );
  return [
    ...(canActivate
      ? [
          {
            actionId: `r${state.revision}:trigger:activate`,
            type: "resolve-trigger" as const,
            optionId: "activate",
            sourceCardNumber,
            ...(selectsNothing ? { selectsNothing: true as const } : {}),
            ...(selfPowerForTheTurn
              ? { selfPowerForTheTurn: true as const }
              : {}),
            ...(ramps ? { ramps } : {}),
            ...(activateSemantics ? { semantics: activateSemantics } : {}),
            summary: "Activate Trigger",
          },
        ]
      : []),
    {
      actionId: `r${state.revision}:trigger:skip`,
      type: "resolve-trigger",
      optionId: "skip",
      sourceCardNumber,
      ...(skipSemantics ? { semantics: skipSemantics } : {}),
      summary: "Add Life card to hand",
    },
  ];
}
