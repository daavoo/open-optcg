import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 4;

export function createOp16BuggyMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "op16-buggy-mulligan",
    keep: (observation) =>
      observation.self.hand.some(
        (card) =>
          observation.cardFacts[card.cardNumber]?.category === "character" &&
          card.cost <= EARLY_COST,
      ),
    keepBecause:
      "Keep a Character at cost 4 or less: Impel Down bodies enable early pressure and fuel Buggy's Leader trigger when removed.",
    mulliganBecause:
      "Mulligan a hand with no Character at cost 4 or less: hands stuffed with high-cost cards alone stall out on early turns.",
  });
}
