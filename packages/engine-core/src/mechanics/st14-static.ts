import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  isLeader,
  isOpponentTurn,
  leaderAttachedDonNum,
  notLeader,
  ownCharacterWithCost,
  whenVal,
} from "./static-shared.js";

export const st14StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST14-001",
    scope: "controller-aura",
    cost: whenVal(
      and(notLeader, cmp(leaderAttachedDonNum(), "gte", 1)),
      1,
    ),
  },
  {
    cardNumber: "ST14-001",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(isLeader, attachedDonAtLeast(1), ownCharacterWithCost(8)),
        1000,
      ),
    },
  },
  {
    cardNumber: "ST14-009",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          attachedDonAtLeast(1),
          isOpponentTurn,
          ownCharacterWithCost(6),
        ),
        2000,
      ),
    },
  },
  {
    cardNumber: "ST14-012",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: and(notLeader, ownCharacterWithCost(10)),
    },
  },
  {
    cardNumber: "ST14-017",
    scope: "stage-aura",
    cost: whenVal(
      and(notLeader, {
        kind: "card-matches",
        filter: { colorsAny: ["Black"], typesAny: ["Straw Hat Crew"] },
      }),
      1,
    ),
  },
];

export const st14RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "ST14-009",
    from: "opponent",
    koOnly: true,
    when: and(isOpponentTurn, attachedDonAtLeast(1), ownCharacterWithCost(6)),
  },
];
