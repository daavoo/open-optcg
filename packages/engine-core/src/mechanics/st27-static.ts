import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  floorDiv,
  leaderHasType,
  notLeader,
  trashCount,
  whenVal,
} from "./static-shared.js";

export const st27StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "ST27-004",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, leaderHasType("Blackbeard Pirates")),
    },
  },
  {
    cardNumber: "ST27-004",
    scope: "self",
    cost: whenVal(
      and(notLeader, leaderHasType("Blackbeard Pirates")),
      floorDiv(trashCount(), 4),
    ),
  },
];
