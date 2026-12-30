import type { StaticAbility } from "../static-abilities.js";
import { and, leaderHasType, notLeader } from "./static-shared.js";

export const op04StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP04-096",
    scope: "stage-aura",
    keyword: {
      keyword: "Rush: Character",
      when: and(
        notLeader,
        { kind: "card-matches", filter: { typesAny: ["Dressrosa"] } },
        leaderHasType("Dressrosa"),
      ),
    },
  },
];
