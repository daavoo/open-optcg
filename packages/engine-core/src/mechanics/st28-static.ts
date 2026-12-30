import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  isLeader,
  isOwnTurn,
  lowLife,
  notLeader,
  whenVal,
} from "./static-shared.js";

export const st28StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST28-005",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(notLeader, isOwnTurn, attachedDonAtLeast(2)), 3000),
    },
  },
  {
    cardNumber: "ST28-002",
    scope: "self",
    keyword: { keyword: "Blocker", when: attachedDonAtLeast(2) },
  },
  {
    cardNumber: "ST28-004",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(and(isLeader, isOwnTurn, lowLife(2)), 1000),
    },
  },
];
