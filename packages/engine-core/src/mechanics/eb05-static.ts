import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import type { StaticCondition } from "../static-dsl.js";
import {
  and,
  constVal,
  ELBAPH_COST,
  leaderHasType,
  notLeader,
  whenVal,
} from "./static-shared.js";

const opponentHasBigBase: StaticCondition = {
  kind: "board-some",
  player: "opponent",
  filter: { minPower: 8_000, powerRead: "base" },
};

export const eb05StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "EB05-024",
    scope: "self",
    cost: whenVal(leaderHasType("Impel Down"), 2),
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, leaderHasType("Impel Down")),
    },
  },
  {
    cardNumber: "EB05-046",
    scope: "self",
    keyword: { keyword: "Blocker", when: opponentHasBigBase },
    power: {
      kind: "add",
      value: whenVal(opponentHasBigBase, 3_000),
    },
  },
  { cardNumber: "EB05-047", scope: "self", cost: constVal(ELBAPH_COST) },
];

export const eb05RemovalImmunities: readonly RemovalImmunity[] = [];
