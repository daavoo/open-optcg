import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  isLeader,
  isOpponentTurn,
  isOwnTurn,
  notLeader,
  whenVal,
} from "./static-shared.js";

export const st30StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST30-001",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(isLeader, {
          kind: "board-some",
          player: "self",
          filter: { minPrintedPower: 7000 },
        }),
        -2000,
      ),
    },
  },
  {
    cardNumber: "ST30-001",
    scope: "controller-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(isOpponentTurn, {
          kind: "card-matches",
          filter: { namesAny: ["Portgas.D.Ace", "Monkey.D.Luffy"] },
        }),
        3000,
      ),
    },
  },
  {
    cardNumber: "ST30-003",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOwnTurn, {
          kind: "card-matches",
          filter: { printedPowerEq: 6000 },
        }),
        1000,
      ),
    },
  },
];
