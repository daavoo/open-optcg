import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  cmp,
  isLeader,
  isOwnTurn,
  lifeCount,
  whenVal,
} from "./static-shared.js";

export const st10StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST10-003",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(isLeader, isOwnTurn, cmp(lifeCount(), "gte", 4)),
        -1000,
      ),
    },
  },
];
