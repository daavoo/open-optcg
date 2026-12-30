import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  fieldHasName,
  isLeader,
  isOpponentTurn,
  leaderHasType,
  leaderTypeIncluding,
  lowLife,
  lucciSteps,
  mul,
  not,
  notLeader,
  whenBase,
  whenVal,
} from "./static-shared.js";

export const eb04StaticAbilities: readonly StaticAbility[] = [
  // Keep the explicit isLeader guard despite scope "self"; without it this Leader buff applies to the whole board.
  {
    cardNumber: "EB04-001",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isLeader, isOpponentTurn, lowLife(1)), 2000),
    },
  },
  {
    cardNumber: "EB04-056",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(lowLife(0), fieldHasName("Jewelry Bonney")),
    },
  },
  {
    cardNumber: "EB04-061",
    scope: "self",
    handPlayDiscount: whenVal(lowLife(1), 1),
  },
  {
    cardNumber: "EB04-003",
    scope: "board-aura",
    power: {
      kind: "set-base",
      value: whenBase(
        and(isLeader, isOpponentTurn, leaderHasType("Navy")),
        7000,
      ),
    },
  },
  {
    cardNumber: "EB04-005",
    scope: "self",
    attackBlocked: cmp(
      {
        kind: "board-count",
        player: "opponent",
        filter: { minPrintedPower: 5000 },
      },
      "lt",
      2,
    ),
  },
  {
    cardNumber: "EB04-010",
    scope: "stage-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOpponentTurn, {
          kind: "card-matches",
          filter: { printedCostEq: 1 },
        }),
        5000,
      ),
    },
  },
  {
    cardNumber: "EB04-017",
    scope: "opponent-board-aura",
    cost: whenVal(
      and(
        notLeader,
        isOpponentTurn,
        cmp(
          {
            kind: "board-count",
            player: "source-owner",
            filter: { category: "character", typesAny: ["Minks"] },
          },
          "gte",
          3,
        ),
      ),
      -1,
    ),
  },
  {
    cardNumber: "EB04-046",
    scope: "board-aura",
    cost: whenVal(
      and(notLeader, isOpponentTurn, {
        kind: "card-matches",
        filter: { typesAny: ["Navy"] },
      }),
      2,
    ),
  },
  {
    cardNumber: "EB04-048",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(leaderTypeIncluding("CP"), mul(lucciSteps, 1000)),
    },
    cost: whenVal(leaderTypeIncluding("CP"), mul(lucciSteps, 2)),
  },
  {
    cardNumber: "EB04-051",
    scope: "self",
    attackBlocked: not({
      kind: "board-some",
      player: "either",
      filter: { minPrintedPower: 12000 },
    }),
  },
  {
    cardNumber: "EB04-057",
    scope: "self",
    keyword: { keyword: "Blocker", when: attachedDonAtLeast(1) },
  },
];

export const eb04RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "EB04-057",
    from: "opponent",
    protects: {
      category: "character",
      colorsAny: ["Yellow"],
      typesAny: ["Scientist"],
    },
    when: lowLife(2),
  },
];
