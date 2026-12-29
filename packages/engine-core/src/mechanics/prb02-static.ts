import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  isOpponentTurn,
  leaderHasType,
  notLeader,
  trashAtLeast,
  whenVal,
} from "./static-shared.js";

export const prb02StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "PRB02-014",
    scope: "self",
    costZone: "hand",
    cost: whenVal(trashAtLeast(15), -3),
  },
  {
    cardNumber: "PRB02-001",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOpponentTurn, leaderHasType("Navy")),
        1000,
      ),
    },
  },
  {
    cardNumber: "PRB02-015",
    scope: "self",
    cost: whenVal(and(notLeader, leaderHasType("Blackbeard Pirates")), 4),
  },
  {
    cardNumber: "PRB02-015",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, leaderHasType("Blackbeard Pirates")),
    },
  },
];
