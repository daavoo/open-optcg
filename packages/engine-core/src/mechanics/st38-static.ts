import type { StaticAbility } from "../static-abilities.js";
import { trashAtLeast } from "./static-shared.js";

export const st38StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST38-009",
    scope: "self",
    keyword: { keyword: "Rush", when: trashAtLeast(10) },
  },
];
