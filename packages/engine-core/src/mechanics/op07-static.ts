import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  cmp,
  fieldDonNum,
  isOpponentTurn,
  isOwnTurn,
  leaderHasType,
  lifeCount,
  notLeader,
  restedDonNum,
  sub,
  whenVal,
} from "./static-shared.js";

export const op07StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP07-023",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(notLeader, cmp(restedDonNum(), "gte", 6)), 1_000),
    },
  },
  {
    cardNumber: "OP07-029",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, leaderHasType("Supernovas")),
    },
  },
  {
    cardNumber: "OP07-030",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, {
        kind: "board-some",
        player: "self",
        filter: { category: "character", namesAny: ["Camie"] },
      }),
    },
  },
  {
    cardNumber: "OP07-032",
    scope: "self",
    keyword: { keyword: "Rush: Character", when: notLeader },
  },
  // Bandai OP07-064 ruling 1: hand cost reduction also applies to cost-checking play effects like ST10-001.
  {
    cardNumber: "OP07-064",
    scope: "self",
    costZone: "hand",
    readsDon: ["own-ceiling", "opponent"],
    cost: whenVal(
      cmp(fieldDonNum(), "lte", sub(fieldDonNum("opponent"), 2)),
      -3,
    ),
  },
  // In opponent-board-aura, predicates are relative to the affected player, so Foxy's [Opponent's Turn] is the affected player's own turn.
  {
    cardNumber: "OP07-071",
    scope: "opponent-board-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          isOwnTurn,
          leaderHasType("Foxy Pirates", "source-owner"),
        ),
        -1_000,
      ),
    },
  },
  {
    cardNumber: "OP07-081",
    scope: "opponent-board-aura",
    cost: whenVal(
      and(notLeader, isOpponentTurn, {
        kind: "board-some",
        player: "source-owner",
        filter: { cardNumber: "OP07-081", minAttachedDon: 1 },
      }),
      -1,
    ),
  },
  {
    cardNumber: "OP07-087",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(notLeader, isOwnTurn, {
          kind: "board-some",
          player: "opponent",
          filter: { maxCost: 0, costRead: "effective" },
        }),
        3_000,
      ),
    },
  },
  {
    cardNumber: "OP07-098",
    scope: "self",
    battleKoImmune: and(
      notLeader,
      cmp(lifeCount("self"), "lt", lifeCount("opponent")),
    ),
  },
];

export const op07RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "OP07-033",
    from: "opponent",
    koOnly: true,
    protects: {
      category: "character",
      maxPrintedCost: 3,
      namesNot: ["Monkey.D.Luffy"],
    },
    when: cmp(
      {
        kind: "board-count",
        player: "self",
        filter: { category: "character" },
      },
      "gte",
      3,
    ),
  },
  {
    cardNumber: "OP07-069",
    from: "opponent",
    koOnly: true,
    readsDon: ["own-ceiling", "opponent"],
    protects: {
      category: "character",
      typesAny: ["Foxy Pirates"],
      namesNot: ["Pickles"],
    },
    when: cmp(fieldDonNum(), "lte", fieldDonNum("opponent")),
  },
];
