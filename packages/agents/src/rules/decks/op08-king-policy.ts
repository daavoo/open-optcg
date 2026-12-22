import { createMulliganModule } from "../mulligan.js";
import type { PolicyModule } from "../policy-module.js";

const EARLY_COST = 4;

export function createOp08KingMulliganModule(): PolicyModule {
  return createMulliganModule({
    id: "op08-king-mulligan",
    keep: (observation) =>
      observation.self.hand.some((card) => card.cost <= EARLY_COST),
    keepBecause:
      "Keep a card at 4 or less: early search and ramp setup bridges cleanly into the 9- and 10-cost top end.",
    mulliganBecause:
      "Mulligan a hand with only high-cost threats: the deck needs early setup before its boss curve comes online.",
  });
}
