import type { StaticAbility } from "../static-abilities.js";
import {
  always,
  and,
  attachedDonAtLeast,
  cmp,
  constVal,
  handTrashedThisTurn,
  isOpponentTurn,
  leaderAttribute,
  totalGivenDonNum,
  whenVal,
} from "./static-shared.js";

export const formatStaticAbilities: readonly StaticAbility[] = [
  // Keep Opponent's Turn gate on Blocker too so observe() does not report Blocker on controller's own turn.
  {
    cardNumber: "ST31-003",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(isOpponentTurn, cmp(totalGivenDonNum(), "gte", 3)),
    },
  },
  {
    cardNumber: "ST31-003",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(isOpponentTurn, cmp(totalGivenDonNum(), "gte", 3)),
        3000,
      ),
    },
  },
  {
    cardNumber: "ST31-001",
    scope: "self",
    keyword: { keyword: "Rush", when: attachedDonAtLeast(2) },
  },
  {
    cardNumber: "ST31-004",
    scope: "self",
    keyword: { keyword: "Rush", when: cmp(totalGivenDonNum(), "gte", 3) },
  },
  {
    cardNumber: "ST32-005",
    scope: "self",
    keyword: { keyword: "Rush: Character", when: always },
  },
  {
    cardNumber: "ST32-004",
    scope: "self",
    keyword: { keyword: "Rush: Character", when: leaderAttribute("Slash") },
  },
  {
    cardNumber: "ST35-004",
    scope: "self",
    cost: constVal(1),
    keyword: { keyword: "Blocker", when: always },
  },
  // Bandai ST33-004 Q&A 1: hand trash from either player's effect triggers this cost reduction.
  {
    cardNumber: "ST33-004",
    scope: "self",
    costZone: "hand",
    cost: whenVal(handTrashedThisTurn, -3),
  },
];
