import type { StaticAbility } from "../static-abilities.js";
import { and, cmp, lifeCount, notLeader, whenVal } from "./static-shared.js";

export const st29StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST29-003",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, cmp(lifeCount("self"), "lte", lifeCount("opponent"))),
        1000,
      ),
    },
  },
];
