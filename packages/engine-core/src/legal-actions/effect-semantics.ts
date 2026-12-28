import {
  cards as defaultCardDatabase,
  type CardDatabase,
} from "@one-piece-sim/cards";
import {
  GRANTABLE_KEYWORDS,
  PAYOFF_KINDS,
  RESTRICTION_TAGS,
  type ActionSemantics,
  type EffectDuration,
  type EffectOption,
  type ExtendedActionCost,
  type GrantableKeyword,
  type PayoffKind,
  type PlayerId,
  type RestrictionTag,
  type SemanticDestination,
} from "@one-piece-sim/protocol";
import {
  getCounterEventProgram,
  getEventMainProgram,
  getTriggerMechanicProgram,
} from "../card-mechanics.js";
import { legacyTriggerSemantics } from "../mechanics/index.js";
import { parseGiftOption } from "../mechanic-choices.js";
import {
  conditionMatches,
  selectCards,
  stepIsPriceOnly,
} from "../mechanic-conditions.js";
import {
  SOURCE_BINDING,
  battleParticipant,
  effectSelectsNothing,
  findCardZone,
  opponentOf,
  parseOrderOption,
  parseOrderSplit,
  resolvePlayer,
  type CardSelector,
  type MechanicCondition,
  type MechanicContext,
  type MechanicEffect,
  type MechanicProgram,
  type MoveDestination,
  type PlayerRef,
} from "../mechanics.js";
import { hiddenPickPosition } from "../effect-option-list.js";
import { hasKeyword } from "../board.js";
import { currentPower } from "../queries.js";
import type { CardInstance, GameState, PendingEffect } from "../model.js";

interface MutableSemantics {
  sourceInstanceId: string | undefined;
  targetInstanceId: string | undefined;
  incomingCardNumber: string | undefined;
  payoffs: Set<PayoffKind>;
  keywords: Set<GrantableKeyword>;
  grantsAttackActive: true | undefined;
  powerDelta: number | undefined;
  setsBasePower: true | undefined;
  costDelta: number | undefined;
  duration: EffectDuration | undefined;
  rampsActive: number;
  rampsRested: number;
  donGiftCount: number;
  donGiftActive: true | undefined;
  cost: ExtendedActionCost;
  deniesOpponentDon: number;
  dealsLifeDamage: number;
  destination: SemanticDestination | undefined;
  restrictions: Set<RestrictionTag>;
  replacementPolarity: 1 | -1 | undefined;
  counterProtectsTarget: 1 | -1 | undefined;
  extraTurn: true | undefined;
  redirectsAttack: true | undefined;
  playsRested: true | undefined;
  inert: true | undefined;
}

function emptySemantics(): MutableSemantics {
  return {
    sourceInstanceId: undefined,
    targetInstanceId: undefined,
    incomingCardNumber: undefined,
    payoffs: new Set(),
    keywords: new Set(),
    grantsAttackActive: undefined,
    powerDelta: undefined,
    setsBasePower: undefined,
    costDelta: undefined,
    duration: undefined,
    rampsActive: 0,
    rampsRested: 0,
    donGiftCount: 0,
    donGiftActive: undefined,
    cost: {},
    deniesOpponentDon: 0,
    dealsLifeDamage: 0,
    destination: undefined,
    restrictions: new Set(),
    replacementPolarity: undefined,
    counterProtectsTarget: undefined,
    extraTurn: undefined,
    redirectsAttack: undefined,
    playsRested: undefined,
    inert: undefined,
  };
}

function addCost(
  cost: ExtendedActionCost,
  field: keyof ExtendedActionCost,
  amount: number,
): void {
  if (amount <= 0) return;
  cost[field] = (cost[field] ?? 0) + amount;
}

function mergeDuration(
  left: EffectDuration | undefined,
  right: EffectDuration | undefined,
): EffectDuration | undefined {
  if (!left) return right;
  if (!right) return left;
  const rank: Record<EffectDuration, number> = {
    battle: 1,
    turn: 2,
    "multi-turn": 3,
    permanent: 4,
  };
  return rank[right] > rank[left] ? right : left;
}

function durationFromTurns(expiresAfterTurns: number): EffectDuration {
  return expiresAfterTurns <= 0 ? "turn" : "multi-turn";
}

