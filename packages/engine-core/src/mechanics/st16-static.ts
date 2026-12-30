import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  cmp,
  leaderHasType,
  notLeader,
  restedCardsNum,
  whenVal,
} from "./static-shared.js";

export const st16StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST16-003",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, leaderHasType("FILM"), cmp(restedCardsNum(), "gte", 6)),
        2000,
      ),
    },
  },
  {
    cardNumber: "ST16-005",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, {
          kind: "board-some",
          player: "self",
          filter: { rested: true, namesAny: ["Uta"] },
        }),
        1000,
      ),
    },
  },
];
