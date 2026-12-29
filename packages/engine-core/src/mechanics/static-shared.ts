import type {
  StaticCmp,
  StaticCondition,
  StaticNumExpr,
  StaticPlayer,
  StaticSetBaseExpr,
  StaticValueExpr,
} from "../static-dsl.js";

export const ELBAPH_COST = 12;

export const num = (value: number): StaticNumExpr => ({ kind: "const", value });

export const always: StaticCondition = { kind: "always" };
export const isLeader: StaticCondition = { kind: "is-leader" };
export const notLeader: StaticCondition = { kind: "not", cond: isLeader };
export const isOwnTurn: StaticCondition = { kind: "is-own-turn" };
export const isOpponentTurn: StaticCondition = { kind: "not", cond: isOwnTurn };
export const isRested: StaticCondition = { kind: "is-rested" };
export const isOnBoard: StaticCondition = { kind: "is-on-board" };
export const isAttacking: StaticCondition = { kind: "is-attacking" };

export const not = (cond: StaticCondition): StaticCondition => ({
  kind: "not",
  cond,
});

export const and = (...all: StaticCondition[]): StaticCondition => ({
  kind: "and",
  all,
});

export const or = (...any: StaticCondition[]): StaticCondition => ({
  kind: "or",
  any,
});

export const cmp = (
  left: StaticNumExpr,
  op: StaticCmp,
  right: StaticNumExpr | number,
): StaticCondition => ({
  kind: "compare",
  left,
  op,
  right: typeof right === "number" ? num(right) : right,
});

export const add = (
  left: StaticNumExpr,
  right: StaticNumExpr | number,
): StaticNumExpr => ({
  kind: "add",
  left,
  right: typeof right === "number" ? num(right) : right,
});

export const sub = (
  left: StaticNumExpr,
  right: StaticNumExpr | number,
): StaticNumExpr => ({
  kind: "sub",
  left,
  right: typeof right === "number" ? num(right) : right,
});

export const mul = (expr: StaticNumExpr, factor: number): StaticNumExpr => ({
  kind: "mul",
  expr,
  factor,
});

export const floorDiv = (
  expr: StaticNumExpr,
  divisor: number,
): StaticNumExpr => ({ kind: "floor-div", expr, divisor });

export const whenVal = (
  condition: StaticCondition,
  thenValue: number | StaticNumExpr,
  elseValue?: number | StaticNumExpr,
): StaticValueExpr => ({
  kind: "when",
  condition,
  then: typeof thenValue === "number" ? num(thenValue) : thenValue,
  ...(elseValue !== undefined
    ? { else: typeof elseValue === "number" ? num(elseValue) : elseValue }
    : {}),
});

export const constVal = (value: number): StaticValueExpr => ({
  kind: "const",
  value,
});

export const whenBase = (
  when: StaticCondition,
  value: number | StaticNumExpr,
): StaticSetBaseExpr => ({
  when,
  value: typeof value === "number" ? num(value) : value,
});

export const attachedDonNum: StaticNumExpr = { kind: "attached-don" };
export const attachedDonAtLeast = (count: number): StaticCondition =>
  cmp(attachedDonNum, "gte", count);

export const fieldDonNum = (player: StaticPlayer = "self"): StaticNumExpr => ({
  kind: "field-don",
  player,
});
export const activeDonNum = (player: StaticPlayer = "self"): StaticNumExpr => ({
  kind: "active-don",
  player,
});
export const restedDonNum = (player: StaticPlayer = "self"): StaticNumExpr => ({
  kind: "rested-don",
  player,
});
export const leaderAttachedDonNum = (
  player: StaticPlayer = "self",
): StaticNumExpr => ({ kind: "leader-attached-don", player });
export const totalGivenDonNum = (
  player: StaticPlayer = "self",
): StaticNumExpr => ({ kind: "total-given-don", player });
export const restedCardsNum = (
  player: StaticPlayer = "self",
): StaticNumExpr => ({ kind: "rested-cards", player });
export const handCount = (player: StaticPlayer = "self"): StaticNumExpr => ({
  kind: "zone-count",
  player,
  zone: "hand",
});
export const lifeCount = (player: StaticPlayer = "self"): StaticNumExpr => ({
  kind: "zone-count",
  player,
  zone: "life",
});
export const trashCount = (player: StaticPlayer = "self"): StaticNumExpr => ({
  kind: "zone-count",
  player,
  zone: "trash",
});
export const deckCount = (player: StaticPlayer = "self"): StaticNumExpr => ({
  kind: "zone-count",
  player,
  zone: "deck",
});
export const trashEventCountNum = (
  player: StaticPlayer = "self",
): StaticNumExpr => ({ kind: "trash-event-count", player });

export const leaderHasType = (
  type: string,
  player: StaticPlayer = "self",
): StaticCondition => ({ kind: "leader-has-type", player, type });

export const leaderTypeIncluding = (
  text: string,
  player: StaticPlayer = "self",
): StaticCondition => ({ kind: "leader-type-including", player, text });

