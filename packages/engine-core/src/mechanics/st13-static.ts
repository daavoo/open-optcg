import type { StaticAbility } from "../static-abilities.js";
import { isLeader } from "./static-shared.js";

export const st13StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST13-003",
    scope: "self",
    faceUpLifeGoesToDeckBottom: isLeader,
  },
];
