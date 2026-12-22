import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 4;

export function createP163MihawkMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "p163-mihawk-mulligan",
    keep: (observation) =>
      observation.self.hand.some(
        (card) =>
          observation.cardFacts[card.cardNumber]?.category === "character" &&
          card.cost <= EARLY_COST,
      ),
    keepBecause:
      "Keep a Character at 4 or less: early bodies build the curve into a cost-5-or-more Character for Mihawk's Leader ability.",
    mulliganBecause:
      "Mulligan a hand with no Character at 4 or less: Events and top-end threats alone cede early tempo.",
  });
}
