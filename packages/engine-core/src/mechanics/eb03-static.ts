import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  isOpponentTurn,
  leaderHasType,
  leaderMulticolored,
  not,
  notLeader,
  whenVal,
} from "./static-shared.js";

export const eb03StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "EB03-004",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          isOpponentTurn,
          leaderMulticolored(),
          not({
            kind: "board-some",
            player: "self",
            filter: { minPower: 6000, powerRead: "stored-base" },
          }),
        ),
        4000,
      ),
    },
  },
  {
    cardNumber: "EB03-018",
    scope: "self",
    keyword: { keyword: "Blocker", when: and(notLeader, isOpponentTurn) },
  },
  {
    cardNumber: "EB03-041",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOpponentTurn, {
          kind: "card-matches",
          filter: { typesAny: ["SWORD"], maxPrintedCost: 6 },
        }),
        2000,
      ),
    },
  },
  {
    cardNumber: "EB03-042",
    scope: "self",
    cost: whenVal(leaderHasType("Revolutionary Army"), 4),
  },
  {
    cardNumber: "EB03-044",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, leaderMulticolored()),
    },
  },
];

export const eb03RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "EB03-018",
    from: "opponent",
    when: isOpponentTurn,
  },
];
