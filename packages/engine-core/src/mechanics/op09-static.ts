import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  always,
  and,
  attachedDonAtLeast,
  cmp,
  currentLeaderPower,
  floorDiv,
  leaderAttachedDonNum,
  leaderHasType,
  lifeCount,
  mul,
  notLeader,
  or,
  trashCount,
  whenVal,
} from "./static-shared.js";

export const op09StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP09-004",
    scope: "opponent-board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, {
          kind: "card-matches",
          filter: { category: "character" },
        }),
        -1000,
      ),
    },
  },
  {
    cardNumber: "OP09-017",
    scope: "self",
    keyword: {
      keyword: "Rush",
      when: and(
        notLeader,
        attachedDonAtLeast(1),
        leaderHasType("Kid Pirates"),
        cmp(currentLeaderPower, "gte", 7000),
      ),
    },
  },
  {
    cardNumber: "OP09-022",
    scope: "self",
    charactersPlayRested: always,
  },
  {
    cardNumber: "OP09-025",
    scope: "self",
    battleKoImmune: and(
      { kind: "attacker-matches", filter: { isLeader: true } },
      leaderHasType("ODYSSEY"),
    ),
  },
  {
    cardNumber: "OP09-045",
    scope: "self",
    battleKoImmune: {
      kind: "board-some",
      player: "self",
      filter: { namesAny: ["Buggy", "Mohji"] },
    },
  },
  {
    cardNumber: "OP09-061",
    scope: "controller-aura",
    cost: whenVal(
      and(
        notLeader,
        { kind: "card-matches", filter: { category: "character" } },
        cmp(leaderAttachedDonNum(), "gte", 1),
      ),
      1,
    ),
  },
  {
    cardNumber: "OP09-081",
    scope: "self",
    onPlayNegated: always,
  },
  // Printed condition checks either player at 0 Life (not just opponent).
  {
    cardNumber: "OP09-118",
    scope: "self",
    winsOnOpponentBlock: or(
      cmp(lifeCount("self"), "eq", 0),
      cmp(lifeCount("opponent"), "eq", 0),
    ),
  },
  {
    cardNumber: "OP09-086",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, leaderHasType("Blackbeard Pirates")),
        mul(floorDiv(trashCount(), 4), 1000),
      ),
    },
  },
];

export const op09RemovalImmunities: readonly RemovalImmunity[] = [
  { cardNumber: "OP09-086", from: "opponent", koOnly: true },
];
