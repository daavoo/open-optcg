import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  birdcageHolds,
  celestialDragonsCourt,
  cmp,
  fieldDonNum,
  isOpponentTurn,
  isOwnTurn,
  lowLife,
  notLeader,
  trashAtLeast,
  whenVal,
} from "./static-shared.js";

export const op05StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP05-066",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isOpponentTurn, cmp(fieldDonNum(), "gte", 10)), 1000),
    },
  },
  {
    cardNumber: "OP05-070",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: and(notLeader, attachedDonAtLeast(1), cmp(fieldDonNum(), "gte", 8)),
    },
  },
  {
    cardNumber: "OP05-003",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: and(notLeader, {
        kind: "board-some",
        player: "self",
        filter: {
          excludeSelf: true,
          category: "character",
          minPower: 7000,
          powerRead: "board",
        },
      }),
    },
  },
  {
    cardNumber: "OP05-062",
    scope: "self",
    keyword: { keyword: "Blocker", when: cmp(fieldDonNum(), "gte", 10) },
  },
  {
    cardNumber: "OP05-086",
    scope: "self",
    keyword: { keyword: "Blocker", when: trashAtLeast(10) },
  },
  {
    cardNumber: "OP05-101",
    scope: "self",
    power: { kind: "add", value: whenVal(lowLife(2), 1000) },
  },
  {
    cardNumber: "OP05-084",
    scope: "opponent-board-aura",
    cost: whenVal(celestialDragonsCourt, -4),
  },
  {
    cardNumber: "OP05-092",
    scope: "opponent-board-aura",
    cost: whenVal(celestialDragonsCourt, -6),
  },
  {
    cardNumber: "OP05-097",
    scope: "stage-aura",
    handPlayDiscount: whenVal(
      and(isOwnTurn, {
        kind: "card-matches",
        filter: {
          category: "character",
          minPrintedCost: 2,
          typesAny: ["Celestial Dragons"],
        },
      }),
      1,
    ),
  },
  {
    cardNumber: "OP05-040",
    scope: "stage-aura",
    blocksRefresh: birdcageHolds,
  },
  {
    cardNumber: "OP05-040",
    scope: "opponent-stage-aura",
    blocksRefresh: birdcageHolds,
  },
];
