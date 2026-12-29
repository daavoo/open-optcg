import type { StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  floorDiv,
  handCount,
  isOwnTurn,
  leaderTypeIncluding,
  lowLife,
  mul,
  notLeader,
  restedDonNum,
  trashEventCountNum,
  whenVal,
} from "./static-shared.js";

export const eb01StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "EB01-024",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          { kind: "card-matches", filter: { typesAny: ["SMILE"] } },
          cmp(handCount(), "lte", 4),
        ),
        1000,
      ),
    },
  },
  {
    cardNumber: "EB01-014",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(attachedDonAtLeast(1), isOwnTurn),
        mul(floorDiv(restedDonNum(), 3), 1000),
      ),
    },
  },
  {
    cardNumber: "EB01-058",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(attachedDonAtLeast(1), isOwnTurn, lowLife(2)),
        2000,
      ),
    },
  },
  {
    cardNumber: "EB01-027",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        leaderTypeIncluding("Baroque Works"),
        mul(floorDiv(trashEventCountNum(), 2), 1000),
      ),
    },
  },
];