function finalizeSemantics(acc: MutableSemantics): ActionSemantics | undefined {
  const payoff = PAYOFF_KINDS.filter((kind) => acc.payoffs.has(kind));
  const keywords = GRANTABLE_KEYWORDS.filter((kw) => acc.keywords.has(kw));
  const restrictions = RESTRICTION_TAGS.filter((tag) =>
    acc.restrictions.has(tag),
  );
  const hasCost = Object.values(acc.cost).some(
    (value) => value !== undefined && value > 0,
  );
  const out: ActionSemantics = {
    ...(acc.sourceInstanceId ? { sourceInstanceId: acc.sourceInstanceId } : {}),
    ...(acc.targetInstanceId ? { targetInstanceId: acc.targetInstanceId } : {}),
    ...(acc.incomingCardNumber
      ? { incomingCardNumber: acc.incomingCardNumber }
      : {}),
    ...(payoff.length > 0 ? { payoff } : {}),
    ...(keywords.length > 0 ? { keywords } : {}),
    ...(acc.grantsAttackActive ? { grantsAttackActive: true } : {}),
    ...(acc.powerDelta !== undefined && acc.powerDelta !== 0
      ? { powerDelta: acc.powerDelta }
      : {}),
    ...(acc.setsBasePower ? { setsBasePower: true } : {}),
    ...(acc.costDelta !== undefined && acc.costDelta !== 0
      ? { costDelta: acc.costDelta }
      : {}),
    ...(acc.duration ? { duration: acc.duration } : {}),
    ...(acc.rampsActive + acc.rampsRested > 0
      ? { ramps: { active: acc.rampsActive, rested: acc.rampsRested } }
      : {}),
    ...(acc.donGiftCount > 0
      ? {
          donGift: {
            count: acc.donGiftCount,
            ...(acc.donGiftActive ? { active: true as const } : {}),
          },
        }
      : {}),
    ...(hasCost ? { cost: acc.cost } : {}),
    ...(acc.deniesOpponentDon > 0
      ? { deniesOpponentDon: acc.deniesOpponentDon }
      : {}),
    ...(acc.dealsLifeDamage > 0
      ? { dealsLifeDamage: acc.dealsLifeDamage }
      : {}),
    ...(acc.destination ? { destination: acc.destination } : {}),
    ...(restrictions.length > 0 ? { restrictions } : {}),
    ...(acc.replacementPolarity !== undefined
      ? { replacementPolarity: acc.replacementPolarity }
      : {}),
    ...(acc.counterProtectsTarget !== undefined
      ? { counterProtectsTarget: acc.counterProtectsTarget }
      : {}),
    ...(acc.extraTurn ? { extraTurn: true } : {}),
    ...(acc.redirectsAttack ? { redirectsAttack: true } : {}),
    ...(acc.playsRested ? { playsRested: true } : {}),
    ...(acc.inert ? { inert: true } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Only return an instanceId when it corresponds to an observable card token in
 * `observe(state, viewer)` (`my-leader`, `my-hand`, `my-board`, `my-stage`,
 * `op-leader`, `op-board`, `op-stage`). Hidden cards and virtual IDs return undefined.
 */
export function visibleTokenInstanceId(
  state: GameState,
  viewer: PlayerId,
  instanceId: string | undefined,
): string | undefined {
  if (!instanceId) return undefined;
  if (instanceId === "p1-leader" || instanceId === "p2-leader") {
    return instanceId;
  }
  for (const pid of ["p1", "p2"] as const) {
    const player = state.players[pid];
    if (player.board.some((card) => card.instanceId === instanceId)) {
      return instanceId;
    }
    if (player.stage?.instanceId === instanceId) return instanceId;
  }
  if (state.players[viewer].hand.some((c) => c.instanceId === instanceId)) {
    return instanceId;
  }
  return undefined;
}

function visibleKnownCardNumber(
  state: GameState,
  viewer: PlayerId,
  instanceId: string | undefined,
): string | undefined {
  if (!instanceId || hiddenPickPosition(state, instanceId)) return undefined;
  for (const pid of ["p1", "p2"] as const) {
    const player = state.players[pid];
    if (instanceId === `${pid}-leader`) return player.leaderCardNumber;
    for (const card of player.board) {
      if (card.instanceId === instanceId) return card.cardNumber;
    }
    if (player.stage?.instanceId === instanceId) return player.stage.cardNumber;
    for (const card of player.trash) {
      if (card.instanceId === instanceId) return card.cardNumber;
    }
    for (const card of player.life) {
      if (card.faceUp === true && card.instanceId === instanceId) {
        return card.cardNumber;
      }
    }
    if (pid === viewer) {
      for (const card of player.hand) {
        if (card.instanceId === instanceId) return card.cardNumber;
      }
    }
  }
  return undefined;
}

function isKeywordGrantRedundant(
  state: GameState,
  instanceId: string,
  keyword: GrantableKeyword,
  expiresAfterTurns: number | undefined,
  db: CardDatabase,
): boolean {
  const thisTurnExpiry = (expiresAfterTurns ?? 0) <= 0;
  for (const pid of ["p1", "p2"] as const) {
    const isOwnTurnExpiry = thisTurnExpiry && pid === state.turnPlayerId;
    if (instanceId === `${pid}-leader`) {
      if (keyword === "Rush" || keyword === "Rush: Character") return true;
      if (hasKeyword(state, pid, instanceId, keyword, db)) return true;
      if (isOwnTurnExpiry) {
        if (keyword === "Blocker") return true;
        const pl = state.players[pid];
        if (
          pl.leaderRested ||
          (pl.leaderCannotAttackUntilTurn ?? -1) >= state.turn
        ) {
          return true;
        }
      }
      return false;
    }
    const card = state.players[pid].board.find(
      (candidate) => candidate.instanceId === instanceId,
    );
    if (!card) continue;
    if (hasKeyword(state, pid, instanceId, keyword, db)) return true;
    const lockedOrRestedThisTurn =
      isOwnTurnExpiry &&
      (card.rested || (card.cannotAttackUntilTurn ?? -1) >= state.turn);
    if (keyword === "Rush") {
      return (card.playedTurn ?? 0) < state.turn || lockedOrRestedThisTurn;
    }
    if (keyword === "Rush: Character") {
      return (
        (card.playedTurn ?? 0) < state.turn ||
        hasKeyword(state, pid, instanceId, "Rush", db) ||
        lockedOrRestedThisTurn
      );
    }
    if (isOwnTurnExpiry && keyword === "Blocker") {
      return true;
    }
    // Remaining keywords are [Banish], [Unblockable], and [Double Attack]: a [This Turn]
    // grant on a Character that cannot currently attack is inert.
    if (isOwnTurnExpiry) {
      if (lockedOrRestedThisTurn) return true;
      const sick =
        (card.playedTurn ?? 0) >= state.turn &&
        !hasKeyword(state, pid, instanceId, "Rush", db) &&
        !hasKeyword(state, pid, instanceId, "Rush: Character", db);
      if (sick && state.players[pid].activeDon.length === 0) return true;
    }
    return false;
  }
  return false;
}

function fieldPowerOf(
  state: GameState,
  instanceId: string | undefined,
  db: CardDatabase,
): number | undefined {
  if (!instanceId) return undefined;
  for (const pid of ["p1", "p2"] as const) {
    if (
      instanceId === `${pid}-leader` ||
      state.players[pid].board.some((card) => card.instanceId === instanceId)
    ) {
      return currentPower(
        state,
        pid,
        instanceId,
        state.turnPlayerId === pid,
        db,
      );
    }
  }
  return undefined;
}

function givenDonOf(state: GameState, instanceId: string | undefined): number {
  if (!instanceId) return 0;
  for (const pid of ["p1", "p2"] as const) {
    if (instanceId === `${pid}-leader`) {
      return state.players[pid].leaderAttachedDon.length;
    }
    const card = state.players[pid].board.find(
      (candidate) => candidate.instanceId === instanceId,
    );
    if (card) return card.attachedDon?.length ?? 0;
  }
  return 0;
}

function relativeSide(
  viewer: PlayerId,
  controller: PlayerId,
  ref: PlayerRef | "owner",
): "self" | "opponent" | "owner" {
  if (ref === "owner") return "owner";
  const resolved = ref === "self" ? controller : opponentOf(controller);
  return resolved === viewer ? "self" : "opponent";
}

function toDestination(
  viewer: PlayerId,
  controller: PlayerId,
  to: MoveDestination,
  faceUp?: boolean,
): SemanticDestination {
  return {
    zone: to.zone,
    player: relativeSide(viewer, controller, to.player),
    ...(to.position === "top" || to.position === "bottom"
      ? { position: to.position }
      : {}),
    ...(faceUp !== undefined ? { faceUp } : {}),
  };
}

function selectorIsPublicToViewer(
  viewer: PlayerId,
  controller: PlayerId,
  player: PlayerRef | "either",
  selector: Omit<CardSelector, "player">,
  bindings: Readonly<Record<string, readonly string[]>>,
): boolean {
  if (
    (selector.binding !== undefined && !(selector.binding in bindings)) ||
    (selector.excludeBinding !== undefined &&
      !(selector.excludeBinding in bindings)) ||
    (selector.sameNameAsBinding !== undefined &&
      !(selector.sameNameAsBinding in bindings)) ||
    (selector.differentColorFromBinding !== undefined &&
      !(selector.differentColorFromBinding in bindings))
  ) {
    return false;
  }
  const zones =
    typeof selector.zone === "string" ? [selector.zone] : selector.zone;
  for (const zone of zones) {
    if (zone === "deck") return false;
    if (zone === "life" && selector.faceUp !== true) return false;
    if (zone === "hand") {
      const checksOpponentHand =
        player === "either" ||
        (player === "self" ? controller : opponentOf(controller)) !== viewer;
      if (checksOpponentHand) {
        const hasFilter = Object.keys(selector).some(
          (key) => key !== "zone" && key !== "limit",
        );
        if (hasFilter) return false;
      }
    }
  }
  return true;
}

/**
 * Guard condition evaluation so live branch pruning never inspects hidden zones
 * (`deck`, face-down `life`, or filtered opponent `hand`) that `observe()` withholds.
 */
function conditionIsPublicToViewer(
  state: GameState,
  viewer: PlayerId,
  context: MechanicContext,
  condition: MechanicCondition,
  bindings: Readonly<Record<string, readonly string[]>>,
): boolean {
  switch (condition.kind) {
    case "any-of":
    case "all-of":
      return condition.conditions.every((child) =>
        conditionIsPublicToViewer(state, viewer, context, child, bindings),
      );
    case "deck-top-cost": {
      const owner = resolvePlayer(context, condition.player);
      const top = state.players[owner].deck[0];
      const known =
        owner === viewer
          ? state.players[viewer].knownOwnDeckTop
          : state.players[viewer].knownOpponentDeckTop;
      return top !== undefined && known?.instanceId === top.instanceId;
    }
    case "selector-count":
    case "selector-cost-total":
      return selectorIsPublicToViewer(
        viewer,
        context.sourcePlayerId,
        condition.player,
        condition.selector,
        bindings,
      );
    default:
      return true;
  }
}

function recordTargetFromBinding(
  acc: MutableSemantics,
  state: GameState,
  viewer: PlayerId,
  binding: string,
  bindings: Readonly<Record<string, readonly string[]>>,
): string | undefined {
  const first = bindings[binding]?.[0];
  const visible = visibleTokenInstanceId(state, viewer, first);
  if (visible && binding !== SOURCE_BINDING) {
    acc.targetInstanceId ??= visible;
  }
  return visible;
}

function recordSelfPaymentStep(
  acc: MutableSemantics,
  context: MechanicContext,
  step: MechanicEffect,
): boolean {
  if (step.kind === "return-don" && step.player === "self") {
    addCost(acc.cost, "returnsDon", step.count);
    return true;
  }
  if (step.kind === "rest-don" && step.player === "self") {
    addCost(acc.cost, "restsDon", step.count);
    return true;
  }
  if (step.kind === "trash-top" && step.player === "self") {
    addCost(acc.cost, "millsDeck", step.count);
    return true;
  }
  if (!stepIsPriceOnly(context, step)) return false;
  if (step.kind === "rest") {
    addCost(acc.cost, "restsCards", 1);
    return true;
  }
  if (step.kind === "move") {
    if (step.to.zone === "hand") addCost(acc.cost, "bouncesOwn", 1);
    else if (step.to.zone === "trash") addCost(acc.cost, "bouncesOwn", 1);
    else if (step.to.zone === "deck") addCost(acc.cost, "bouncesOwn", 1);
    return true;
  }
  if (step.kind === "choose" || step.kind === "select") {
    const count =
      step.kind === "choose"
        ? Math.max(1, step.min)
        : typeof step.count === "number"
          ? step.count
          : 1;
    const zone =
      typeof step.selector.zone === "string"
        ? step.selector.zone
        : step.selector.zone[0];
    if (zone === "hand" && step.effect.kind === "move") {
      addCost(acc.cost, "trashesFromHand", count);
      return true;
    }
    if (zone === "life") {
      addCost(acc.cost, "takesOrTrashesLife", count);
      return true;
    }
    if (step.effect.kind === "rest") {
      addCost(acc.cost, "restsCards", count);
      return true;
    }
    if (step.effect.kind === "move") {
      addCost(acc.cost, "bouncesOwn", count);
      return true;
    }
  }
  return true;
}

function addPowerDelta(acc: MutableSemantics, delta: number): void {
  if (!Number.isFinite(delta) || delta === 0) return;
  acc.powerDelta = (acc.powerDelta ?? 0) + delta;
}

function addCostDelta(acc: MutableSemantics, delta: number): void {
  if (!Number.isFinite(delta) || delta === 0) return;
  acc.costDelta = (acc.costDelta ?? 0) + delta;
}

function isAccInert(acc: MutableSemantics): boolean {
  return acc.inert === true;
}

function collectEffectSemantics(
  acc: MutableSemantics,
  state: GameState,
  viewer: PlayerId,
  context: MechanicContext,
  effect: MechanicEffect,
  bindings: Record<string, string[]>,
  db: CardDatabase,
  depth = 0,
): void {
  if (depth > 16) return;
  const controller = context.sourcePlayerId;
  const isSelf = (player: PlayerRef) =>
    resolvePlayer(context, player) === viewer;

  switch (effect.kind) {
    case "sequence": {
      for (const [idx, step] of effect.effects.entries()) {
        const hasLaterSteps = idx < effect.effects.length - 1;
        if (hasLaterSteps && recordSelfPaymentStep(acc, context, step)) {
          continue;
        }
        if (
          idx === 0 &&
          hasLaterSteps &&
          step.kind === "choose" &&
          step.selector.player === "self" &&
          step.selector.zone === "hand" &&
          step.effect.kind === "move" &&
          step.effect.to.zone === "trash" &&
          step.effect.binding === step.bind
        ) {
          addCost(acc.cost, "trashesFromHand", Math.max(1, step.min));
          continue;
        }
        collectEffectSemantics(
          acc,
          state,
          viewer,
          context,
          step,
          bindings,
          db,
          depth + 1,
        );
      }
      return;
    }
    case "if": {
      if (
        conditionIsPublicToViewer(
          state,
          viewer,
          context,
          effect.condition,
          bindings,
        )
      ) {
        const taken = conditionMatches(
          state,
          context,
          effect.condition,
          bindings,
          db,
        )
          ? effect.then
          : effect.else;
        if (taken) {
          collectEffectSemantics(
            acc,
            state,
            viewer,
            context,
            taken,
            bindings,
            db,
            depth + 1,
          );
        }
        return;
      }
      collectEffectSemantics(
        acc,
        state,
        viewer,
        context,
        effect.then,
        bindings,
        db,
        depth + 1,
      );
      if (effect.else) {
        collectEffectSemantics(
          acc,
          state,
          viewer,
          context,
          effect.else,
          bindings,
          db,
          depth + 1,
        );
      }
      return;
    }
    case "optional":
      collectEffectSemantics(
        acc,
        state,
        viewer,
        context,
        effect.effect,
        bindings,
        db,
        depth + 1,
      );
      return;
    case "choice": {
      const wasInert = acc.inert;
      let sawBranch = false;
      let anyLiveBranch = false;
      for (const branch of effect.branches) {
        if (!branch.effect) continue;
        sawBranch = true;
        acc.inert = undefined;
        collectEffectSemantics(
          acc,
          state,
          viewer,
          context,
          branch.effect,
          bindings,
          db,
          depth + 1,
        );
        if (!isAccInert(acc)) anyLiveBranch = true;
      }
      acc.inert = wasInert ?? (!sawBranch || anyLiveBranch ? undefined : true);
      return;
    }
    case "choose":
    case "select": {
      let nextBindings = bindings;
      if (!(effect.bind in bindings)) {
        if (
          selectorIsPublicToViewer(
            viewer,
            controller,
            effect.selector.player,
            effect.selector,
            bindings,
          )
        ) {
          const candidates = selectCards(
            state,
            context,
            effect.selector,
            bindings,
            db,
          );
          if (candidates.length === 1) {
            nextBindings = {
              ...bindings,
              [effect.bind]: [candidates[0]!.instanceId],
            };
          }
        }
      }
      if (
        effect.kind === "choose" &&
        effect.selector.player === "self" &&
        effect.selector.zone === "hand" &&
        effect.effect.kind === "sequence" &&
        effect.effect.effects[0]?.kind === "move" &&
        effect.effect.effects[0].binding === effect.bind &&
        effect.effect.effects[0].to.zone === "trash" &&
        effect.effect.effects.length > 1
      ) {
        addCost(acc.cost, "trashesFromHand", Math.max(1, effect.min));
        for (const step of effect.effect.effects.slice(1)) {
          collectEffectSemantics(
            acc,
            state,
            viewer,
            context,
            step,
            nextBindings,
            db,
            depth + 1,
          );
        }
        return;
      }
      collectEffectSemantics(
        acc,
        state,
        viewer,
        context,
        effect.effect,
        nextBindings,
        db,
        depth + 1,
      );
      return;
    }
    case "bind-battle-target": {
      const participant = battleParticipant(
        state,
        resolvePlayer(context, effect.player),
      );
      const nextBindings = participant
        ? { ...bindings, [effect.bind]: [participant.instanceId] }
        : bindings;
      collectEffectSemantics(
        acc,
        state,
        viewer,
        context,
        effect.effect,
        nextBindings,
        db,
        depth + 1,
      );
      return;
    }
    case "pick-from-hand":
      collectEffectSemantics(
        acc,
        state,
        viewer,
        context,
        effect.effect,
        bindings,
        db,
        depth + 1,
      );
      return;
    case "return-don-choice":
      if (effect.player === "self") {
        addCost(acc.cost, "returnsDon", Math.max(1, effect.min));
      } else {
        acc.deniesOpponentDon += Math.max(1, effect.min);
      }
      collectEffectSemantics(
        acc,
        state,
        viewer,
        context,
        effect.effect,
        bindings,
        db,
        depth + 1,
      );
      return;
    case "look-at":
    case "reveal":
    case "reveal-deck-top":
      acc.payoffs.add("search");
      return;
    case "order-to-bottom":
      acc.payoffs.add("search");
      acc.destination ??= toDestination(viewer, controller, effect.to);
      return;
    case "shuffle-deck":
    case "remember-target":
    case "spend-once-per-turn":
      return;
    case "draw":
      acc.payoffs.add("draw");
      return;
    case "play":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("play");
      if (effect.rested) acc.playsRested = true;
      return;
    case "knock-out":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("knock-out");
      return;
    case "rest":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("rest");
      return;
    case "rest-opponent-cards":
      acc.payoffs.add("rest");
      if (effect.donOnly) acc.deniesOpponentDon += effect.count;
      return;
    case "update":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      if (effect.rested === false) acc.payoffs.add("set-active");
      else if (effect.rested === true) acc.payoffs.add("rest");
      else acc.payoffs.add("other");
      return;
    case "move": {
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add(
        effect.to.zone === "hand"
          ? "to-hand"
          : effect.to.zone === "life"
            ? "to-life"
            : effect.to.zone === "deck"
              ? "to-deck"
              : effect.to.zone === "trash"
                ? "trash"
                : "other",
      );
      acc.destination ??= toDestination(
        viewer,
        controller,
        effect.to,
        effect.faceUp,
      );
      return;
    }
    case "deck-top-to-life-at-end-of-turn":
      acc.payoffs.add("to-life");
      acc.destination ??= {
        zone: "life",
        player: isSelf(effect.player) ? "self" : "opponent",
        position: "top",
      };
      return;
    case "trash-top":
    case "trash-hand-down-to":
      acc.payoffs.add("trash");
      return;
    case "trash-life-down-to":
      acc.payoffs.add("trash");
      if (!isSelf(effect.player)) {
        const oppLife =
          state.players[resolvePlayer(context, effect.player)].life.length;
        acc.dealsLifeDamage += Math.max(1, oppLife - effect.size);
      }
      return;
    case "modify-power": {
      const target = recordTargetFromBinding(
        acc,
        state,
        viewer,
        effect.binding,
        bindings,
      );
      acc.payoffs.add("power");
      let amount = effect.amount;
      if (effect.perGivenDonOf !== undefined) {
        const ref = bindings[effect.perGivenDonOf]?.[0];
        amount *= givenDonOf(state, ref);
      } else if (effect.perCards !== undefined) {
        const count = bindings[effect.perCards.binding]?.length ?? 1;
        amount = effect.amount * Math.floor(count / effect.perCards.each);
      } else if (effect.perCostOf !== undefined) {
        const ref = bindings[effect.perCostOf]?.[0];
        const num = visibleKnownCardNumber(state, viewer, ref);
        const printed = num ? (db.get(num)?.cost ?? 0) : 0;
        amount *= printed;
      }
      addPowerDelta(acc, amount);
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      if (!target && effect.binding === SOURCE_BINDING) {
        acc.targetInstanceId ??= visibleTokenInstanceId(
          state,
          viewer,
          context.source.instanceId,
        );
      }
      return;
    }
    case "battle-power": {
      acc.payoffs.add("power");
      const participant = battleParticipant(
        state,
        resolvePlayer(context, effect.player),
      );
      if (participant) {
        acc.targetInstanceId ??= visibleTokenInstanceId(
          state,
          viewer,
          participant.instanceId,
        );
      }
      const mult =
        effect.perCard !== undefined
          ? (bindings[effect.perCard]?.length ?? 1)
          : 1;
      addPowerDelta(acc, effect.amount * mult);
      acc.duration = mergeDuration(acc.duration, "battle");
      return;
    }
    case "set-leader-base-power": {
      acc.payoffs.add("power");
      acc.setsBasePower = true;
      const pid = resolvePlayer(context, effect.player);
      const leaderId = `${pid}-leader`;
      acc.targetInstanceId ??= leaderId;
      const cur = fieldPowerOf(state, leaderId, db);
      addPowerDelta(acc, cur !== undefined ? effect.value - cur : effect.value);
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      return;
    }
    case "set-base-power": {
      const target = recordTargetFromBinding(
        acc,
        state,
        viewer,
        effect.binding,
        bindings,
      );
      acc.payoffs.add("power");
      acc.setsBasePower = true;
      const cur = fieldPowerOf(state, target, db);
      addPowerDelta(acc, cur !== undefined ? effect.value - cur : effect.value);
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      return;
    }
    case "copy-power": {
      const fromId = bindings[effect.from]?.[0];
      const toId = recordTargetFromBinding(
        acc,
        state,
        viewer,
        effect.to,
        bindings,
      );
      acc.payoffs.add("power");
      if (effect.base) acc.setsBasePower = true;
      const fromPower = fieldPowerOf(state, fromId, db);
      const toPower = fieldPowerOf(state, toId, db);
      if (fromPower !== undefined && toPower !== undefined) {
        addPowerDelta(acc, fromPower - toPower);
      }
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      return;
    }
    case "swap-base-power":
      recordTargetFromBinding(acc, state, viewer, effect.first, bindings);
      acc.payoffs.add("power");
      acc.setsBasePower = true;
      acc.duration = mergeDuration(
        acc.duration,
        effect.scope === "battle" ? "battle" : "turn",
      );
      return;
    case "modify-cost":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("cost");
      addCostDelta(acc, effect.amount);
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      return;
    case "discount-next-play":
      acc.payoffs.add("cost");
      addCostDelta(acc, -effect.amount);
      acc.duration = mergeDuration(acc.duration, "turn");
      return;
    case "grant-keyword": {
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("keyword");
      acc.keywords.add(effect.keyword);
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      if (effect.binding in bindings) {
        const bound = bindings[effect.binding] ?? [];
        if (
          bound.length === 0 ||
          bound.every((id) =>
            isKeywordGrantRedundant(
              state,
              id,
              effect.keyword,
              effect.expiresAfterTurns,
              db,
            ),
          )
        ) {
          acc.inert = true;
        }
      }
      return;
    }
    case "grant-attack-active": {
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("keyword");
      acc.grantsAttackActive = true;
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      if (
        effect.binding in bindings &&
        (bindings[effect.binding] ?? []).length === 0
      ) {
        acc.inert = true;
      }
      return;
    }
    case "grant-attribute":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("keyword");
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      return;
    case "add-don":
      acc.payoffs.add("don");
      if (isSelf(effect.player)) {
        if (effect.rested) acc.rampsRested += effect.count;
        else acc.rampsActive += effect.count;
      }
      return;
    case "activate-don":
    case "activate-don-at-end-of-turn":
      acc.payoffs.add("don");
      if (isSelf(effect.player)) acc.rampsActive += effect.count;
      return;
    case "add-don-at-end-of-turn":
      acc.payoffs.add("don");
      if (isSelf(effect.player)) acc.rampsRested += effect.count;
      return;
    case "equalize-don-at-end-of-turn":
      acc.payoffs.add("don");
      return;
    case "attach-don": {
      acc.payoffs.add("don");
      if (effect.target === "leader") {
        acc.targetInstanceId ??= `${resolvePlayer(context, effect.player)}-leader`;
      } else {
        recordTargetFromBinding(
          acc,
          state,
          viewer,
          effect.target.binding,
          bindings,
        );
      }
      if (isSelf(effect.player)) {
        acc.donGiftCount += effect.count;
        if (effect.from === "active") acc.donGiftActive = true;
        if (effect.from === "cost-area") acc.deniesOpponentDon += effect.count;
      }
      return;
    }
    case "give-rested-don":
      acc.payoffs.add("don");
      if (isSelf(effect.player)) {
        acc.donGiftCount += effect.count;
        if (effect.from === "active") acc.donGiftActive = true;
      }
      return;
    case "hold-don-from-refresh":
    case "rest-don-at-next-main":
      if (!isSelf(effect.player)) {
        acc.payoffs.add("restrict");
        acc.deniesOpponentDon += effect.count;
      } else {
        addCost(acc.cost, "restsDon", effect.count);
      }
      return;
    case "return-don":
    case "return-given-don":
      if (!isSelf(effect.player)) {
        acc.payoffs.add("restrict");
        acc.deniesOpponentDon += effect.count;
      } else {
        addCost(acc.cost, "returnsDon", effect.count);
      }
      return;
    case "rest-don":
      if (!isSelf(effect.player)) {
        acc.payoffs.add("restrict");
        acc.deniesOpponentDon += effect.count;
      } else {
        addCost(acc.cost, "restsDon", effect.count);
      }
      return;
    case "restrict":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("restrict");
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      if (
        effect.restriction === "cannot-attack" ||
        effect.restriction === "attack-taxed"
      ) {
        acc.restrictions.add("cannot-attack");
      } else if (effect.restriction === "cannot-rest") {
        acc.restrictions.add("cannot-rest");
      } else if (effect.restriction === "cannot-refresh") {
        acc.restrictions.add("cannot-refresh");
      } else if (effect.restriction === "cannot-block") {
        acc.restrictions.add("cannot-block");
      } else {
        acc.restrictions.add("ko-immune");
      }
      return;
    case "restrict-player":
      acc.payoffs.add("restrict");
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      if (effect.restriction === "on-play-negated") {
        acc.restrictions.add("negate");
      } else if (
        effect.restriction === "leader-cannot-attack-characters" ||
        effect.restriction === "cannot-attack-leaders"
      ) {
        acc.restrictions.add("cannot-attack");
      } else {
        acc.restrictions.add("player-lock");
      }
      return;
    case "negate":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("restrict");
      acc.restrictions.add("negate");
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      return;
    case "disable-blockers":
      acc.payoffs.add("restrict");
      acc.restrictions.add("cannot-block");
      acc.duration = mergeDuration(acc.duration, "battle");
      return;
    case "install-replacement":
      acc.payoffs.add("other");
      acc.restrictions.add("ko-immune");
      acc.duration = mergeDuration(
        acc.duration,
        durationFromTurns(effect.expiresAfterTurns),
      );
      return;
    case "deal-damage":
      acc.payoffs.add("other");
      if (!isSelf(effect.player)) acc.dealsLifeDamage += 1;
      else addCost(acc.cost, "takesOrTrashesLife", 1);
      return;
    case "redirect-attack":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      acc.payoffs.add("other");
      acc.redirectsAttack = true;
      acc.duration = mergeDuration(acc.duration, "battle");
      return;
    case "extra-turn":
      acc.payoffs.add("other");
      acc.extraTurn = true;
      return;
    case "at-end-of-turn":
      recordTargetFromBinding(acc, state, viewer, effect.binding, bindings);
      if (effect.action === "set-active") acc.payoffs.add("set-active");
      else acc.payoffs.add("to-deck");
      return;
    case "at-end-of-turn-effect":
      collectEffectSemantics(
        acc,
        state,
        viewer,
        context,
        effect.effect,
        bindings,
        db,
        depth + 1,
      );
      return;
    case "activate-event": {
      const targetId = bindings[effect.binding]?.[0];
      const num = visibleKnownCardNumber(state, viewer, targetId);
      acc.payoffs.add("other");
      if (num) {
        const sub =
          state.phase === "counter" && !effect.mainOnly
            ? getCounterEventProgram(num)?.program
            : getEventMainProgram(num)?.program;
        if (sub) {
          collectEffectSemantics(
            acc,
            state,
            viewer,
            context,
            sub.effect,
            bindings,
            db,
            depth + 1,
          );
        }
      }
      return;
    }
    case "activate-trigger": {
      const targetId = bindings[effect.binding]?.[0];
      const num = visibleKnownCardNumber(state, viewer, targetId);
      acc.payoffs.add("other");
      if (num) {
        const sub = getTriggerMechanicProgram(num);
        if (sub) {
          collectEffectSemantics(
            acc,
            state,
            viewer,
            context,
            sub.effect,
            bindings,
            db,
            depth + 1,
          );
        }
      }
      return;
    }
    default: {
      const exhaustive: never = effect;
      return exhaustive;
    }
  }
}

export function playCardSemantics(
  postPlayState: GameState,
  viewer: PlayerId,
  instance: CardInstance,
  livePrograms: readonly MechanicProgram[],
  inert: boolean,
  db: CardDatabase = defaultCardDatabase,
): ActionSemantics | undefined {
  const acc = emptySemantics();
  if (inert) {
    acc.inert = true;
    return finalizeSemantics(acc);
  }
  const ctx: MechanicContext = { sourcePlayerId: viewer, source: instance };
  const bindings: Record<string, string[]> = {
    [SOURCE_BINDING]: [instance.instanceId],
  };
  for (const program of livePrograms) {
    collectEffectSemantics(
      acc,
      postPlayState,
      viewer,
      ctx,
      program.effect,
      bindings,
      db,
    );
  }
  return finalizeSemantics(acc);
}

export function activationSemantics(
  state: GameState,
  viewer: PlayerId,
  source: CardInstance,
  program: MechanicProgram | undefined,
  extra: {
    inert?: boolean;
    cost?: ExtendedActionCost;
    ramps?: { active: number; rested: number };
    donGift?: { count: number; active?: true };
    targetInstanceId?: string;
  } = {},
  db: CardDatabase = defaultCardDatabase,
): ActionSemantics | undefined {
  const acc = emptySemantics();
  acc.sourceInstanceId = visibleTokenInstanceId(
    state,
    viewer,
    source.instanceId,
  );
  if (extra.targetInstanceId) {
    acc.targetInstanceId = visibleTokenInstanceId(
      state,
      viewer,
      extra.targetInstanceId,
    );
  }
  if (extra.inert) acc.inert = true;
  if (extra.cost) {
    for (const [k, v] of Object.entries(extra.cost) as [
      keyof ExtendedActionCost,
      number | undefined,
    ][]) {
      if (v) addCost(acc.cost, k, v);
    }
  }
  if (program) {
    const ctx: MechanicContext = { sourcePlayerId: viewer, source };
    const bindings: Record<string, string[]> = {
      [SOURCE_BINDING]: [source.instanceId],
    };
    collectEffectSemantics(
      acc,
      state,
      viewer,
      ctx,
      program.effect,
      bindings,
      db,
    );
  }
  if (extra.ramps) {
    acc.rampsActive = Math.max(acc.rampsActive, extra.ramps.active);
    acc.rampsRested = Math.max(acc.rampsRested, extra.ramps.rested);
    acc.payoffs.add("don");
  }
  if (extra.donGift) {
    acc.donGiftCount = Math.max(acc.donGiftCount, extra.donGift.count);
    if (extra.donGift.active) acc.donGiftActive = true;
    acc.payoffs.add("don");
  }
  return finalizeSemantics(acc);
}

export function counterSemantics(
  state: GameState,
  viewer: PlayerId,
  counterPower: number,
  explicitTargetInstanceId?: string,
): ActionSemantics | undefined {
  const attacked = state.activeAttack?.targetInstanceId;
  const target = explicitTargetInstanceId ?? attacked;
  const protects = !explicitTargetInstanceId || target === attacked;
  const acc = emptySemantics();
  acc.targetInstanceId = visibleTokenInstanceId(state, viewer, target);
  acc.counterProtectsTarget = protects ? 1 : -1;
  acc.payoffs.add("power");
  addPowerDelta(acc, counterPower);
  acc.duration = "battle";
  if (!protects) acc.inert = true;
  return finalizeSemantics(acc);
}

export function counterEventSemantics(
  state: GameState,
  viewer: PlayerId,
  eventCard: CardInstance,
  forecastPower: number | undefined,
  db: CardDatabase = defaultCardDatabase,
): ActionSemantics | undefined {
  const acc = emptySemantics();
  acc.sourceInstanceId = visibleTokenInstanceId(
    state,
    viewer,
    eventCard.instanceId,
  );
  acc.targetInstanceId = visibleTokenInstanceId(
    state,
    viewer,
    state.activeAttack?.targetInstanceId,
  );
  acc.counterProtectsTarget = 1;
  acc.duration = "battle";
  if (forecastPower !== undefined && forecastPower > 0) {
    acc.payoffs.add("power");
    addPowerDelta(acc, forecastPower);
  }
  const entry = getCounterEventProgram(eventCard.cardNumber);
  if (entry) {
    if (entry.donMinus) addCost(acc.cost, "returnsDon", entry.donMinus);
    if (entry.trashFromHand) {
      addCost(acc.cost, "trashesFromHand", entry.trashFromHand);
    }
    if (entry.program) {
      const beforePower = acc.powerDelta;
      collectEffectSemantics(
        acc,
        state,
        viewer,
        { sourcePlayerId: viewer, source: eventCard },
        entry.program.effect,
        { [SOURCE_BINDING]: [eventCard.instanceId] },
        db,
      );
      if (forecastPower !== undefined) {
        acc.powerDelta = beforePower;
      }
    }
  }
  return finalizeSemantics(acc);
}

export function blockSemantics(
  state: GameState,
  viewer: PlayerId,
): ActionSemantics | undefined {
  const acc = emptySemantics();
  acc.targetInstanceId = visibleTokenInstanceId(
    state,
    viewer,
    state.activeAttack?.attackerInstanceId,
  );
  acc.redirectsAttack = true;
  acc.duration = "battle";
  return finalizeSemantics(acc);
}

export function triggerSemantics(
  state: GameState,
  viewer: PlayerId,
  card: CardInstance,
  optionId: string,
  targetInstanceId: string | undefined,
  selectsNothing: boolean,
  db: CardDatabase = defaultCardDatabase,
): ActionSemantics | undefined {
  const acc = emptySemantics();
  if (optionId === "skip") {
    acc.payoffs.add("to-hand");
    acc.destination = { zone: "hand", player: "self" };
    return finalizeSemantics(acc);
  }
  if (targetInstanceId) {
    acc.targetInstanceId = visibleTokenInstanceId(
      state,
      viewer,
      targetInstanceId,
    );
  }
  if (selectsNothing) acc.inert = true;
  const program = getTriggerMechanicProgram(card.cardNumber);
  if (program) {
    collectEffectSemantics(
      acc,
      state,
      viewer,
      { sourcePlayerId: viewer, source: card, viaTrigger: true },
      program.effect,
      { [SOURCE_BINDING]: [card.instanceId] },
      db,
    );
    return finalizeSemantics(acc);
  }
  const legacy = legacyTriggerSemantics(card.cardNumber, optionId);
  if (legacy) {
    for (const pk of legacy.payoff ?? []) acc.payoffs.add(pk);
    if (legacy.powerDelta !== undefined) addPowerDelta(acc, legacy.powerDelta);
    if (legacy.duration) acc.duration = legacy.duration;
    if (legacy.destination) acc.destination = legacy.destination;
    if (legacy.cost?.trashesFromHand) {
      addCost(acc.cost, "trashesFromHand", legacy.cost.trashesFromHand);
    }
    if (legacy.ramps) {
      acc.rampsActive += legacy.ramps.active;
      acc.rampsRested += legacy.ramps.rested;
    }
  }
  return finalizeSemantics(acc);
}

function cloneBindings(
  bindings: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(bindings)) out[k] = [...v];
  return out;
}

function threatenedTargetFromReplacementChoice(
  state: GameState,
  viewer: PlayerId,
  optionId: string,
  branches: readonly { id: string; effect?: MechanicEffect }[],
  bindings: Readonly<Record<string, readonly string[]>>,
): string | undefined {
  if (optionId.startsWith("replace:")) {
    const protectorId = optionId.slice("replace:".length);
    for (const [key, ids] of Object.entries(bindings)) {
      if (key.endsWith(`-replace-${protectorId}-threatened`)) {
        const found = visibleTokenInstanceId(state, viewer, ids[0]);
        if (found) return found;
      }
    }
  }
  for (const branch of branches) {
    if (branch.id.startsWith("replace:")) continue;
    const parts = branch.id.split(":");
    if (parts.length >= 2) {
      const found = visibleTokenInstanceId(state, viewer, parts[1]);
      if (found) return found;
    }
  }
  for (const [key, ids] of Object.entries(bindings)) {
    if (key.endsWith("-threatened")) {
      const found = visibleTokenInstanceId(state, viewer, ids[0]);
      if (found) return found;
    }
  }
  return undefined;
}

export function pendingOptionSemantics(
  state: GameState,
  viewer: PlayerId,
  pendingEffect: PendingEffect,
  optionId: string,
  option: EffectOption,
  db: CardDatabase = defaultCardDatabase,
): ActionSemantics | undefined {
  const acc = emptySemantics();
  acc.sourceInstanceId = visibleTokenInstanceId(
    state,
    viewer,
    pendingEffect.sourceInstanceId,
  );

  if (pendingEffect.kind === "mechanic-choice") {
    const choice = pendingEffect.choice;
    const ctx = choice.execution.context;
    const bindings = cloneBindings(choice.execution.bindings);

    switch (choice.kind) {
      case "choice": {
        const branch = choice.branches.find((b) => b.id === optionId);
        const isReplacementPrompt = choice.branches.some((b) =>
          b.id.startsWith("replace:"),
        );
        if (isReplacementPrompt) {
          acc.replacementPolarity = optionId.startsWith("replace:") ? 1 : -1;
          acc.targetInstanceId = threatenedTargetFromReplacementChoice(
            state,
            viewer,
            optionId,
            choice.branches,
            bindings,
          );
        }
        if (branch?.effect) {
          collectEffectSemantics(
            acc,
            state,
            viewer,
            ctx,
            branch.effect,
            bindings,
            db,
          );
          if (
            !isReplacementPrompt &&
            effectSelectsNothing(state, ctx, branch.effect, bindings, db)
          ) {
            acc.inert = true;
          }
        } else {
          acc.inert = true;
        }
        return finalizeSemantics(acc);
      }
      case "optional": {
        if (optionId === "skip") return undefined;
        collectEffectSemantics(
          acc,
          state,
          viewer,
          ctx,
          choice.effect,
          bindings,
          db,
        );
        if (effectSelectsNothing(state, ctx, choice.effect, bindings, db)) {
          acc.inert = true;
        }
        return finalizeSemantics(acc);
      }
      case "cards": {
        if (optionId === "done" || option.kind === "skip") {
          if (choice.selected.length > 0) {
            bindings[choice.bind] = [...choice.selected];
            acc.targetInstanceId = visibleTokenInstanceId(
              state,
              viewer,
              choice.selected[0],
            );
            collectEffectSemantics(
              acc,
              state,
              viewer,
              ctx,
              choice.effect,
              bindings,
              db,
            );
            return finalizeSemantics(acc);
          }
          return undefined;
        }
        const pickedId =
          option.kind === "card" ? option.card.instanceId : optionId;
        bindings[choice.bind] = [...choice.selected, pickedId];
        acc.targetInstanceId = visibleTokenInstanceId(state, viewer, pickedId);
        collectEffectSemantics(
          acc,
          state,
          viewer,
          ctx,
          choice.effect,
          bindings,
          db,
        );
        return finalizeSemantics(acc);
      }
      case "area-replacement": {
        acc.payoffs.add("trash");
        acc.payoffs.add("play");
        acc.destination = { zone: "trash", player: "self" };
        acc.incomingCardNumber = choice.card.cardNumber;
        if (choice.rested) acc.playsRested = true;
        return finalizeSemantics(acc);
      }
      case "order-to-bottom": {
        acc.payoffs.add("search");
        const count = choice.instanceIds.length;
        const order = parseOrderOption(optionId, count) ?? [];
        const split = choice.alternate
          ? (parseOrderSplit(optionId, count) ?? count)
          : count;
        const activeDest =
          choice.alternate && split === 0 ? choice.alternate : choice.to;
        acc.destination = toDestination(viewer, ctx.sourcePlayerId, activeDest);
        const firstId =
          order.length > 0 ? choice.instanceIds[order[0]!] : undefined;
        const firstNum = visibleKnownCardNumber(state, viewer, firstId);
        if (firstNum) acc.incomingCardNumber = firstNum;
        return finalizeSemantics(acc);
      }
      case "give-rested-don": {
        if (optionId === "skip") return undefined;
        const parsed = parseGiftOption(state, choice, optionId);
        acc.payoffs.add("don");
        acc.donGiftCount = parsed?.count ?? choice.count;
        if (choice.from === "active") acc.donGiftActive = true;
        acc.targetInstanceId = visibleTokenInstanceId(
          state,
          viewer,
          parsed?.recipient ?? optionId,
        );
        return finalizeSemantics(acc);
      }
      case "rest-opponent-cards": {
        if (optionId === "skip") return undefined;
        acc.payoffs.add("rest");
        if (optionId === "don") {
          acc.deniesOpponentDon = 1;
        } else {
          acc.targetInstanceId = visibleTokenInstanceId(
            state,
            viewer,
            optionId,
          );
        }
        return finalizeSemantics(acc);
      }
      case "return-don-choice": {
        const count =
          option.kind === "don-return-count" ? option.count : choice.min;
        if (resolvePlayer(ctx, choice.player) === viewer) {
          addCost(acc.cost, "returnsDon", count);
        } else {
          acc.deniesOpponentDon += count;
        }
        collectEffectSemantics(
          acc,
          state,
          viewer,
          ctx,
          choice.effect,
          bindings,
          db,
        );
        return finalizeSemantics(acc);
      }
      case "blind-hand-pick": {
        collectEffectSemantics(
          acc,
          state,
          viewer,
          ctx,
          choice.effect,
          bindings,
          db,
        );
        return finalizeSemantics(acc);
      }
      case "order-reactions": {
        const reactionId = optionId.startsWith("reaction:")
          ? optionId.slice("reaction:".length)
          : optionId;
        const reaction = choice.reactions.find(
          (r) => r.context.source.instanceId === reactionId,
        );
        if (reaction) {
          acc.targetInstanceId = visibleTokenInstanceId(
            state,
            viewer,
            reaction.context.source.instanceId,
          );
          if ("program" in reaction) {
            collectEffectSemantics(
              acc,
              state,
              viewer,
              reaction.context,
              reaction.program.effect,
              cloneBindings(
                reaction.bindings ?? {
                  [SOURCE_BINDING]: [reaction.context.source.instanceId],
                },
              ),
              db,
            );
          }
        }
        return finalizeSemantics(acc);
      }
      default: {
        const exhaustive: never = choice;
        return exhaustive;
      }
    }
  }

  // Legacy non-DSL PendingEffect variants.
  if (option.kind === "skip" || optionId === "skip") {
    if (
      pendingEffect.kind === "damage-replacement" ||
      pendingEffect.kind === "battle-ko-replacement" ||
      pendingEffect.kind === "replacement-choice"
    ) {
      acc.replacementPolarity = -1;
      if ("targetInstanceId" in pendingEffect) {
        acc.targetInstanceId = visibleTokenInstanceId(
          state,
          viewer,
          pendingEffect.targetInstanceId,
        );
      } else {
        acc.dealsLifeDamage = 1;
        acc.targetInstanceId = `${pendingEffect.playerId}-leader`;
      }
      return finalizeSemantics(acc);
    }
    return undefined;
  }

  const sideOf = (pid: PlayerId): "self" | "opponent" =>
    pid === viewer ? "self" : "opponent";

  switch (pendingEffect.kind) {
    case "return-don":
      addCost(acc.cost, "returnsDon", 1);
      break;
    case "character-area-replacement":
      acc.payoffs.add("trash");
      acc.payoffs.add("play");
      acc.destination = { zone: "trash", player: "self" };
      acc.incomingCardNumber = pendingEffect.card.cardNumber;
      if (pendingEffect.rested) acc.playsRested = true;
      break;
    case "st35-attack-cost":
      addCost(acc.cost, "millsDeck", 2);
      acc.payoffs.add("other");
      break;
    case "reduce-cost":
      acc.payoffs.add("cost");
      addCostDelta(acc, -pendingEffect.amount);
      acc.duration =
        pendingEffect.expiresAtTurn > state.turn ? "multi-turn" : "turn";
      break;
    case "p105-life-cost":
      addCost(acc.cost, "takesOrTrashesLife", 1);
      acc.payoffs.add("to-hand");
      acc.destination = { zone: "hand", player: "self" };
      break;
    case "add-top-deck-to-life":
      acc.payoffs.add("to-life");
      acc.destination = { zone: "life", player: "self", position: "top" };
      break;
    case "ko-character":
      acc.payoffs.add("knock-out");
      break;
    case "rest-character":
      acc.payoffs.add("rest");
      if (pendingEffect.afterRest === "give-three-don-to-leader") {
        acc.payoffs.add("don");
        acc.donGiftCount = 3;
      } else if (pendingEffect.afterRest === "schedule-active-don") {
        acc.payoffs.add("don");
        acc.rampsActive = 1;
      }
      break;
    case "draw-trash":
    case "navy-discard":
    case "hand-trash-replacement":
    case "opponent-discard":
    case "st34-discard":
      acc.payoffs.add("trash");
      acc.destination = {
        zone: "trash",
        player: sideOf(pendingEffect.playerId),
      };
      if (pendingEffect.kind === "hand-trash-replacement") {
        acc.replacementPolarity = 1;
        addCost(acc.cost, "trashesFromHand", 1);
      }
      break;
    case "kinemon-cost":
      if (optionId === "don") addCost(acc.cost, "restsDon", 1);
      else addCost(acc.cost, "restsCards", 1);
      acc.payoffs.add("cost");
      addCostDelta(acc, -1);
      acc.duration = "turn";
      break;
    case "prevent-rest":
      acc.payoffs.add("restrict");
      acc.restrictions.add("cannot-rest");
      acc.duration =
        pendingEffect.expiresAtTurn > state.turn ? "multi-turn" : "turn";
      break;
    case "prevent-attack":
      acc.payoffs.add("restrict");
      acc.restrictions.add("cannot-attack");
      acc.duration =
        pendingEffect.expiresAtTurn > state.turn ? "multi-turn" : "turn";
      break;
    case "search-top-five":
    case "navy-search":
      acc.payoffs.add("to-hand");
      acc.destination = {
        zone: "hand",
        player: sideOf(pendingEffect.playerId),
      };
      break;
    case "free-play":
      acc.payoffs.add("play");
      if (pendingEffect.returnDon) {
        addCost(acc.cost, "returnsDon", pendingEffect.returnDon);
      }
      break;
    case "free-play-rested":
      acc.payoffs.add("play");
      acc.playsRested = true;
      break;
    case "slave-arrow-cost":
      if (pendingEffect.step === "cost") {
        addCost(acc.cost, "bouncesOwn", 1);
        acc.destination = { zone: "hand", player: "self" };
      }
      acc.payoffs.add("power");
      addPowerDelta(acc, pendingEffect.power);
      acc.duration = "battle";
      break;
    case "replacement-choice":
      acc.replacementPolarity = 1;
      acc.targetInstanceId = visibleTokenInstanceId(
        state,
        viewer,
        pendingEffect.targetInstanceId,
      );
      break;
    case "battle-ko-replacement":
      acc.replacementPolarity = 1;
      acc.targetInstanceId = visibleTokenInstanceId(
        state,
        viewer,
        pendingEffect.targetInstanceId,
      );
      break;
    case "damage-replacement":
      acc.replacementPolarity = 1;
      addCost(acc.cost, "bouncesOwn", 1);
      acc.targetInstanceId = `${pendingEffect.playerId}-leader`;
      break;
    case "bottom-deck-character":
      acc.payoffs.add("to-deck");
      acc.destination = {
        zone: "deck",
        player: "owner",
        position: "bottom",
      };
      break;
    case "reduce-power": {
      acc.payoffs.add("power");
      const delta = pendingEffect.applyAllAtOnce
        ? pendingEffect.amount * pendingEffect.remaining
        : pendingEffect.amount;
      addPowerDelta(acc, delta);
      acc.duration =
        pendingEffect.expiresAtTurn > state.turn ? "multi-turn" : "turn";
      break;
    }
    case "give-rested-don":
      acc.payoffs.add("don");
      acc.donGiftCount = pendingEffect.maxCount;
      if (pendingEffect.from === "active") acc.donGiftActive = true;
      break;
    case "return-own-for-free-play":
      addCost(acc.cost, "bouncesOwn", 1);
      acc.payoffs.add("to-hand");
      acc.payoffs.add("play");
      acc.destination = { zone: "hand", player: "self" };
      break;
    case "grant-prisoner-blocker":
      acc.payoffs.add("keyword");
      acc.keywords.add("Blocker");
      acc.duration = "turn";
      break;
    case "bad-manners-counter":
      addCost(acc.cost, "trashesFromHand", 1);
      acc.payoffs.add("power");
      addPowerDelta(acc, 3000);
      acc.duration = "battle";
      acc.targetInstanceId = visibleTokenInstanceId(
        state,
        viewer,
        state.activeAttack?.targetInstanceId,
      );
      break;
    case "discard-for-life":
      addCost(acc.cost, "trashesFromHand", 1);
      acc.payoffs.add("to-life");
      acc.destination = { zone: "trash", player: "self" };
      break;
    case "discard-supernova-draw-two":
      addCost(acc.cost, "trashesFromHand", 1);
      acc.payoffs.add("draw");
      acc.destination = { zone: "trash", player: "self" };
      break;
    case "bege-life-swap":
      if (pendingEffect.stage === "take-life") {
        addCost(acc.cost, "takesOrTrashesLife", 1);
        acc.payoffs.add("to-hand");
        acc.destination = {
          zone: "hand",
          player: "self",
          ...(optionId === "top" || optionId === "bottom"
            ? { position: optionId }
            : {}),
        };
      } else {
        acc.payoffs.add("to-life");
        acc.destination = {
          zone: "life",
          player: "self",
          position: "top",
          faceUp: true,
        };
      }
      break;
    case "move-character-to-life": {
      const pos = optionId.startsWith("top:")
        ? ("top" as const)
        : optionId.startsWith("bottom:")
          ? ("bottom" as const)
          : undefined;
      const targetOwner =
        option.kind === "card"
          ? findCardZone(state, option.card.instanceId)?.playerId
          : undefined;
      acc.payoffs.add("to-life");
      acc.destination = {
        zone: "life",
        player: targetOwner ? sideOf(targetOwner) : "owner",
        ...(pos ? { position: pos } : {}),
        faceUp: true,
      };
      break;
    }
    case "trash-opponent-life":
      acc.payoffs.add("trash");
      acc.dealsLifeDamage = 1;
      acc.destination = { zone: "trash", player: "opponent" };
      break;
    case "kid-leader-end-turn":
      acc.payoffs.add("set-active");
      acc.payoffs.add("keyword");
      acc.keywords.add("Blocker");
      acc.duration = "multi-turn";
      break;
    case "borsalino-end-turn":
      addCost(acc.cost, "returnsDon", 2);
      acc.payoffs.add("set-active");
      acc.payoffs.add("keyword");
      acc.keywords.add("Blocker");
      acc.duration = "multi-turn";
      break;
    case "st34-guess-cost":
      acc.payoffs.add("other");
      break;
    case "set-base-power-zero": {
      acc.payoffs.add("power");
      acc.setsBasePower = true;
      const picked = option.kind === "card" ? option.card.instanceId : optionId;
      const cur = fieldPowerOf(state, picked, db);
      addPowerDelta(acc, cur !== undefined ? -cur : -5000);
      acc.duration =
        pendingEffect.expiresAtTurn > state.turn ? "multi-turn" : "turn";
      break;
    }
    case "st34-power-boost":
      acc.payoffs.add("power");
      addPowerDelta(acc, pendingEffect.amount);
      acc.duration =
        pendingEffect.expiresAtTurn > state.turn ? "multi-turn" : "turn";
      break;
    case "st34-don-minus-ko":
      addCost(acc.cost, "returnsDon", 1);
      if (option.kind === "card") acc.payoffs.add("knock-out");
      else acc.inert = true;
      break;
    case "katakuri-leader":
      addCost(acc.cost, "returnsDon", 1);
      acc.payoffs.add("power");
      addPowerDelta(acc, 1000);
      acc.duration = "battle";
      acc.targetInstanceId = `${pendingEffect.playerId}-leader`;
      break;
    case "nami-leader":
      addCost(acc.cost, "trashesFromHand", 1);
      acc.payoffs.add("power");
      addPowerDelta(acc, 2000);
      acc.duration = "battle";
      acc.targetInstanceId = `${pendingEffect.playerId}-leader`;
      break;
    default: {
      const exhaustive: never = pendingEffect;
      return exhaustive;
    }
  }
  return finalizeSemantics(acc);
}
