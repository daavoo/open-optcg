import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  fieldDonNum,
  floorDiv,
  handCount,
  isOwnTurn,
  leaderHasType,
  lifeCount,
  mul,
  not,
  notLeader,
  sub,
  trashCount,
  whenVal,
} from "./static-shared.js";

export const op06StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP06-110",
    scope: "self",
    attacksActive: and(notLeader, attachedDonAtLeast(2)),
  },
  {
    cardNumber: "OP06-002",
    scope: "self",
    keyword: {
      keyword: "Banish",
      when: and(
        notLeader,
        cmp({ kind: "card-power", powerRead: "board" }, "gte", 7_000),
      ),
    },
  },
  {
    cardNumber: "OP06-010",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, leaderHasType("FILM")),
    },
  },
  {
    cardNumber: "OP06-012",
    scope: "self",
    battleKoImmune: and(notLeader, {
      kind: "opponent-leader-or-board-base-power-gte",
      value: 6_000,
    }),
  },
  {
    cardNumber: "OP06-052",
    scope: "self",
    battleKoImmune: and(
      notLeader,
      attachedDonAtLeast(1),
      cmp(handCount(), "lte", 4),
    ),
  },
  {
    cardNumber: "OP06-054",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, cmp(handCount(), "lte", 5)),
    },
  },
  {
    cardNumber: "OP06-067",
    scope: "self",
    readsDon: ["own-ceiling", "opponent"],
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, cmp(fieldDonNum(), "lte", fieldDonNum("opponent"))),
        1_000,
      ),
    },
  },
  {
    cardNumber: "OP06-072",
    scope: "self",
    readsDon: ["own-ceiling", "opponent"],
    keyword: {
      keyword: "Blocker",
      when: and(
        notLeader,
        leaderHasType("GERMA 66"),
        cmp(fieldDonNum(), "lte", sub(fieldDonNum("opponent"), 2)),
      ),
    },
  },
  {
    cardNumber: "OP06-085",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, attachedDonAtLeast(2), isOwnTurn),
        mul(floorDiv(trashCount(), 5), 1_000),
      ),
    },
  },
  {
    cardNumber: "OP06-088",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          leaderHasType("Dressrosa"),
          not({ kind: "leader-rested", player: "self" }),
        ),
        2_000,
      ),
    },
  },
  {
    cardNumber: "OP06-113",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, {
        kind: "board-some",
        player: "self",
        filter: {
          category: "character",
          typesAny: ["Shandian Warrior"],
          namesNot: ["Raki"],
        },
      }),
    },
  },
];

export const op06RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "OP06-109",
    from: "any",
    koOnly: true,
    when: and(cmp(lifeCount("opponent"), "lte", 3), attachedDonAtLeast(2)),
  },
];
