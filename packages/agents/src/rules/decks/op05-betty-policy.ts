import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 3;

export function createOp05BettyMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "op05-betty-mulligan",
    keep: (observation) =>
      observation.self.hand.some(
        (card) =>
          observation.cardFacts[card.cardNumber]?.category === "character" &&
          card.cost <= EARLY_COST,
      ),
    keepBecause:
      "Keep an early Character at cost 3 or less: Belo Betty wants bodies on board immediately to cash in the +3000 team pump.",
    mulliganBecause:
      "Mulligan a hand with no Character at cost 3 or less: top-end cards alone miss the deck's early aggro turns.",
  });
}
