/**
 * Continuous text printed on ST-37: the rows `static-abilities.ts` folds
 * into power, cost and keyword queries.
 */
import { hasCardType } from "@one-piece-sim/cards";
import { attachedDon } from "./static-shared.js";
import type { StaticAbility } from "../static-abilities.js";

export const st37StaticAbilities: readonly StaticAbility[] = [
  // ST37-008 Roronoa Zoro: [DON!! x1] +1000 power.
  {
    cardNumber: "ST37-008",
    scope: "self",
    power: {
      kind: "add",
      value: (context) => (attachedDon(context) >= 1 ? 1_000 : 0),
    },
  },
  // ST37-014 Eyelashes: gains [Blocker] while all own Characters are Alabasta.
  {
    cardNumber: "ST37-014",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: (context) =>
        context.state.players[context.playerId].board.every((card) =>
          hasCardType(card.cardNumber, "Alabasta"),
        ),
    },
  },
];
