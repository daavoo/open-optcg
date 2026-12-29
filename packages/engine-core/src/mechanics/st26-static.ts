import type { StaticAbility } from "../static-abilities.js";
import { whenVal } from "./static-shared.js";

export const st26StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST26-001",
    scope: "self",
    costZone: "hand",
    cost: whenVal(
      {
        kind: "board-some",
        player: "self",
        filter: {
          category: "character",
          minPower: 7000,
          powerRead: "stored-base",
          namesAny: ["San-Gorou", "Sanji"],
        },
      },
      -5,
    ),
  },
];
