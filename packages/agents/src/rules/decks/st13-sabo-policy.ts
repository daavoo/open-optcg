import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 4;

export function createSt13SaboMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "st13-sabo-mulligan",
    keep: (observation) =>
      observation.self.hand.some(
        (card) =>
          observation.cardFacts[card.cardNumber]?.category === "character" &&
          card.cost <= EARLY_COST,
      ),
    keepBecause:
      "Keep a Character at cost 4 or less: early curve plays defend life and bridge into the high-power Characters Sabo tucks back into Life.",
    mulliganBecause:
      "Mulligan a hand with no Character at cost 4 or less: Events and top-end finishers alone lose tempo before Sabo comes online.",
  });
}
