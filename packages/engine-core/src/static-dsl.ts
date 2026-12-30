import {
  cardAttributes,
  hasCardName,
  hasCardType,
  hasCardTypeIncluding,
  type CardDatabase,
  type CardDefinition,
} from "@one-piece-sim/cards";
import type { PlayerId } from "@one-piece-sim/protocol";
import { storedBasePower } from "./base-power.js";
import { fieldDonCount } from "./don.js";
import type { BoardCard, CardInstance, GameState } from "./model.js";

export type StaticCmp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
export type StaticPlayer = "self" | "opponent" | "source-owner";
export type StaticCostRead = "printed" | "base-effective" | "effective";
export type StaticPowerRead =
  "printed" | "stored-base" | "base" | "board" | "board-own-turn-don";

export interface StaticDefFilter {
  cardNumber?: string;
  category?: "leader" | "character" | "event" | "stage";
  colorsAny?: readonly string[];
  colorsNot?: readonly string[];
  typesAny?: readonly string[];
  typesAll?: readonly string[];
  typesNot?: readonly string[];
  typesIncludingAny?: readonly string[];
  typesIncludingNot?: readonly string[];
  namesAny?: readonly string[];
  namesNot?: readonly string[];
  nameIncludes?: string;
  attributesAny?: readonly string[];
  attributesNot?: readonly string[];
  hasTrigger?: boolean;
  minPrintedCost?: number;
  maxPrintedCost?: number;
  printedCostEq?: number;
  minPrintedPower?: number;
  maxPrintedPower?: number;
  printedPowerEq?: number;
  minBasePower?: number;
  maxBasePower?: number;
  counterEq?: number;
  maxCounter?: number;
  minCounter?: number;
}

export interface StaticBoardFilter extends StaticDefFilter {
  excludeSelf?: true;
  rested?: boolean;
  minAttachedDon?: number;
  maxAttachedDon?: number;
  minCost?: number;
  maxCost?: number;
  costEq?: number;
  costRead?: StaticCostRead;
  minPower?: number;
  maxPower?: number;
  powerRead?: StaticPowerRead;
  includeLeader?: true;
}

export type StaticNumExpr =
  | { kind: "const"; value: number }
  | {
      kind: "zone-count";
      player: StaticPlayer;
      zone: "hand" | "life" | "trash" | "board" | "deck";
      filter?: StaticDefFilter;
      distinctNames?: true;
    }
  | { kind: "board-count"; player: StaticPlayer; filter: StaticBoardFilter }
  | { kind: "field-don"; player: StaticPlayer }
  | { kind: "active-don"; player: StaticPlayer }
  | { kind: "rested-don"; player: StaticPlayer }
  | { kind: "attached-don" }
  | { kind: "leader-attached-don"; player: StaticPlayer }
  | { kind: "total-given-don"; player: StaticPlayer }
  | { kind: "rested-cards"; player: StaticPlayer }
  | { kind: "card-cost"; costRead: StaticCostRead }
  | { kind: "card-power"; powerRead: StaticPowerRead }
  | {
      kind: "leader-power";
      player: StaticPlayer;
      mode: "no-static" | "with-layers" | "stored-base";
    }
  | { kind: "trash-event-count"; player: StaticPlayer }
  | { kind: "floor-div"; expr: StaticNumExpr; divisor: number }
  | { kind: "mul"; expr: StaticNumExpr; factor: number }
  | { kind: "add"; left: StaticNumExpr; right: StaticNumExpr }
  | { kind: "sub"; left: StaticNumExpr; right: StaticNumExpr }
  | { kind: "min"; left: StaticNumExpr; right: StaticNumExpr }
  | { kind: "max"; left: StaticNumExpr; right: StaticNumExpr };

export interface StaticAttackerFilter {
  isLeader?: boolean;
  attributesAny?: readonly string[];
  attributesNot?: readonly string[];
}

