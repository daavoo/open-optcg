import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 4;

export function createOp11LuffyMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "op11-luffy-mulligan",
    keep: (observation) =>
      observation.self.hand.some((card) => card.cost <= EARLY_COST),
    keepBecause:
      "Keep a card at 4 or less: ramp Events, ramp bodies, and cheap defense carry the deck to 8+ DON!!.",
    mulliganBecause:
      "Mulligan a hand with only high-cost threats: OP11-040 needs early ramp or defense before chaining 9-cost bosses.",
  });
}
