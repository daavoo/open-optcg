import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  fieldDonNum,
  handCount,
  isAttacking,
  isLeader,
  isOnBoard,
  isOpponentTurn,
  isOwnTurn,
  leaderNameIncluding,
  mul,
  notLeader,
  opposingLeaderPower,
  whenBase,
  whenVal,
} from "./static-shared.js";

export const op16StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP16-003",
    scope: "board-aura",
    keyword: {
      keyword: "Double Attack",
      when: and(isLeader, isOwnTurn),
    },
    power: {
      kind: "add",
      value: whenVal(and(isLeader, isOwnTurn), 2000),
    },
  },
  {
    cardNumber: "OP16-005",
    scope: "self",
    costZone: "hand",
    cost: whenVal(
      {
        kind: "board-some",
        player: "self",
        filter: {
          typesIncludingAny: ["Whitebeard Pirates"],
          minPower: 8000,
          powerRead: "board",
        },
      },
      -3,
    ),
  },
  // Uses substring match deliberately instead of exact leader name to match Leaders like Portgas.D.Ace.
  {
    cardNumber: "OP16-015",
    scope: "self",
    costZone: "hand",
    cost: whenVal(
      and(leaderNameIncluding("Ace"), cmp(fieldDonNum(), "gte", 6)),
      -2,
    ),
  },
  {
    cardNumber: "OP16-054",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(attachedDonAtLeast(1), isOwnTurn, cmp(handCount(), "gte", 5)),
        3000,
      ),
    },
  },
  {
    cardNumber: "OP16-027",
    scope: "self",
    power: { kind: "add", value: whenVal(attachedDonAtLeast(1), 2000) },
  },
  {
    cardNumber: "OP16-034",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(attachedDonAtLeast(1), isOwnTurn),
        mul(
          {
            kind: "zone-count",
            player: "self",
            zone: "board",
            distinctNames: true,
          },
          1000,
        ),
      ),
    },
  },
  {
    cardNumber: "OP16-082",
    scope: "self",
    cost: whenVal(isOnBoard, 3),
  },
  {
    cardNumber: "OP16-079",
    scope: "self",
    trashPlayRush: {
      kind: "card-matches",
      filter: { category: "character", typesAny: ["Land of Wano"] },
    },
  },
  {
    cardNumber: "OP16-113",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: cmp(
        { kind: "zone-count", player: "self", zone: "life" },
        "lte",
        2,
      ),
    },
  },
  {
    cardNumber: "OP16-118",
    scope: "board-aura",
    handCounter: {
      filter: { category: "character", minPrintedPower: 8000 },
      setTo: 2000,
    },
  },
  {
    cardNumber: "OP16-080",
    scope: "controller-aura",
    cost: whenVal(
      and(
        notLeader,
        { kind: "card-matches", filter: { category: "character" } },
        isOpponentTurn,
      ),
      1,
    ),
  },
  {
    cardNumber: "OP16-017",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        {
          kind: "board-some",
          player: "self",
          filter: {
            typesIncludingAny: ["Whitebeard Pirates"],
            minCost: 8,
            costRead: "effective",
          },
        },
        0,
        -4000,
      ),
    },
  },
  {
    cardNumber: "OP16-036",
    scope: "self",
    implementsClause: "[When Attacking]",
    power: {
      kind: "set-base",
      value: whenBase(isAttacking, opposingLeaderPower),
    },
  },
  {
    cardNumber: "OP16-055",
    scope: "self",
    implementsClause: "[When Attacking]",
    power: {
      kind: "set-base",
      value: whenBase(and(attachedDonAtLeast(1), isAttacking), opposingLeaderPower),
    },
  },
];
