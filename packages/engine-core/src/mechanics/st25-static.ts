import type { StaticAbility } from "../static-abilities.js";
import {
  isOpponentTurn,
  twoBaseCostFiveCharacters,
  whenVal,
} from "./static-shared.js";

export const st25StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST25-001",
    scope: "self",
    cost: whenVal(twoBaseCostFiveCharacters, 1),
  },
  {
    cardNumber: "ST25-002",
    scope: "self",
    cost: whenVal(twoBaseCostFiveCharacters, 1),
  },
  {
    cardNumber: "ST25-002",
    scope: "self",
    keyword: { keyword: "Blocker", when: twoBaseCostFiveCharacters },
  },
  {
    cardNumber: "ST25-002",
    scope: "self",
    power: { kind: "add", value: whenVal(isOpponentTurn, 5000) },
  },
  {
    cardNumber: "ST25-005",
    scope: "self",
    cost: whenVal(twoBaseCostFiveCharacters, 1),
  },
  {
    cardNumber: "ST25-005",
    scope: "self",
    keyword: { keyword: "Blocker", when: twoBaseCostFiveCharacters },
  },
];
