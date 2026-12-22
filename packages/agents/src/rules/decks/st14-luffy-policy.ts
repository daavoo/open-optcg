import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 4;

export function createSt14LuffyMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "st14-luffy-mulligan",
    keep: (observation) =>
      observation.self.hand.some(
        (card) =>
          observation.cardFacts[card.cardNumber]?.category === "character" &&
          card.cost <= EARLY_COST,
      ),
    keepBecause:
      "Keep a Character at 4 or less: early Straw Hat and Elbaph bodies build the board into the 8-cost power buff.",
    mulliganBecause:
      "Mulligan a hand with no Character at 4 or less: opening on top-end threats alone gives up early tempo.",
  });
}