export type StaticCondition =
  | { kind: "always" }
  | { kind: "not"; cond: StaticCondition }
  | { kind: "and"; all: readonly StaticCondition[] }
  | { kind: "or"; any: readonly StaticCondition[] }
  | { kind: "is-leader" }
  | { kind: "is-own-turn" }
  | { kind: "is-source-owner-turn" }
  | { kind: "is-rested" }
  | { kind: "is-on-board" }
  | { kind: "is-attacking" }
  | { kind: "is-attacking-target-is-leader" }
  | { kind: "leader-rested"; player: StaticPlayer }
  | { kind: "leader-multicolored"; player: StaticPlayer }
  | { kind: "leader-has-type"; player: StaticPlayer; type: string }
  | { kind: "leader-type-including"; player: StaticPlayer; text: string }
  | { kind: "leader-has-name"; player: StaticPlayer; name: string }
  | { kind: "leader-name-including"; player: StaticPlayer; text: string }
  | { kind: "leader-card-number"; player: StaticPlayer; cardNumber: string }
  | { kind: "leader-not-negated"; player: StaticPlayer }
  | { kind: "leader-attribute"; player: StaticPlayer; attribute: string }
  | { kind: "card-matches"; filter: StaticDefFilter }
  | { kind: "card-number-is"; cardNumber: string }
  | { kind: "hand-trashed-this-turn"; player: StaticPlayer }
  | { kind: "field-has-name"; player: StaticPlayer; name: string }
  | { kind: "trash-has-name"; player: StaticPlayer; name: string }
  | {
      kind: "board-some";
      player: StaticPlayer | "either";
      filter: StaticBoardFilter;
    }
  | {
      kind: "board-every";
      player: StaticPlayer;
      filter: StaticBoardFilter;
      nonEmpty?: boolean;
    }
  | {
      kind: "compare";
      left: StaticNumExpr;
      op: StaticCmp;
      right: StaticNumExpr;
    }
  | { kind: "attacker-matches"; filter: StaticAttackerFilter }
  | {
      kind: "cost-stays-at-least";
      excludeCardNumber: string;
      min: number;
      delta: number;
    }
  | { kind: "opponent-leader-or-board-base-power-gte"; value: number }
  | {
      kind: "event-activated-this-turn";
      player: StaticPlayer;
      minCost?: number;
    }
  | { kind: "character-koed-this-turn"; player: StaticPlayer };

export type StaticValueExpr =
  | { kind: "const"; value: number }
  | { kind: "expr"; expr: StaticNumExpr }
  | {
      kind: "when";
      condition: StaticCondition;
      then: StaticNumExpr;
      else?: StaticNumExpr;
    };

export interface StaticSetBaseExpr {
  when: StaticCondition;
  value: StaticNumExpr;
}

export interface StaticBattleKoAttacker {
  isLeader: boolean;
  cardNumber: string;
  attributes: readonly string[];
}

export interface StaticEvalContext {
  state: GameState;
  playerId: PlayerId;
  card: CardInstance;
  isLeader: boolean;
  db: CardDatabase;
  sourceOwnerId?: PlayerId;
  attacker?: StaticBattleKoAttacker;
  targetCardNumber?: string;
}

export interface StaticEvalHooks {
  costOf: (
    state: GameState,
    playerId: PlayerId,
    card: CardInstance,
    db: CardDatabase,
  ) => number;
  baseEffectiveCost: (
    state: GameState,
    playerId: PlayerId,
    card: CardInstance,
    db: CardDatabase,
  ) => number;
  leaderEffectsNegated: (state: GameState, playerId: PlayerId) => boolean;
  staticPower: (
    state: GameState,
    playerId: PlayerId,
    card: CardInstance,
    isLeader: boolean,
    printed: number,
    db: CardDatabase,
    baseIsSet: boolean,
  ) => number;
  boardCardPower: (
    state: GameState,
    playerId: PlayerId,
    card: BoardCard,
    includeAttachedDon: boolean,
    db: CardDatabase,
  ) => number;
  cardBasePower: (
    state: GameState,
    playerId: PlayerId,
    card: CardInstance,
    db: CardDatabase,
  ) => number | undefined;
  costStaysAtLeast: (
    context: StaticEvalContext,
    excludeCardNumber: string,
    min: number,
    delta: number,
  ) => boolean;
}

const otherPlayer = (playerId: PlayerId): PlayerId =>
  playerId === "p1" ? "p2" : "p1";

