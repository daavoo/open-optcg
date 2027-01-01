import type { GameObservation } from "@one-piece-sim/protocol";
import { decision, type PolicyDecision } from "./generic-policy.js";
import type { PolicyContext, PolicyModule } from "./policy-module.js";

export interface MulliganRule {
  id: string;
  keep: (observation: GameObservation) => boolean;
  keepBecause: string;
  mulliganBecause: string;
  applies?: (context: PolicyContext) => boolean;
}

export function createMulliganModule(rule: MulliganRule): PolicyModule {
  return {
    id: rule.id,
    ...(rule.applies ? { applies: rule.applies } : {}),
    decide: ({ observation }): PolicyDecision | undefined => {
      const offers = observation.legalActions.filter(
        (action) => action.type === "mulligan-decision",
      );
      if (offers.length === 0) return undefined;
      const keep = rule.keep(observation);
      const chosen = offers.find(
        (action) => action.decision === (keep ? "keep" : "mulligan"),
      );
      if (!chosen) return undefined;
      return decision(chosen, keep ? rule.keepBecause : rule.mulliganBecause);
    },
  };
}
