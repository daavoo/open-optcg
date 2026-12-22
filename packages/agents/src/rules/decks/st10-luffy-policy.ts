import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 4;

export function createSt10LuffyMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "st10-luffy-mulligan",
    keep: (observation) =>
      observation.self.hand.some((card) => {
        const category = observation.cardFacts[card.cardNumber]?.category;
        return (
          (category === "character" || category === "stage") &&
          card.cost <= EARLY_COST
        );
      }),
    keepBecause:
      "Keep a Character or Stage at 4 or less: searchers, ramp bodies, and Thousand Sunny set up the big Straw Hat threats.",
    mulliganBecause:
      "Mulligan a hand with no early Character or Stage: opening on finishers alone misses the ramp curve.",
  });
}
