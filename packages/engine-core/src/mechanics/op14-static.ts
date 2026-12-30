import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  always,
  and,
  anyCharacterAtZeroCost,
  anyCharacterWithCost,
  attachedDonAtLeast,
  cmp,
  fullBaroqueTrash,
  handCount,
  handTrashedThisTurn,
  isLeader,
  isOnBoard,
  isOpponentTurn,
  isOwnTurn,
  isRested,
  leaderAttribute,
  leaderPowerNum,
  notLeader,
  or,
  whenBase,
  whenVal,
} from "./static-shared.js";

export const op14StaticAbilities: readonly StaticAbility[] = [
  // Keyword predicates may read current power only because power layers never query keywords (no recursion).
  {
    cardNumber: "OP14-004",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: and(
        notLeader,
        cmp({ kind: "card-power", powerRead: "board" }, "gte", 5000),
      ),
    },
  },
  {
    cardNumber: "OP14-011",
    scope: "self",
    keyword: { keyword: "Blocker", when: attachedDonAtLeast(2) },
  },
  {
    cardNumber: "OP14-020",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isLeader, leaderAttribute("Slash", "opponent")), 1000),
    },
  },
  {
    cardNumber: "OP14-026",
    scope: "self",
    power: { kind: "add", value: whenVal(and(isOpponentTurn, isRested), 2000) },
  },
  {
    cardNumber: "OP14-027",
    scope: "opponent-board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOwnTurn, {
          kind: "board-some",
          player: "source-owner",
          filter: { cardNumber: "OP14-027", rested: true },
        }),
        -1000,
      ),
    },
  },
  {
    cardNumber: "OP14-034",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOwnTurn, {
          kind: "card-matches",
          filter: {
            colorsAny: ["Green"],
            typesAny: ["Straw Hat Crew"],
            minPrintedCost: 4,
          },
        }),
        1000,
      ),
    },
  },
  {
    cardNumber: "OP14-045",
    scope: "self",
    keyword: { keyword: "Rush", when: handTrashedThisTurn },
  },
  {
    cardNumber: "OP14-049",
    scope: "self",
    keyword: { keyword: "Rush", when: handTrashedThisTurn },
  },
  {
    cardNumber: "OP14-053",
    scope: "self",
    power: {
      kind: "set-base",
      value: whenBase(
        and(notLeader, isOpponentTurn, cmp(handCount(), "lte", 7)),
        leaderPowerNum("self", "stored-base"),
      ),
    },
  },
  {
    cardNumber: "OP14-056",
    scope: "self",
    selfNegatedWhen: handTrashedThisTurn,
  },
  {
    cardNumber: "OP14-079",
    scope: "self",
    blocksOwnRemovalOfOpponent: always,
  },
  {
    cardNumber: "OP14-086",
    scope: "self",
    power: { kind: "add", value: whenVal(fullBaroqueTrash, 1000) },
  },
  {
    cardNumber: "OP14-086",
    scope: "board-aura",
    cost: whenVal(
      and(notLeader, isOnBoard, fullBaroqueTrash, {
        kind: "card-matches",
        filter: { typesIncludingAny: ["Baroque Works"] },
      }),
      2,
    ),
  },
  {
    cardNumber: "OP14-090",
    scope: "self",
    keyword: {
      keyword: "Rush: Character",
      when: or(anyCharacterWithCost(8), anyCharacterAtZeroCost),
    },
  },
  {
    cardNumber: "OP14-015",
    scope: "self",
    keyword: { keyword: "Rush", when: always },
  },
];

export const op14RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "OP14-003",
    from: "opponent",
    bySource: { category: "character", maxBasePower: 5000 },
  },
];
