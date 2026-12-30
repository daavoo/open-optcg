import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  always,
  and,
  cmp,
  floorDiv,
  handCount,
  isOpponentTurn,
  isRested,
  leaderAttribute,
  leaderHasType,
  lowLife,
  mul,
  not,
  notLeader,
  restedDonNum,
  robinLeader,
  shirahoshiCount,
  totalGivenDonNum,
  trashEventCountNum,
  twoBaseCostFiveCharacters,
  whenVal,
} from "./static-shared.js";

const leaderIsSlash = leaderAttribute("Slash");

export const op12StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP12-063",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(cmp(trashEventCountNum(), "gte", 4), 2000),
    },
  },
  {
    cardNumber: "OP12-063",
    scope: "self",
    cost: whenVal(cmp(trashEventCountNum(), "gte", 4), 5),
  },
  {
    cardNumber: "OP12-042",
    scope: "self",
    cost: whenVal(twoBaseCostFiveCharacters, 1),
  },
  {
    cardNumber: "OP12-036",
    scope: "self",
    effectPlayFromHandBarred: always,
  },
  {
    cardNumber: "OP12-036",
    scope: "self",
    battleKoImmune: and(leaderIsSlash, {
      kind: "attacker-matches",
      filter: { attributesAny: ["Slash"] },
    }),
  },
  {
    cardNumber: "OP12-036",
    scope: "self",
    power: { kind: "add", value: whenVal(leaderIsSlash, 1000) },
  },
  {
    cardNumber: "OP12-021",
    scope: "self",
    restImmune: and(leaderIsSlash, cmp(restedDonNum(), "gte", 6)),
  },
  {
    cardNumber: "OP12-053",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isOpponentTurn, leaderHasType("Navy")), 1000),
    },
  },
  {
    cardNumber: "OP12-053",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(isOpponentTurn, leaderHasType("Navy")),
    },
  },
  {
    cardNumber: "OP12-065",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: cmp(trashEventCountNum(), "gte", 4),
    },
  },
  {
    cardNumber: "OP12-066",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: cmp(trashEventCountNum(), "gte", 4),
    },
  },
  {
    cardNumber: "OP12-070",
    scope: "self",
    power: {
      kind: "add",
      value: {
        kind: "expr",
        expr: mul(floorDiv(trashEventCountNum(), 5), 1000),
      },
    },
  },
  {
    cardNumber: "OP12-085",
    scope: "self",
    cost: whenVal(leaderHasType("Revolutionary Army"), 3),
  },
  {
    cardNumber: "OP12-087",
    scope: "self",
    cost: whenVal(robinLeader, 3),
  },
  {
    cardNumber: "OP12-087",
    scope: "self",
    keyword: { keyword: "Blocker", when: robinLeader },
  },
  {
    cardNumber: "OP12-089",
    scope: "self",
    cost: whenVal(leaderHasType("Revolutionary Army"), 4),
  },
  {
    cardNumber: "OP12-089",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: leaderHasType("Revolutionary Army"),
    },
  },
  {
    cardNumber: "OP12-095",
    scope: "self",
    cost: whenVal(leaderHasType("Revolutionary Army"), 4),
  },
  {
    cardNumber: "OP12-100",
    scope: "self",
    cost: whenVal(lowLife(3), 3),
  },
  {
    cardNumber: "OP12-100",
    scope: "self",
    keyword: { keyword: "Blocker", when: lowLife(3) },
  },
  {
    cardNumber: "OP12-102",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(
          isOpponentTurn,
          { kind: "card-matches", filter: { typesAny: ["Neptunian"] } },
          cmp(shirahoshiCount, "eq", 1),
        ),
        2000,
      ),
    },
  },
  {
    cardNumber: "OP12-107",
    scope: "self",
    keyword: { keyword: "Rush", when: lowLife(2) },
  },
  // "Total given DON!!" counts DON!! attached across Leader and all Characters, not just this card's attachedDon.
  {
    cardNumber: "OP12-015",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(notLeader, cmp(totalGivenDonNum(), "gte", 2)), 2000),
    },
  },
  {
    cardNumber: "OP12-043",
    scope: "self",
    cost: whenVal(cmp(handCount(), "gte", 5), 1),
  },
  {
    cardNumber: "OP12-093",
    scope: "self",
    cost: whenVal(leaderHasType("Revolutionary Army"), 4),
  },
];

export const op12RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "OP12-024",
    from: "opponent",
    when: not(isRested),
  },
];
