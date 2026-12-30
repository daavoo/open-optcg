import type { StaticAbility } from "../static-abilities.js";
import { whenVal } from "./static-shared.js";

export const st23StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST23-001",
    scope: "self",
    costZone: "hand",
    cost: whenVal(
      {
        kind: "board-some",
        player: "self",
        filter: {
          category: "character",
          minPower: 10000,
          powerRead: "board-own-turn-don",
        },
      },
      -4,
    ),
  },
  {
    cardNumber: "ST23-002",
    scope: "self",
    costZone: "hand",
    cost: whenVal(
      {
        kind: "board-some",
        player: "opponent",
        filter: {
          category: "character",
          minPower: 8000,
          powerRead: "stored-base",
        },
      },
      -3,
    ),
  },
];
