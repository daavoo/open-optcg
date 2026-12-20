import type { GameObservation } from "@one-piece-sim/protocol";
import { decision, type PolicyDecision } from "./generic-policy.js";
import type { PolicyContext, PolicyModule } from "./policy-module.js";

/**
 * Opening-hand mulligan helper: every deck supplies a keep predicate and trace
 * reasons, registered per deck so `pnpm deck:ab --disable <deck>-mulligan` and
 * `pnpm census` attribute the decision to that deck.
 */
export interface MulliganRule {
  /**
   * Module id. By convention `<deck>-mulligan`, so `--disable` reads as the
   * decision it turns off.
   */
  id: string;
  /** Whether this opening hand is worth keeping. */
  keep: (observation: GameObservation) => boolean;
  /** Trace reason when {@link keep} holds. */
  keepBecause: string;
  /** Trace reason when it does not. */
  mulliganBecause: string;
  /**
   * Narrows the rule below its registration, for the case one Leader fronts two
   * decks: OP13-004 is both Sabo lists, and a keep predicate naming one list's
   * cards is actively wrong for the other. Card identity is the only
   * discriminator available -- nothing in the observation names a deck, and
   * correctly so, since that is not public information.
   */
  applies?: (context: PolicyContext) => boolean;
}

/**
 * Turns one keep predicate into a module that answers only the mulligan.
 *
 * A `decide`, because the decision is a single bit: there is nothing for `rank`
 * to narrow between "keep" and "mulligan", and a `veto` on one of them is the
 * same thing as deciding the other. It answers `undefined` for every other
 * decision, so it composes with whatever else pilots the deck rather than
 * standing in front of it.
 */
export function createMulliganModule(rule: MulliganRule): PolicyModule {
  return {
    id: rule.id,
    // Spread rather than assigned: `exactOptionalPropertyTypes` distinguishes
    // an absent `applies` from one set to `undefined`, and the resolver reads
    // the property's presence.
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
      // The engine offers both decisions or neither, so this is unreachable;
      // answering `undefined` rather than asserting leaves the fallthrough to
      // decide instead of failing a game on a mulligan.
      if (!chosen) return undefined;
      return decision(chosen, keep ? rule.keepBecause : rule.mulliganBecause);
    },
  };
}

/**
 * Leaders without a dedicated mulligan predicate, held to a ratchet in
 * `test/mulligan.test.ts` (fails if a Leader outside this list has no rule, or
 * if this list grows).
 */
export const DECKS_ON_THE_GENERIC_MULLIGAN: readonly string[] = [
  "OP17-079", // (Black) Monkey.D.Luffy - see above
  "OP16-080", // (Black/Yellow) Marshall.D.Teach - see above
  "OP11-041", // (Blue/Yellow) Nami - see above
  "OP16-060", // (Purple) Sengoku - bracketed, see above
  "ST29-001", // ST-29 (Yellow) Monkey.D.Luffy - bracketed, see above
  "OP17-099", // (Yellow) Charlotte Linlin - bracketed, see above
  "OP15-022", // (Green/Black) Brook - bracketed, see above
  "OP11-021", // (Green) Jinbe - bracketed, see above
  "ST37-001", // ST-37 (Red/Blue) Monkey.D.Luffy - no deck policy yet, see above
  "ST38-001", // ST-38 (Blue/Black) Mr.0(Crocodile) - no deck policy yet, see above
];