export function resolveStaticPlayer(
  context: StaticEvalContext,
  player: StaticPlayer,
): PlayerId {
  if (player === "self") return context.playerId;
  if (player === "opponent") return otherPlayer(context.playerId);
  return context.sourceOwnerId ?? context.playerId;
}

function compare(left: number, op: StaticCmp, right: number): boolean {
  switch (op) {
    case "eq":
      return left === right;
    case "neq":
      return left !== right;
    case "gt":
      return left > right;
    case "gte":
      return left >= right;
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
  }
}

export function matchesDefFilter(
  definition: CardDefinition,
  filter: StaticDefFilter,
  basePower?: number,
): boolean {
  if (
    filter.cardNumber !== undefined &&
    definition.cardNumber !== filter.cardNumber
  ) {
    return false;
  }
  if (
    filter.category !== undefined &&
    definition.category !== filter.category
  ) {
    return false;
  }
  if (
    filter.colorsAny !== undefined &&
    !filter.colorsAny.some((color) => definition.colors?.includes(color))
  ) {
    return false;
  }
  if (
    filter.colorsNot !== undefined &&
    filter.colorsNot.some((color) => definition.colors?.includes(color))
  ) {
    return false;
  }
  if (
    filter.typesAny !== undefined &&
    !filter.typesAny.some((type) => hasCardType(definition.cardNumber, type))
  ) {
    return false;
  }
  if (
    filter.typesAll !== undefined &&
    !filter.typesAll.every((type) => hasCardType(definition.cardNumber, type))
  ) {
    return false;
  }
  if (
    filter.typesNot !== undefined &&
    filter.typesNot.some((type) => hasCardType(definition.cardNumber, type))
  ) {
    return false;
  }
  if (
    filter.typesIncludingAny !== undefined &&
    !filter.typesIncludingAny.some((text) =>
      hasCardTypeIncluding(definition.cardNumber, text),
    )
  ) {
    return false;
  }
  if (
    filter.typesIncludingNot !== undefined &&
    filter.typesIncludingNot.some((text) =>
      hasCardTypeIncluding(definition.cardNumber, text),
    )
  ) {
    return false;
  }
  if (
    filter.namesAny !== undefined &&
    !filter.namesAny.some((name) => hasCardName(definition.cardNumber, name))
  ) {
    return false;
  }
  if (
    filter.namesNot !== undefined &&
    filter.namesNot.some((name) => hasCardName(definition.cardNumber, name))
  ) {
    return false;
  }
  if (
    filter.nameIncludes !== undefined &&
    !definition.name.includes(filter.nameIncludes)
  ) {
    return false;
  }
  if (
    filter.attributesAny !== undefined ||
    filter.attributesNot !== undefined
  ) {
    const attrs = cardAttributes(definition);
    if (
      filter.attributesAny !== undefined &&
      !filter.attributesAny.some((attr) => attrs.includes(attr))
    ) {
      return false;
    }
    if (
      filter.attributesNot !== undefined &&
      filter.attributesNot.some((attr) => attrs.includes(attr))
    ) {
      return false;
    }
  }
  if (
    filter.hasTrigger !== undefined &&
    definition.rules.hasTrigger !== filter.hasTrigger
  ) {
    return false;
  }
  const printedCost = definition.cost ?? 0;
  if (
    filter.minPrintedCost !== undefined &&
    printedCost < filter.minPrintedCost
  ) {
    return false;
  }
  if (
    filter.maxPrintedCost !== undefined &&
    printedCost > filter.maxPrintedCost
  ) {
    return false;
  }
  if (
    filter.printedCostEq !== undefined &&
    printedCost !== filter.printedCostEq
  ) {
    return false;
  }
  const printedPower = definition.power ?? 0;
  if (
    filter.minPrintedPower !== undefined &&
    printedPower < filter.minPrintedPower
  ) {
    return false;
  }
  if (
    filter.maxPrintedPower !== undefined &&
    printedPower > filter.maxPrintedPower
  ) {
    return false;
  }
  if (
    filter.printedPowerEq !== undefined &&
    printedPower !== filter.printedPowerEq
  ) {
    return false;
  }
  if (filter.minBasePower !== undefined || filter.maxBasePower !== undefined) {
    const resolvedBase = basePower ?? definition.power;
    if (resolvedBase === null) return false;
    if (
      filter.minBasePower !== undefined &&
      resolvedBase < filter.minBasePower
    ) {
      return false;
    }
    if (
      filter.maxBasePower !== undefined &&
      resolvedBase > filter.maxBasePower
    ) {
      return false;
    }
  }
  const counter = definition.counter ?? 0;
  if (filter.counterEq !== undefined && counter !== filter.counterEq) {
    return false;
  }
  if (filter.maxCounter !== undefined && counter > filter.maxCounter) {
    return false;
  }
  if (filter.minCounter !== undefined && counter < filter.minCounter) {
    return false;
  }
  return true;
}