export const leaderHasName = (
  name: string,
  player: StaticPlayer = "self",
): StaticCondition => ({ kind: "leader-has-name", player, name });

export const leaderNameIncluding = (
  text: string,
  player: StaticPlayer = "self",
): StaticCondition => ({ kind: "leader-name-including", player, text });

export const leaderMulticolored = (
  player: StaticPlayer = "self",
): StaticCondition => ({ kind: "leader-multicolored", player });

export const leaderAttribute = (
  attribute: string,
  player: StaticPlayer = "self",
): StaticCondition => ({ kind: "leader-attribute", player, attribute });

export const leaderPowerNum = (
  player: StaticPlayer,
  mode: "no-static" | "with-layers" | "stored-base",
): StaticNumExpr => ({ kind: "leader-power", player, mode });

export const currentLeaderPower = leaderPowerNum("self", "no-static");
export const opposingLeaderPower = leaderPowerNum("opponent", "with-layers");
export const ownLeaderPower = leaderPowerNum("self", "with-layers");

export const restedCharactersNum = (
  player: StaticPlayer = "self",
): StaticNumExpr => ({
  kind: "board-count",
  player,
  filter: { category: "character", rested: true },
});

export const opponentCharactersNum: StaticNumExpr = {
  kind: "board-count",
  player: "opponent",
  filter: { category: "character" },
};

export const trashAtLeast = (count: number): StaticCondition =>
  cmp(trashCount(), "gte", count);

export const lowLife = (ceiling: number): StaticCondition =>
  cmp(lifeCount(), "lte", ceiling);

export const handTrashedThisTurn: StaticCondition = {
  kind: "hand-trashed-this-turn",
  player: "self",
};

export const isNamedOrSelf = (name: string, self: string): StaticCondition =>
  or(
    { kind: "card-matches", filter: { namesAny: [name] } },
    { kind: "card-number-is", cardNumber: self },
  );

export const twoBaseCostFiveCharacters: StaticCondition = cmp(
  {
    kind: "board-count",
    player: "self",
    filter: { minPrintedCost: 5 },
  },
  "gte",
  2,
);

export const robinLeader: StaticCondition = or(
  leaderHasName("Koala"),
  leaderHasName("Monkey.D.Luffy"),
);

export const shirahoshiCount: StaticNumExpr = {
  kind: "board-count",
  player: "self",
  filter: { namesAny: ["Shirahoshi"], printedCostEq: 2 },
};

export const anyCharacterWithCost = (minimum: number): StaticCondition => ({
  kind: "board-some",
  player: "either",
  filter: { minCost: minimum, costRead: "effective" },
});

export const ownCharacterWithCost = (minimum: number): StaticCondition => ({
  kind: "board-some",
  player: "self",
  filter: { minCost: minimum, costRead: "effective" },
});

export const anyCharacterAtZeroCost: StaticCondition = {
  kind: "board-some",
  player: "either",
  filter: { maxCost: 0, costRead: "effective" },
};

export const trashHasName = (name: string): StaticCondition => ({
  kind: "trash-has-name",
  player: "self",
  name,
});

export const fieldHasName = (
  name: string,
  player: StaticPlayer = "self",
): StaticCondition => ({ kind: "field-has-name", player, name });

export const hawkArmed: StaticCondition = and(
  notLeader,
  attachedDonAtLeast(1),
  cmp(lifeCount("self"), "lt", lifeCount("opponent")),
);

export const fullBaroqueTrash: StaticCondition = trashAtLeast(7);

export const lucciSteps: StaticNumExpr = {
  kind: "floor-div",
  expr: trashCount(),
  divisor: 5,
};

export const lucciPowerBonus: StaticValueExpr = whenVal(
  leaderTypeIncluding("CP"),
  mul(lucciSteps, 1000),
);

export const celestialDragonsCourt: StaticCondition = and(
  notLeader,
  { kind: "card-matches", filter: { category: "character" } },
  { kind: "is-source-owner-turn" },
  {
    kind: "board-every",
    player: "source-owner",
    nonEmpty: true,
    filter: { typesAny: ["Celestial Dragons"] },
  },
);

export const buggyCostBandBan: StaticCondition = and(
  notLeader,
  { kind: "card-matches", filter: { category: "character" } },
  leaderHasName("Buggy", "source-owner"),
  or(
    cmp({ kind: "card-cost", costRead: "effective" }, "eq", 3),
    cmp({ kind: "card-cost", costRead: "effective" }, "eq", 4),
  ),
);

export const birdcageHolds: StaticCondition = and(
  notLeader,
  { kind: "card-matches", filter: { category: "character" } },
  leaderHasName("Donquixote Doflamingo", "source-owner"),
  cmp({ kind: "card-cost", costRead: "effective" }, "lte", 5),
);

export const saboAura: StaticCondition = and(
  { kind: "leader-card-number", player: "self", cardNumber: "OP13-004" },
  { kind: "leader-not-negated", player: "self" },
  cmp(leaderAttachedDonNum("self"), "gte", 1),
  {
    kind: "board-some",
    player: "self",
    filter: { minCost: 8, costRead: "base-effective" },
  },
);
