import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  cmp,
  constVal,
  fieldDonNum,
  isLeader,
  isOwnTurn,
  leaderHasType,
  lifeCount,
  notLeader,
  saboAura,
  totalGivenDonNum,
  trashAtLeast,
  whenBase,
  whenVal,
} from "./static-shared.js";

export const op13StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP13-009",
    scope: "self",
    keyword: {
      keyword: "Double Attack",
      when: {
        kind: "board-some",
        player: "self",
        filter: { excludeSelf: true, typesAny: ["Mountain Bandits"] },
      },
    },
  },
  {
    cardNumber: "OP13-004",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isLeader, cmp(lifeCount(), "gte", 4)), -1000),
    },
  },
  {
    cardNumber: "OP13-004",
    scope: "controller-aura",
    power: { kind: "add", value: whenVal(saboAura, 1000) },
  },
  {
    cardNumber: "OP13-031",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, cmp(lifeCount(), "lte", 1)),
    },
  },
  {
    cardNumber: "OP13-112",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, cmp(totalGivenDonNum(), "gte", 2)),
    },
  },
  {
    cardNumber: "OP13-003",
    scope: "self",
    readsDon: ["own-ceiling"],
    power: {
      kind: "add",
      value: whenVal(cmp(fieldDonNum(), "lte", 9), -2000),
    },
    donPhaseDonToLeader: isLeader,
  },
  {
    cardNumber: "OP13-064",
    scope: "board-aura",
    negatesOwnExceptTypeIncluding: "Roger Pirates",
  },
  {
    cardNumber: "OP13-068",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(cmp(fieldDonNum(), "gte", 8), 2000),
    },
  },
  {
    cardNumber: "OP13-080",
    scope: "self",
    keyword: { keyword: "Rush", when: trashAtLeast(7) },
  },
  {
    cardNumber: "OP13-084",
    scope: "board-aura",
    power: {
      kind: "set-base",
      value: whenBase(
        and(isOwnTurn, trashAtLeast(10), notLeader, {
          kind: "card-matches",
          filter: { typesAny: ["Five Elders"] },
        }),
        7000,
      ),
    },
  },
  {
    cardNumber: "OP13-089",
    scope: "self",
    keyword: { keyword: "Blocker", when: trashAtLeast(7) },
  },
  {
    cardNumber: "OP13-091",
    scope: "self",
    keyword: { keyword: "Blocker", when: trashAtLeast(7) },
  },
  {
    cardNumber: "OP13-099",
    scope: "stage-aura",
    power: {
      kind: "add",
      value: whenVal(and(isLeader, isOwnTurn, trashAtLeast(19)), 1000),
    },
  },
  {
    cardNumber: "OP13-119",
    scope: "self",
    keyword: { keyword: "Rush", when: cmp(lifeCount(), "lte", 3) },
  },
  { cardNumber: "ST35-005", scope: "self", cost: constVal(3) },
  {
    cardNumber: "OP13-081",
    scope: "self",
    cost: whenVal(leaderHasType("Revolutionary Army"), 3),
  },
];

export const op13RemovalImmunities: readonly RemovalImmunity[] = [
  ...["OP13-080", "OP13-083", "OP13-084", "OP13-089", "OP13-091"].map(
    (cardNumber): RemovalImmunity => ({
      cardNumber,
      from: "opponent",
      when: trashAtLeast(7),
    }),
  ),
];
