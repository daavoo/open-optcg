import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  fieldDonNum,
  fieldHasName,
  isOpponentTurn,
  isOwnTurn,
  leaderHasType,
  leaderMulticolored,
  opponentCharactersNum,
  whenVal,
} from "./static-shared.js";

export const eb02StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "EB02-003",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(attachedDonAtLeast(2), isOpponentTurn), 2000),
    },
  },
  {
    cardNumber: "EB02-005",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(isOwnTurn, 2000, -2000),
    },
  },
  {
    cardNumber: "EB02-012",
    scope: "self",
    keyword: { keyword: "Blocker", when: fieldHasName("Sarfunkel") },
  },
  {
    cardNumber: "EB02-019",
    scope: "self",
    keyword: {
      keyword: "Rush: Character",
      when: cmp(opponentCharactersNum, "gte", 2),
    },
  },
  {
    cardNumber: "EB02-033",
    scope: "self",
    keyword: { keyword: "Blocker", when: fieldHasName("Merry Go") },
  },
  {
    cardNumber: "EB02-052",
    scope: "self",
    keyword: { keyword: "Rush", when: leaderHasType("Sky Island") },
  },
  {
    cardNumber: "EB02-061",
    scope: "self",
    readsDon: ["opponent"],
    keyword: {
      keyword: "Rush",
      when: and(leaderMulticolored(), cmp(fieldDonNum("opponent"), "gte", 5)),
    },
  },
];
