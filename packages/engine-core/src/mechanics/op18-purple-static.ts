import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  isOpponentTurn,
  leaderHasName,
  whenVal,
} from "./static-shared.js";

const sugarDefending = and(isOpponentTurn, leaderHasName("Sugar"));

export const op18PurpleStaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP18-071",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(sugarDefending, 2000),
    },
    keyword: { keyword: "Blocker", when: sugarDefending },
  },
];
