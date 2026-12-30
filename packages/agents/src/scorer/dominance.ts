import { getEngineBackend } from "@one-piece-sim/engine-core";
import type { GameObservation, LegalAction } from "@one-piece-sim/protocol";

function check(
  predicate: string,
  action: LegalAction,
  observation: GameObservation,
): boolean {
  return getEngineBackend().dominancePredicate(
    predicate,
    JSON.stringify(action),
    JSON.stringify(observation),
  );
}

export function isDoomedAttack(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  return check("isDoomedAttack", action, observation);
}

export function isWastedCounter(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  return check("isWastedCounter", action, observation);
}

export function isLethalCounterPass(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  return check("isLethalCounterPass", action, observation);
}

export function isSpentLeaderOverride(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  return check("isSpentLeaderOverride", action, observation);
}

export function isDebuffForADecidedBattle(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  return check("isDebuffForADecidedBattle", action, observation);
}

export function isNoOpActivation(action: LegalAction): boolean {
  return (
    action.type === "activate-main" &&
    action.changesNothing === true &&
    action.cost === undefined
  );
}

export function isRedundantModalKeywordGrant(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  return check("isRedundantModalKeywordGrant", action, observation);
}

export function prunedActions(observation: GameObservation): Set<number> {
  return new Set(
    getEngineBackend().prunedActionsJson(JSON.stringify(observation)),
  );
}
