import type { StaticAbility } from "../static-abilities.js";
import { attachedDonAtLeast, whenVal } from "./static-shared.js";

export const st37StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST37-008",
    scope: "self",
    power: { kind: "add", value: whenVal(attachedDonAtLeast(1), 1_000) },
  },
  {
    cardNumber: "ST37-014",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: {
        kind: "board-every",
        player: "self",
        filter: { typesAny: ["Alabasta"] },
      },
    },
  },
];
