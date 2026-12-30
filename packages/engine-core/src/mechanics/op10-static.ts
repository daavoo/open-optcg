import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  isOpponentTurn,
  isOwnTurn,
  leaderHasType,
  lifeCount,
  notLeader,
  or,
  restedCharactersNum,
  trashCount,
  whenVal,
} from "./static-shared.js";

export const op10StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP10-005",
    scope: "self",
    power: { kind: "add", value: whenVal(isOwnTurn, 3000) },
  },
  {
    cardNumber: "OP10-011",
    scope: "self",
    power: { kind: "add", value: whenVal(isOpponentTurn, 2000) },
  },
  {
    cardNumber: "OP10-086",
    scope: "self",
    power: { kind: "add", value: whenVal(isOpponentTurn, 2000) },
  },
  {
    cardNumber: "OP10-108",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: {
        kind: "board-some",
        player: "self",
        filter: {
          excludeSelf: true,
          namesNot: ["Scratchmen Apoo"],
          typesAny: ["Supernovas"],
          colorsAny: ["Yellow"],
        },
      },
    },
  },
  {
    cardNumber: "OP10-053",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, {
        kind: "board-some",
        player: "self",
        filter: {
          excludeSelf: true,
          namesNot: ["Bian"],
          typesAny: ["The Tontattas"],
        },
      }),
    },
  },
  {
    cardNumber: "OP10-085",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: and(notLeader, attachedDonAtLeast(1), cmp(trashCount(), "gte", 8)),
    },
  },
  {
    cardNumber: "OP10-104",
    scope: "self",
    battleKoImmune: and(
      notLeader,
      attachedDonAtLeast(1),
      leaderHasType("Supernovas"),
      cmp(lifeCount("opponent"), "gte", 3),
    ),
  },
  {
    cardNumber: "OP10-001",
    scope: "controller-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          isOpponentTurn,
          or(
            { kind: "card-matches", filter: { typesAny: ["Navy"] } },
            { kind: "card-matches", filter: { typesAny: ["Punk Hazard"] } },
          ),
        ),
        1000,
      ),
    },
  },
  {
    cardNumber: "OP10-038",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(isOpponentTurn, cmp(restedCharactersNum(), "gte", 2)),
        2000,
      ),
    },
  },
  // Bandai OP10-042#4-6: check >=2 before & after turn mods (-3 on 4 -> 0); board check needed as cost auras read all matched zones.
  {
    cardNumber: "OP10-042",
    scope: "controller-aura",
    cost: whenVal(
      and(
        notLeader,
        { kind: "card-matches", filter: { typesAny: ["Dressrosa"] } },
        {
          kind: "cost-stays-at-least",
          excludeCardNumber: "OP10-042",
          min: 2,
          delta: 1,
        },
      ),
      1,
    ),
  },
  {
    cardNumber: "OP10-113",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: cmp(lifeCount("self"), "lt", lifeCount("opponent")),
    },
  },
  {
    cardNumber: "OP10-094",
    scope: "self",
    keyword: { keyword: "Double Attack", when: attachedDonAtLeast(1) },
  },
];

export const op10RemovalImmunities: readonly RemovalImmunity[] = [
  { cardNumber: "OP10-082", from: "opponent" },
];
