/**
 * Continuous text printed on ST-38: the rows `static-abilities.ts` folds
 * into power, cost and keyword queries.
 */
import type { StaticAbility } from "../static-abilities.js";

export const st38StaticAbilities: readonly StaticAbility[] = [
  // ST38-009 Mr.1(Daz.Bonez): gains [Rush] while its controller has 10 or more
  // cards in trash.
  {
    cardNumber: "ST38-009",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: (context) =>
        context.state.players[context.playerId].trash.length >= 10,
    },
  },
];
