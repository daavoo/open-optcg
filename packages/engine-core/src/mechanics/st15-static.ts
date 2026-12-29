import type { StaticAbility } from "../static-abilities.js";
import { leaderHasType } from "./static-shared.js";

export const st15StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST15-005",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: leaderHasType("Whitebeard Pirates"),
    },
  },
];
