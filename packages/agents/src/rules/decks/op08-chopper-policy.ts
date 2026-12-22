import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 3;

export function createOp08ChopperMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "op08-chopper-mulligan",
    keep: (observation) =>
      observation.self.hand.some(
        (card) =>
          observation.cardFacts[card.cardNumber]?.category === "character" &&
          card.cost <= EARLY_COST,
      ),
    keepBecause:
      "Keep a Character at 3 or less: early searchers and Animal bodies feed Chopper's rested-DON!! distribution.",
    mulliganBecause:
      "Mulligan a hand with no Character at 3 or less: the deck needs early bodies to pressure with Leader activations.",
  });
}
