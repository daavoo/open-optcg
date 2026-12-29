import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  buggyCostBandBan,
  cmp,
  fieldDonNum,
  handCount,
  isOpponentTurn,
  isOwnTurn,
  leaderHasType,
  lowLife,
  notLeader,
  or,
  whenVal,
} from "./static-shared.js";

export const promoStaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "P-084",
    scope: "board-aura",
    attackBlocked: buggyCostBandBan,
  },
  {
    cardNumber: "P-084",
    scope: "opponent-board-aura",
    attackBlocked: buggyCostBandBan,
  },
  {
    cardNumber: "P-105",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: leaderHasType("Revolutionary Army"),
    },
  },
  {
    cardNumber: "P-105",
    scope: "self",
    cost: whenVal(leaderHasType("Revolutionary Army"), 4),
  },
  {
    cardNumber: "P-001",
    scope: "self",
    keyword: { keyword: "Rush", when: attachedDonAtLeast(2) },
  },
  {
    cardNumber: "P-003",
    scope: "self",
    keyword: { keyword: "Double Attack", when: attachedDonAtLeast(2) },
  },
  {
    cardNumber: "P-004",
    scope: "self",
    keyword: { keyword: "Blocker", when: attachedDonAtLeast(1) },
  },
  {
    cardNumber: "P-113",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(attachedDonAtLeast(2), isOpponentTurn),
    },
  },
  {
    cardNumber: "P-113",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(attachedDonAtLeast(2), isOpponentTurn), 2000),
    },
  },
  {
    cardNumber: "P-007",
    scope: "self",
    battleKoImmune: and(attachedDonAtLeast(1), {
      kind: "attacker-matches",
      filter: { attributesAny: ["Strike"] },
    }),
  },
  {
    cardNumber: "P-025",
    scope: "self",
    battleKoImmune: and(attachedDonAtLeast(1), {
      kind: "attacker-matches",
      filter: { isLeader: false, attributesNot: ["Special"] },
    }),
  },
  {
    cardNumber: "P-052",
    scope: "self",
    battleKoImmune: and(attachedDonAtLeast(1), {
      kind: "attacker-matches",
      filter: { attributesAny: ["Slash"] },
    }),
  },
  {
    cardNumber: "P-054",
    scope: "self",
    battleKoImmune: and(attachedDonAtLeast(1), {
      kind: "attacker-matches",
      filter: { attributesAny: ["Strike"] },
    }),
  },
  {
    cardNumber: "P-006",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(attachedDonAtLeast(2), isOwnTurn), 2000),
    },
  },
  {
    cardNumber: "P-027",
    scope: "board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOpponentTurn, {
          kind: "card-matches",
          filter: { maxPrintedPower: 3000 },
        }),
        1000,
      ),
    },
  },
  {
    cardNumber: "P-034",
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
    cardNumber: "P-039",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(attachedDonAtLeast(2), lowLife(0)), 2000),
    },
  },
  {
    cardNumber: "P-044",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, attachedDonAtLeast(1), cmp(handCount(), "lte", 4)),
        2000,
      ),
    },
  },
  {
    cardNumber: "P-050",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(attachedDonAtLeast(1), isOwnTurn, cmp(handCount(), "lte", 3)),
        4000,
      ),
    },
  },
  {
    cardNumber: "P-078",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        cmp(
          {
            kind: "board-count",
            player: "self",
            filter: { rested: true, typesAny: ["ODYSSEY"] },
          },
          "gte",
          2,
        ),
        1000,
      ),
    },
  },
  {
    cardNumber: "P-092",
    scope: "self",
    power: { kind: "add", value: whenVal(isOpponentTurn, -3000) },
  },
  {
    cardNumber: "P-032",
    scope: "opponent-board-aura",
    cost: whenVal(
      and(notLeader, isOpponentTurn, {
        kind: "board-some",
        player: "source-owner",
        filter: { cardNumber: "P-032", minAttachedDon: 1 },
      }),
      -2,
    ),
  },
];

export const promoRemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "P-104",
    from: "opponent",
    readsDon: ["opponent"],
    when: or(
      cmp(fieldDonNum("self"), "gte", 10),
      cmp(fieldDonNum("opponent"), "gte", 10),
    ),
  },
];
