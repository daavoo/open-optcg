import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  isOpponentTurn,
  notLeader,
  whenVal,
} from "./static-shared.js";

export const st19StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST19-004",
    scope: "self",
    cost: whenVal(and(notLeader, isOpponentTurn, attachedDonAtLeast(1)), 4),
  },
];
