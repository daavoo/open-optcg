import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  constVal,
  fieldDonNum,
  fieldHasName,
  isLeader,
  isNamedOrSelf,
  isOpponentTurn,
  isOwnTurn,
  leaderAttachedDonNum,
  leaderHasType,
  not,
  notLeader,
  ownLeaderPower,
  trashCount,
  trashEventCountNum,
  whenBase,
  whenVal,
} from "./static-shared.js";

export const op15StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP15-011",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isOpponentTurn, leaderHasType("East Blue")), 2000),
    },
    keyword: {
      keyword: "Blocker",
      when: and(isOpponentTurn, leaderHasType("East Blue")),
    },
  },
  {
    cardNumber: "OP15-070",
    scope: "board-aura",
    keyword: {
      keyword: "Unblockable",
      when: isNamedOrSelf("Shura", "OP15-070"),
    },
    power: {
      kind: "set-base",
      value: whenBase(
        and(isOpponentTurn, isNamedOrSelf("Shura", "OP15-070")),
        6000,
      ),
    },
  },
  {
    cardNumber: "OP15-080",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        and(
          {
            kind: "board-some",
            player: "self",
            filter: {
              namesAny: ["Gecko Moria"],
              minPower: 10_000,
              powerRead: "board",
            },
          },
          not({
            kind: "board-some",
            player: "self",
            filter: { excludeSelf: true, namesAny: ["Oars"] },
          }),
        ),
        7000,
      ),
    },
  },
  {
    cardNumber: "OP15-006",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(cmp(trashEventCountNum(), "gte", 4), 2000),
    },
  },
  {
    cardNumber: "OP15-021",
    scope: "self",
    costZone: "hand",
    cost: whenVal(cmp(trashEventCountNum(), "gte", 4), -3),
  },
  {
    cardNumber: "OP15-102",
    scope: "self",
    costZone: "hand",
    cost: whenVal(
      {
        kind: "board-some",
        player: "self",
        filter: {
          typesAny: ["Sky Island"],
          minPower: 7000,
          powerRead: "board",
        },
      },
      -3,
    ),
  },
  {
    cardNumber: "OP15-071",
    scope: "board-aura",
    keyword: {
      keyword: "Double Attack",
      when: isNamedOrSelf("Ohm", "OP15-071"),
    },
    power: {
      kind: "set-base",
      value: whenBase(
        and(isOpponentTurn, isNamedOrSelf("Ohm", "OP15-071")),
        6000,
      ),
    },
  },
  {
    cardNumber: "OP15-001",
    scope: "opponent-aura",
    power: {
      kind: "add",
      value: whenVal(
        and(
          notLeader,
          isOwnTurn,
          cmp(leaderAttachedDonNum("source-owner"), "gte", 1),
          {
            kind: "board-every",
            player: "source-owner",
            nonEmpty: true,
            filter: { typesAny: ["East Blue"] },
          },
        ),
        -2000,
      ),
    },
  },
  {
    cardNumber: "OP15-024",
    scope: "self",
    keyword: { keyword: "Blocker", when: isOpponentTurn },
    restImmune: isOpponentTurn,
  },
  {
    cardNumber: "OP15-051",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isOpponentTurn, leaderHasType("Dressrosa")), 3000),
    },
  },
  {
    cardNumber: "OP15-088",
    scope: "self",
    cost: constVal(6),
  },
  {
    cardNumber: "OP15-053",
    scope: "self",
    keyword: { keyword: "Blocker", when: attachedDonAtLeast(1) },
  },
  {
    cardNumber: "OP15-087",
    scope: "self",
    keyword: { keyword: "Blocker", when: cmp(trashCount(), "gte", 10) },
  },
  {
    cardNumber: "OP15-092",
    scope: "self",
    power: {
      kind: "set-base",
      value: whenBase(cmp(trashCount(), "gte", 10), 9000),
    },
    cost: whenVal(cmp(trashCount(), "gte", 10), 10),
  },
  {
    cardNumber: "OP15-092",
    scope: "board-aura",
    power: {
      kind: "set-base",
      value: whenBase(
        and(isLeader, isOpponentTurn, cmp(trashCount(), "gte", 20)),
        7000,
      ),
    },
  },
  {
    cardNumber: "OP15-092",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(cmp(trashCount(), "gte", 30), 1000),
    },
  },
  {
    cardNumber: "OP15-067",
    scope: "self",
    readsDon: ["own-ceiling"],
    keyword: { keyword: "Rush", when: cmp(fieldDonNum(), "lte", 6) },
  },
  {
    cardNumber: "OP15-119",
    scope: "self",
    keyword: { keyword: "Rush", when: cmp(fieldDonNum(), "gte", 6) },
  },
  {
    cardNumber: "OP15-068",
    scope: "self",
    readsDon: ["own-ceiling"],
    keyword: { keyword: "Blocker", when: cmp(fieldDonNum(), "lte", 6) },
  },
  // Leader counts for [Kelly Funk] if treated as having all names (Bandai ruling EB02-012).
  {
    cardNumber: "OP15-050",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(fieldHasName("Kelly Funk"), 3000),
    },
  },
  {
    cardNumber: "OP15-013",
    scope: "self",
    costZone: "hand",
    cost: whenVal(cmp(ownLeaderPower, "lte", 0), -2),
  },
  {
    cardNumber: "OP15-060",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(cmp(fieldDonNum(), "lte", 6), 2000),
    },
  },
  {
    cardNumber: "OP15-118",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(cmp(fieldDonNum(), "lte", 6), 2000),
    },
  },
];

export const op15RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "OP15-060",
    from: "opponent",
    readsDon: ["own-ceiling"],
    when: cmp(fieldDonNum(), "lte", 6),
  },
  {
    cardNumber: "OP15-118",
    from: "opponent",
    readsDon: ["own-ceiling"],
    when: cmp(fieldDonNum(), "lte", 6),
  },
];
