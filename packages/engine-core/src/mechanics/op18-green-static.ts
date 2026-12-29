import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  cmp,
  isLeader,
  isOpponentTurn,
  isRested,
  leaderAttachedDonNum,
  leaderHasName,
  not,
  whenBase,
  whenVal,
} from "./static-shared.js";

export const op18GreenStaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP18-021",
    scope: "controller-aura",
    handCounter: { filter: { category: "stage" }, add: 3000 },
  },
  {
    cardNumber: "OP18-027",
    scope: "board-aura",
    power: {
      kind: "set-base",
      value: whenBase(
        and(
          isLeader,
          isOpponentTurn,
          not({ kind: "leader-rested", player: "self" }),
          leaderHasName("Monkey.D.Luffy"),
          cmp(leaderAttachedDonNum(), "gte", 3),
        ),
        7000,
      ),
    },
  },
  {
    cardNumber: "OP18-030",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isOpponentTurn, isRested), -2000),
    },
  },
];
