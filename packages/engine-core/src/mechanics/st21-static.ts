import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  isOpponentTurn,
  notLeader,
  whenVal,
} from "./static-shared.js";

export const st21StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST21-015",
    scope: "self",
    keyword: { keyword: "Rush", when: attachedDonAtLeast(2) },
  },
  {
    cardNumber: "ST21-002",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, attachedDonAtLeast(2), isOpponentTurn),
        2000,
      ),
    },
  },
  {
    cardNumber: "ST21-011",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          isOpponentTurn,
          {
            kind: "card-matches",
            filter: { typesAny: ["Straw Hat Crew"], maxPrintedPower: 4000 },
          },
          {
            kind: "board-some",
            player: "self",
            filter: { cardNumber: "ST21-011", minAttachedDon: 2 },
          },
        ),
        1000,
      ),
    },
  },
];