function readCost(
  context: StaticEvalContext,
  playerId: PlayerId,
  card: CardInstance,
  mode: StaticCostRead,
  hooks: StaticEvalHooks,
): number {
  if (mode === "printed") return context.db.require(card.cardNumber).cost ?? 0;
  if (mode === "base-effective") {
    return hooks.baseEffectiveCost(context.state, playerId, card, context.db);
  }
  return hooks.costOf(context.state, playerId, card, context.db);
}

function readBoardPower(
  context: StaticEvalContext,
  playerId: PlayerId,
  card: BoardCard,
  mode: StaticPowerRead,
  hooks: StaticEvalHooks,
): number {
  if (mode === "printed") return context.db.require(card.cardNumber).power ?? 0;
  if (mode === "stored-base") {
    return (
      storedBasePower(card.basePowerOverrides, context.state.turn) ??
      context.db.require(card.cardNumber).power ??
      0
    );
  }
  if (mode === "base") {
    return (
      hooks.cardBasePower(context.state, playerId, card, context.db) ??
      context.db.require(card.cardNumber).power ??
      0
    );
  }
  return hooks.boardCardPower(
    context.state,
    playerId,
    card,
    mode === "board-own-turn-don"
      ? context.state.turnPlayerId === playerId
      : true,
    context.db,
  );
}

function matchesBoardFilter(
  context: StaticEvalContext,
  playerId: PlayerId,
  card: BoardCard,
  filter: StaticBoardFilter,
  hooks: StaticEvalHooks,
): boolean {
  if (filter.excludeSelf && card.instanceId === context.card.instanceId) {
    return false;
  }
  const definition = context.db.require(card.cardNumber);
  const basePower =
    filter.minBasePower !== undefined || filter.maxBasePower !== undefined
      ? (storedBasePower(card.basePowerOverrides, context.state.turn) ??
        definition.power ??
        undefined)
      : undefined;
  if (!matchesDefFilter(definition, filter, basePower)) return false;
  if (filter.rested !== undefined && card.rested !== filter.rested) {
    return false;
  }
  const don = card.attachedDon?.length ?? 0;
  if (filter.minAttachedDon !== undefined && don < filter.minAttachedDon) {
    return false;
  }
  if (filter.maxAttachedDon !== undefined && don > filter.maxAttachedDon) {
    return false;
  }
  if (
    filter.minCost !== undefined ||
    filter.maxCost !== undefined ||
    filter.costEq !== undefined
  ) {
    const cost = readCost(
      context,
      playerId,
      card,
      filter.costRead ?? "effective",
      hooks,
    );
    if (filter.minCost !== undefined && cost < filter.minCost) return false;
    if (filter.maxCost !== undefined && cost > filter.maxCost) return false;
    if (filter.costEq !== undefined && cost !== filter.costEq) return false;
  }
  if (filter.minPower !== undefined || filter.maxPower !== undefined) {
    const power = readBoardPower(
      context,
      playerId,
      card,
      filter.powerRead ?? "board",
      hooks,
    );
    if (filter.minPower !== undefined && power < filter.minPower) return false;
    if (filter.maxPower !== undefined && power > filter.maxPower) return false;
  }
  return true;
}

