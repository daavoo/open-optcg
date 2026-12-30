import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  hawkArmed,
  isOpponentTurn,
  isOwnTurn,
  isRested,
  not,
  notLeader,
  trashHasName,
  whenVal,
} from "./static-shared.js";

export const op08StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP08-006",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          isOwnTurn,
          trashHasName("Kuromarimo"),
          trashHasName("Chess"),
        ),
        2_000,
      ),
    },
  },
  {
    cardNumber: "OP08-013",
    scope: "self",
    keyword: { keyword: "Rush", when: and(notLeader, attachedDonAtLeast(2)) },
  },
  {
    cardNumber: "OP08-020",
    scope: "stage-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOpponentTurn, {
          kind: "card-matches",
          filter: { typesAny: ["Drum Kingdom"] },
        }),
        1_000,
      ),
    },
  },
  {
    cardNumber: "OP08-083",
    scope: "opponent-board-aura",
    cost: whenVal(
      and(notLeader, isOpponentTurn, {
        kind: "board-some",
        player: "source-owner",
        filter: { cardNumber: "OP08-083", minAttachedDon: 1 },
      }),
      -1,
    ),
  },
  {
    cardNumber: "OP08-084",
    scope: "self",
    cost: whenVal(notLeader, 4),
  },
  {
    cardNumber: "OP08-093",
    scope: "self",
    cost: whenVal(and(notLeader, attachedDonAtLeast(1)), 2),
  },
  {
    cardNumber: "OP08-114",
    scope: "self",
    power: { kind: "add", value: whenVal(hawkArmed, 2_000) },
  },
  {
    cardNumber: "OP08-114",
    scope: "self",
    battleKoImmune: and(hawkArmed, {
      kind: "attacker-matches",
      filter: { attributesAny: ["Slash"] },
    }),
  },
];

export const op08RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "OP08-029",
    from: "opponent",
    protects: {
      category: "character",
      typesAny: ["Minks"],
      maxPrintedCost: 3,
      namesNot: ["Pekoms"],
    },
    when: not(isRested),
  },
];
