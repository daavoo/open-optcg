import type { StaticAbility } from "../static-abilities.js";
import type { StaticCondition } from "../static-dsl.js";
import {
  always,
  and,
  anyCharacterWithCost,
  cmp,
  constVal,
  ELBAPH_COST,
  isOpponentTurn,
  isOwnTurn,
  isRested,
  leaderHasType,
  notLeader,
  whenBase,
  whenVal,
} from "./static-shared.js";

const opponentHasHighPowerCharacter: StaticCondition = {
  kind: "board-some",
  player: "opponent",
  filter: { minPower: 10_000, powerRead: "board" },
};

export const op17StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP17-002",
    scope: "self",
    power: { kind: "add", value: whenVal(isOpponentTurn, 3000) },
  },
  {
    cardNumber: "OP17-005",
    scope: "self",
    costZone: "hand",
    cost: whenVal(opponentHasHighPowerCharacter, -4),
  },
  {
    cardNumber: "OP17-009",
    scope: "self",
    power: { kind: "add", value: whenVal(isOpponentTurn, 3000) },
  },
  {
    cardNumber: "OP17-013",
    scope: "self",
    costZone: "hand",
    cost: whenVal(opponentHasHighPowerCharacter, -2),
  },
  {
    cardNumber: "OP17-044",
    scope: "self",
    taunt: and(isRested, leaderHasType("Rocks Pirates")),
  },
  {
    cardNumber: "OP17-063",
    scope: "board-aura",
    handCounter: {
      filter: { category: "character" },
      zeroCounterOnly: true,
      add: 1000,
    },
  },
  {
    cardNumber: "OP17-118",
    scope: "self",
    handCounter: {
      filter: { category: "character" },
      zeroCounterOnly: true,
      when: {
        kind: "board-every",
        player: "self",
        nonEmpty: true,
        filter: { maxCounter: 0 },
      },
      add: 2000,
    },
  },
  {
    cardNumber: "OP17-082",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
  },
  {
    cardNumber: "OP17-090",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
  },
  {
    cardNumber: "OP17-095",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
  },
  {
    cardNumber: "OP17-091",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
  },
  {
    cardNumber: "OP17-087",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
  },
  {
    cardNumber: "OP17-083",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
    keyword: {
      keyword: "Blocker",
      when: anyCharacterWithCost(ELBAPH_COST),
    },
  },
  {
    cardNumber: "OP17-080",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
  },
  {
    cardNumber: "OP17-093",
    scope: "self",
    keyword: { keyword: "Rush", when: anyCharacterWithCost(ELBAPH_COST) },
  },
  { cardNumber: "OP17-085", scope: "self", cost: constVal(ELBAPH_COST) },
  { cardNumber: "OP17-089", scope: "self", cost: constVal(ELBAPH_COST) },
  { cardNumber: "OP17-092", scope: "self", cost: constVal(ELBAPH_COST) },
  {
    cardNumber: "OP17-119",
    scope: "self",
    cost: constVal(ELBAPH_COST),
    power: { kind: "add", value: whenVal(isOpponentTurn, 3000) },
  },
  {
    cardNumber: "OP17-081",
    scope: "self",
    cost: whenVal(leaderHasType("Elbaph"), ELBAPH_COST),
  },
  {
    cardNumber: "OP17-094",
    scope: "self",
    cost: whenVal(leaderHasType("Elbaph"), ELBAPH_COST),
  },
  {
    cardNumber: "OP17-112",
    scope: "board-aura",
    power: {
      kind: "set-base",
      value: whenBase(
        and(notLeader, isOwnTurn, {
          kind: "card-matches",
          filter: { hasTrigger: true, printedPowerEq: 4000 },
        }),
        8000,
      ),
    },
  },
  {
    cardNumber: "OP17-079",
    scope: "controller-aura",
    keyword: {
      keyword: "Blocker",
      when: and(
        notLeader,
        cmp({ kind: "card-cost", costRead: "effective" }, "gte", ELBAPH_COST),
      ),
    },
  },
  {
    cardNumber: "OP17-003",
    scope: "self",
    keyword: { keyword: "Rush: Character", when: always },
  },
  {
    cardNumber: "OP17-027",
    scope: "self",
    keyword: { keyword: "Rush: Character", when: always },
  },
];