function leaderPower(
  context: StaticEvalContext,
  playerId: PlayerId,
  mode: "no-static" | "with-layers" | "stored-base",
  hooks: StaticEvalHooks,
): number {
  const player = context.state.players[playerId];
  const override = storedBasePower(player.leaderBasePowers, context.state.turn);
  const printed =
    override ?? context.db.require(player.leaderCardNumber).power ?? 0;
  if (mode === "stored-base") return printed;
  const modifiers = player.leaderPowerModifiers
    .filter((modifier) => modifier.expiresAtTurn >= context.state.turn)
    .reduce((total, modifier) => total + modifier.amount, 0);
  if (mode === "no-static") {
    return printed + modifiers + player.leaderAttachedDon.length * 1000;
  }
  const don =
    context.state.turnPlayerId === playerId
      ? player.leaderAttachedDon.length * 1000
      : 0;
  return (
    hooks.staticPower(
      context.state,
      playerId,
      {
        instanceId: `${playerId}-leader`,
        cardNumber: player.leaderCardNumber,
      },
      true,
      printed,
      context.db,
      override !== undefined,
    ) +
    modifiers +
    don
  );
}

export function evalStaticNum(
  expr: StaticNumExpr,
  context: StaticEvalContext,
  hooks: StaticEvalHooks,
): number {
  switch (expr.kind) {
    case "const":
      return expr.value;
    case "zone-count": {
      const playerId = resolveStaticPlayer(context, expr.player);
      const zone = context.state.players[playerId][expr.zone];
      const filtered = expr.filter
        ? zone.filter((card) =>
            matchesDefFilter(context.db.require(card.cardNumber), expr.filter!),
          )
        : zone;
      if (expr.distinctNames) {
        return new Set(
          filtered.map((card) => context.db.require(card.cardNumber).name),
        ).size;
      }
      return filtered.length;
    }
    case "board-count": {
      const playerId = resolveStaticPlayer(context, expr.player);
      const player = context.state.players[playerId];
      let count = player.board.filter((card) =>
        matchesBoardFilter(context, playerId, card, expr.filter, hooks),
      ).length;
      if (
        expr.filter.includeLeader &&
        matchesDefFilter(
          context.db.require(player.leaderCardNumber),
          expr.filter,
        )
      ) {
        count += 1;
      }
      return count;
    }
    case "field-don":
      return fieldDonCount(
        context.state,
        resolveStaticPlayer(context, expr.player),
      );
    case "active-don":
      return context.state.players[resolveStaticPlayer(context, expr.player)]
        .activeDon.length;
    case "rested-don":
      return context.state.players[resolveStaticPlayer(context, expr.player)]
        .restedDon.length;
    case "attached-don":
      return context.isLeader
        ? context.state.players[context.playerId].leaderAttachedDon.length
        : ((context.card as BoardCard).attachedDon?.length ?? 0);
    case "leader-attached-don":
      return context.state.players[resolveStaticPlayer(context, expr.player)]
        .leaderAttachedDon.length;
    case "total-given-don": {
      const player =
        context.state.players[resolveStaticPlayer(context, expr.player)];
      return (
        player.leaderAttachedDon.length +
        player.board.reduce(
          (total, card) => total + (card.attachedDon?.length ?? 0),
          0,
        )
      );
    }
    case "rested-cards": {
      const player =
        context.state.players[resolveStaticPlayer(context, expr.player)];
      return (
        (player.leaderRested ? 1 : 0) +
        player.board.filter((card) => card.rested).length +
        (player.stage?.rested ? 1 : 0) +
        player.restedDon.length
      );
    }
    case "card-cost":
      return readCost(
        context,
        context.playerId,
        context.card,
        expr.costRead,
        hooks,
      );
    case "card-power":
      return context.isLeader
        ? leaderPower(
            context,
            context.playerId,
            expr.powerRead === "board" ? "no-static" : "stored-base",
            hooks,
          )
        : readBoardPower(
            context,
            context.playerId,
            context.card as BoardCard,
            expr.powerRead,
            hooks,
          );
    case "leader-power":
      return leaderPower(
        context,
        resolveStaticPlayer(context, expr.player),
        expr.mode,
        hooks,
      );
    case "trash-event-count": {
      const player =
        context.state.players[resolveStaticPlayer(context, expr.player)];
      return player.trash.filter(
        (card) => context.db.require(card.cardNumber).category === "event",
      ).length;
    }
    case "floor-div":
      return Math.floor(
        evalStaticNum(expr.expr, context, hooks) / expr.divisor,
      );
    case "mul":
      return evalStaticNum(expr.expr, context, hooks) * expr.factor;
    case "add":
      return (
        evalStaticNum(expr.left, context, hooks) +
        evalStaticNum(expr.right, context, hooks)
      );
    case "sub":
      return (
        evalStaticNum(expr.left, context, hooks) -
        evalStaticNum(expr.right, context, hooks)
      );
    case "min":
      return Math.min(
        evalStaticNum(expr.left, context, hooks),
        evalStaticNum(expr.right, context, hooks),
      );
    case "max":
      return Math.max(
        evalStaticNum(expr.left, context, hooks),
        evalStaticNum(expr.right, context, hooks),
      );
  }
}

