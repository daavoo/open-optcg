import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 5;

export function createOp10SugarMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "op10-sugar-mulligan",
    keep: (observation) =>
      observation.self.hand.some(
        (card) =>
          observation.cardFacts[card.cardNumber]?.category === "character" &&
          card.cost <= EARLY_COST,
      ),
    keepBecause:
      "Keep a Character at 5 or less: early Donquixote bodies turn on Sugar's End of Turn active DON!! before the high-end finishers.",
    mulliganBecause:
      "Mulligan a hand with no Character at 5 or less: high-cost threats and Events alone stall early board development.",
  });
}