export function evalStaticCondition(
  condition: StaticCondition,
  context: StaticEvalContext,
  hooks: StaticEvalHooks,
): boolean {
  switch (condition.kind) {
    case "always":
      return true;
    case "not":
      return !evalStaticCondition(condition.cond, context, hooks);
    case "and":
      return condition.all.every((child) =>
        evalStaticCondition(child, context, hooks),
      );
    case "or":
      return condition.any.some((child) =>
        evalStaticCondition(child, context, hooks),
      );
    case "is-leader":
      return context.isLeader;
    case "is-own-turn":
      return context.state.turnPlayerId === context.playerId;
    case "is-source-owner-turn":
      return (
        context.state.turnPlayerId ===
        (context.sourceOwnerId ?? context.playerId)
      );
    case "is-rested":
      return "rested" in context.card && (context.card as BoardCard).rested;
    case "is-on-board":
      return context.state.players[context.playerId].board.some(
        (card) => card.instanceId === context.card.instanceId,
      );
    case "is-attacking":
      return (
        context.state.activeAttack?.attackerInstanceId ===
        context.card.instanceId
      );
    case "is-attacking-target-is-leader": {
      const attack = context.state.activeAttack;
      return (
        attack !== null &&
        attack.attackerInstanceId === context.card.instanceId &&
        attack.targetInstanceId === `${attack.defenderPlayerId}-leader`
      );
    }
    case "leader-rested":
      return context.state.players[
        resolveStaticPlayer(context, condition.player)
      ].leaderRested;
    case "leader-multicolored": {
      const leader =
        context.state.players[resolveStaticPlayer(context, condition.player)]
          .leaderCardNumber;
      return (context.db.require(leader).colors ?? []).length > 1;
    }
    case "leader-has-type": {
      const leader =
        context.state.players[resolveStaticPlayer(context, condition.player)]
          .leaderCardNumber;
      return hasCardType(leader, condition.type);
    }
    case "leader-type-including": {
      const leader =
        context.state.players[resolveStaticPlayer(context, condition.player)]
          .leaderCardNumber;
      return hasCardTypeIncluding(leader, condition.text);
    }
    case "leader-has-name": {
      const leader =
        context.state.players[resolveStaticPlayer(context, condition.player)]
          .leaderCardNumber;
      return hasCardName(leader, condition.name);
    }
    case "leader-name-including": {
      const leader =
        context.state.players[resolveStaticPlayer(context, condition.player)]
          .leaderCardNumber;
      return context.db.require(leader).name.includes(condition.text);
    }
    case "leader-card-number": {
      const leader =
        context.state.players[resolveStaticPlayer(context, condition.player)]
          .leaderCardNumber;
      return leader === condition.cardNumber;
    }
    case "leader-not-negated":
      return !hooks.leaderEffectsNegated(
        context.state,
        resolveStaticPlayer(context, condition.player),
      );
    case "leader-attribute": {
      const leader =
        context.state.players[resolveStaticPlayer(context, condition.player)]
          .leaderCardNumber;
      return cardAttributes(context.db.require(leader)).includes(
        condition.attribute,
      );
    }
    case "card-matches":
      return matchesDefFilter(
        context.db.require(context.targetCardNumber ?? context.card.cardNumber),
        condition.filter,
      );
    case "card-number-is":
      return (
        (context.targetCardNumber ?? context.card.cardNumber) ===
        condition.cardNumber
      );
    case "hand-trashed-this-turn":
      return (
        context.state.handTrashedByEffectOnTurn?.[
          resolveStaticPlayer(context, condition.player)
        ] === context.state.turn
      );
    case "field-has-name": {
      const player =
        context.state.players[resolveStaticPlayer(context, condition.player)];
      return (
        hasCardName(player.leaderCardNumber, condition.name) ||
        player.board.some((card) =>
          hasCardName(card.cardNumber, condition.name),
        ) ||
        (player.stage !== null &&
          hasCardName(player.stage.cardNumber, condition.name))
      );
    }
    case "trash-has-name": {
      const player =
        context.state.players[resolveStaticPlayer(context, condition.player)];
      return player.trash.some((card) =>
        hasCardName(card.cardNumber, condition.name),
      );
    }
    case "board-some": {
      const players: readonly PlayerId[] =
        condition.player === "either"
          ? ["p1", "p2"]
          : [resolveStaticPlayer(context, condition.player)];
      return players.some((playerId) =>
        context.state.players[playerId].board.some((card) =>
          matchesBoardFilter(context, playerId, card, condition.filter, hooks),
        ),
      );
    }
    case "board-every": {
      const playerId = resolveStaticPlayer(context, condition.player);
      const board = context.state.players[playerId].board;
      if (condition.nonEmpty && board.length === 0) return false;
      return board.every((card) =>
        matchesBoardFilter(context, playerId, card, condition.filter, hooks),
      );
    }
    case "compare":
      return compare(
        evalStaticNum(condition.left, context, hooks),
        condition.op,
        evalStaticNum(condition.right, context, hooks),
      );
    case "attacker-matches": {
      const attacker = context.attacker;
      if (!attacker) return false;
      if (
        condition.filter.isLeader !== undefined &&
        attacker.isLeader !== condition.filter.isLeader
      ) {
        return false;
      }
      if (
        condition.filter.attributesAny !== undefined &&
        !condition.filter.attributesAny.some((attr) =>
          attacker.attributes.includes(attr),
        )
      ) {
        return false;
      }
      if (
        condition.filter.attributesNot !== undefined &&
        condition.filter.attributesNot.some((attr) =>
          attacker.attributes.includes(attr),
        )
      ) {
        return false;
      }
      return true;
    }
    case "cost-stays-at-least":
      return hooks.costStaysAtLeast(
        context,
        condition.excludeCardNumber,
        condition.min,
        condition.delta,
      );
    case "opponent-leader-or-board-base-power-gte": {
      const opponent = context.state.players[otherPlayer(context.playerId)];
      const leaderBase =
        storedBasePower(opponent.leaderBasePowers, context.state.turn) ??
        context.db.require(opponent.leaderCardNumber).power ??
        0;
      if (leaderBase >= condition.value) return true;
      return opponent.board.some(
        (card) =>
          (storedBasePower(card.basePowerOverrides, context.state.turn) ??
            context.db.require(card.cardNumber).power ??
            0) >= condition.value,
      );
    }
    case "event-activated-this-turn": {
      const playerId = resolveStaticPlayer(context, condition.player);
      const record = context.state.eventsActivatedOnTurn;
      if (!record || record.turn !== context.state.turn) return false;
      const value = record[playerId];
      if (value === undefined) return false;
      return condition.minCost === undefined || value >= condition.minCost;
    }
    case "character-koed-this-turn": {
      const playerId = resolveStaticPlayer(context, condition.player);
      return (
        context.state.characterKoedOnTurn?.[playerId] === context.state.turn
      );
    }
  }
}

export function evalStaticValue(
  expr: StaticValueExpr,
  context: StaticEvalContext,
  hooks: StaticEvalHooks,
): number {
  switch (expr.kind) {
    case "const":
      return expr.value;
    case "expr":
      return evalStaticNum(expr.expr, context, hooks);
    case "when":
      return evalStaticCondition(expr.condition, context, hooks)
        ? evalStaticNum(expr.then, context, hooks)
        : expr.else !== undefined
          ? evalStaticNum(expr.else, context, hooks)
          : 0;
  }
}

export function evalStaticSetBase(
  expr: StaticSetBaseExpr,
  context: StaticEvalContext,
  hooks: StaticEvalHooks,
): number | undefined {
  return evalStaticCondition(expr.when, context, hooks)
    ? evalStaticNum(expr.value, context, hooks)
    : undefined;
}
