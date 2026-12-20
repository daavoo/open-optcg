import {
  cards as defaultCardDatabase,
  clauseParts,
  clauseText,
  cardAttributes,
  hasCardType,
  type CardDatabase,
} from "@one-piece-sim/cards";
import type { PlayerId, PublicEvent } from "@one-piece-sim/protocol";
import {
  dispatchMechanicInvocations,
  getMechanicSignalInvocations,
  onceKeyOf,
  orderSimultaneous,
  getOnEndOfYourTurnMechanicProgram,
  getOnStartOfYourTurnMechanicProgram,
  getOnKoMechanicProgram,
  isClauseOpeningOptional,
  optionalClauseMarker,
  getOnPlayMechanicProgram,
  getTriggerMechanicProgram,
} from "./card-mechanics.js";
import {
  EFFECT_RESOLVERS,
  type EffectResolver,
} from "./resolve-effect/index.js";
import { parseGiftOption } from "./mechanic-choices.js";
import {
  describeMoveDestination,
  executeMechanicProgram,
  getMechanicChoiceOptions,
  parseOrderOption,
  parseOrderSplit,
  type MechanicEffect,
  type MechanicInvocation,
  type MechanicPendingChoice,
  type MechanicProgram,
} from "./mechanics.js";
import {
  forgetOncePerTurnUses,
  type CardInstance,
  type GameState,
  type PendingEffect,
} from "./model.js";
import {} from "./removal.js";
import { orderSummary } from "./offered-action.js";
import { damageReplacementOption } from "./damage-replacement.js";
import {
  charactersArriveRested,
  effectsNegated,
  isRemovalImmune,
  isRestImmune,
  onPlayEffectsNegated,
} from "./static-abilities.js";
import {
  activeDonOwner,
  DON_POOL_ACTIVE,
  DON_POOL_RESTED,
  donPoolSize,
  donReturnPools,
  fieldDonCount,
} from "./don.js";
import { effectiveCost } from "./queries.js";
import { noOnPlay, runOnPlayHandler } from "./on-play-handlers.js";
export {
  onPlayHandlerCards,
  hasOnPlayHandler,
  runOnPlayHandler,
} from "./on-play-handlers.js";

export interface OnPlayResult {
  pending: PendingEffect | null;
  events: PublicEvent[];
}

export function placeCharacter(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  rested = false,
  db: CardDatabase = defaultCardDatabase,
): OnPlayResult {
  const player = state.players[playerId];
  rested = rested || charactersArriveRested(state, playerId, db);
  if (player.board.length >= 5) {
    return {
      pending: {
        kind: "character-area-replacement",
        playerId,
        sourceCardNumber: card.cardNumber,
        sourceInstanceId: card.instanceId,
        eligibleInstanceIds: player.board.map(
          (character) => character.instanceId,
        ),
        card,
        rested,
      },
      events: [],
    };
  }
  forgetOncePerTurnUses(state, card.instanceId);
  player.board.push({
    ...card,
    rested,
    playedTurn: state.turn,
    attachedDon: [],
    powerModifiers: [],
  });
  const onPlay = createOnPlayEffect(state, playerId, card, db);
  return {
    pending: onPlay.pending,
    events: [
      {
        type: "card-played",
        playerId,
        cardInstanceId: card.instanceId,
        cardNumber: card.cardNumber,
      },
      ...onPlay.events,
    ],
  };
}

function optionalEffectSummary(
  cardNumber: string,
  optional: MechanicEffect | undefined,
  db: CardDatabase,
): string {
  const card = `${db.require(cardNumber).name} [${cardNumber}]`;
  if (onceKeyOf(optional) !== undefined)
    return `Apply ${card}'s optional effect`;
  const marker = optionalClauseMarker(cardNumber);
  if (optional && !isClauseOpeningOptional(cardNumber, optional)) {
    const clause = marker === undefined ? card : `${card} ${marker}`;
    return `Continue ${clause}: ${describeOptionalStep(optional) ?? "apply the next step"}`;
  }
  if (marker === undefined) return `Apply ${card}'s optional effect`;
  const clause = clauseText(cardNumber, marker);
  if (clause) return `Activate ${card}: ${clause}`;
  const cost = clauseParts(cardNumber, marker)?.cost;
  return cost
    ? `Activate ${card} ${marker}: ${cost}`
    : `Activate ${card} ${marker}`;
}

function describeOptionalStep(effect: MechanicEffect): string | undefined {
  if (effect.kind !== "select" || effect.count !== 1) return undefined;
  const { selector, effect: inner } = effect;
  if (inner.kind !== "move" || inner.binding !== effect.bind) return undefined;
  const filtered = Object.keys(selector).some(
    (key) => key !== "player" && key !== "zone" && key !== "position",
  );
  if (
    filtered ||
    (selector.zone !== "deck" && selector.zone !== "life") ||
    (selector.position !== "top" && selector.position !== "bottom") ||
    (selector.player !== "self" && selector.player !== "opponent")
  ) {
    return undefined;
  }
  const whose = selector.player === "self" ? "your" : "their";
  const pile = selector.zone === "life" ? "Life cards" : "deck";
  const taken = `the ${selector.position} card of ${whose} ${pile}`;
  return inner.to.zone === "trash"
    ? `trash ${taken}`
    : `add ${taken} to ${describeMoveDestination(inner.to)}`;
}

export function mechanicPendingEffect(
  invocation: MechanicInvocation,
  choice: MechanicPendingChoice,
  continuations: MechanicInvocation[],
  endOfTurn = false,
  // Controller who clicked [Activate: Main]; distinct from playerId because a later step can prompt the opponent.
  activatedBy?: PlayerId,
): PendingEffect {
  return {
    kind: "mechanic-choice",
    playerId:
      (choice.kind === "cards" ||
      choice.kind === "choice" ||
      choice.kind === "optional" ||
      choice.kind === "order-to-bottom"
        ? choice.chooserPlayerId
        : undefined) ?? invocation.context.sourcePlayerId,
    sourceCardNumber: invocation.context.source.cardNumber,
    sourceInstanceId: invocation.context.source.instanceId,
    choice,
    ...(continuations.length > 0 ? { continuations } : {}),
    ...(endOfTurn ? { endOfTurn: true as const } : {}),
    ...(activatedBy ? { activatedBy } : {}),
  };
}

export const leaderInstanceId = (playerId: PlayerId): string =>
  `${playerId}-leader`;
export const opponentOf = (playerId: PlayerId): PlayerId =>
  playerId === "p1" ? "p2" : "p1";

export const isSlash = (cardNumber: string, db: CardDatabase): boolean =>
  cardAttributes(db.require(cardNumber)).includes("Slash");

export const effectSource = (effect: {
  sourceCardNumber: string;
  sourceInstanceId: string;
}): CardInstance => ({
  instanceId: effect.sourceInstanceId,
  cardNumber: effect.sourceCardNumber,
});

export function drawCards(
  state: GameState,
  playerId: PlayerId,
  count: number,
  sourceCardNumber?: string,
): PublicEvent[] {
  const player = state.players[playerId];
  let drawn = 0;
  while (drawn < count) {
    const card = player.deck.shift();
    if (!card) break;
    player.hand.push(card);
    drawn += 1;
  }
  return drawn > 0
    ? [
        {
          type: "cards-drawn",
          playerId,
          count: drawn,
          ...(sourceCardNumber ? { sourceCardNumber } : {}),
        },
      ]
    : [];
}

export function applyPowerModifier(
  state: GameState,
  playerId: PlayerId,
  targetInstanceId: string,
  amount: number,
  expiresAtTurn: number,
  source?: CardInstance,
): void {
  const modifier = {
    amount,
    expiresAtTurn,
    ...(source
      ? {
          sourceCardNumber: source.cardNumber,
          sourceInstanceId: source.instanceId,
        }
      : {}),
  };
  const player = state.players[playerId];
  if (targetInstanceId === leaderInstanceId(playerId)) {
    player.leaderPowerModifiers.push(modifier);
    return;
  }
  const target = player.board.find(
    (card) => card.instanceId === targetInstanceId,
  );
  if (!target) throw new Error(`MISSING_POWER_TARGET: ${targetInstanceId}`);
  target.powerModifiers ??= [];
  target.powerModifiers.push(modifier);
}

export function fieldStrawHatCount(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase,
): number {
  const player = state.players[playerId];
  return (
    (hasCardType(player.leaderCardNumber, "Straw Hat Crew") ? 1 : 0) +
    player.board.filter((card) =>
      db.require(card.cardNumber).types.includes("Straw Hat Crew"),
    ).length +
    (player.stage &&
    db.require(player.stage.cardNumber).types.includes("Straw Hat Crew")
      ? 1
      : 0)
  );
}

export function searchTopFive(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  excludeName: string | undefined,
  db: CardDatabase,
): PendingEffect {
  const player = state.players[playerId];
  const revealed = player.deck.splice(0, 5);
  return {
    kind: "search-top-five",
    playerId,
    sourceCardNumber: source.cardNumber,
    sourceInstanceId: source.instanceId,
    revealed,
    eligibleInstanceIds: revealed
      .filter((card) => {
        const definition = db.require(card.cardNumber);
        return (
          definition.types.includes("Straw Hat Crew") &&
          definition.name !== excludeName
        );
      })
      .map((card) => card.instanceId),
  };
}

export function searchBigMomTopThree(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  db: CardDatabase,
): PendingEffect {
  const player = state.players[playerId];
  const revealed = player.deck.splice(0, 3);
  return {
    kind: "search-top-five",
    playerId,
    sourceCardNumber: source.cardNumber,
    sourceInstanceId: source.instanceId,
    revealed,
    eligibleInstanceIds: revealed
      .filter((card) =>
        db.require(card.cardNumber).types.includes("Big Mom Pirates"),
      )
      .map((card) => card.instanceId),
  };
}

export function searchImpelDownTopThree(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  db: CardDatabase,
): PendingEffect {
  const player = state.players[playerId];
  const revealed = player.deck.splice(0, 3);
  return {
    kind: "search-top-five",
    playerId,
    sourceCardNumber: source.cardNumber,
    sourceInstanceId: source.instanceId,
    revealed,
    eligibleInstanceIds: revealed
      .filter((card) =>
        db.require(card.cardNumber).types.includes("Impel Down"),
      )
      .map((card) => card.instanceId),
  };
}

export function createSupernovaSearch(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  charactersOnly: boolean,
  db: CardDatabase = defaultCardDatabase,
): Extract<PendingEffect, { kind: "search-top-five" }> {
  const player = state.players[playerId];
  const revealed = player.deck.splice(0, 5);
  return {
    kind: "search-top-five",
    playerId,
    sourceCardNumber: source.cardNumber,
    sourceInstanceId: source.instanceId,
    revealed,
    eligibleInstanceIds: revealed
      .filter((card) => {
        const definition = db.require(card.cardNumber);
        return (
          definition.types.includes("Supernovas") &&
          (!charactersOnly || definition.category === "character") &&
          (source.cardNumber !== "OP10-111" ||
            definition.name !== "Monkey.D.Luffy")
        );
      })
      .map((card) => card.instanceId),
  };
}

export function createPuddingSearch(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  db: CardDatabase = defaultCardDatabase,
): PendingEffect {
  const revealed = state.players[playerId].deck.splice(0, 4);
  return {
    kind: "search-top-five",
    playerId,
    sourceCardNumber: source.cardNumber,
    sourceInstanceId: source.instanceId,
    revealed,
    eligibleInstanceIds: revealed
      .filter((card) => {
        const definition = db.require(card.cardNumber);
        return definition.name === "Sanji" || definition.category === "event";
      })
      .map((card) => card.instanceId),
  };
}

export function createEnelSearch(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
): PendingEffect {
  const revealed = state.players[playerId].deck.splice(0, 5);
  return {
    kind: "search-top-five",
    playerId,
    sourceCardNumber: source.cardNumber,
    sourceInstanceId: source.instanceId,
    revealed,
    eligibleInstanceIds: revealed.map((card) => card.instanceId),
    thenTrash: 1,
  };
}

export function createOnKoEffect(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  resumePlayerId: PlayerId,
  db: CardDatabase = defaultCardDatabase,
): PendingEffect | null {
  const player = state.players[playerId];
  if (source.cardNumber === "ST34-001") {
    const eligibleInstanceIds = player.hand
      .filter((card) => {
        const definition = db.require(card.cardNumber);
        return (
          definition.category === "character" &&
          (definition.power ?? 99_999) <= 8000
        );
      })
      .map((card) => card.instanceId);
    return eligibleInstanceIds.length > 0
      ? {
          kind: "free-play",
          playerId,
          sourceCardNumber: source.cardNumber,
          sourceInstanceId: source.instanceId,
          eligibleInstanceIds,
          resumePhase: "main",
          resumePlayerId,
        }
      : null;
  }
  if (
    source.cardNumber === "P-090" &&
    fieldDonCount(state, playerId) > 0 &&
    state.turnPlayerId !== playerId
  ) {
    const opponentDon = fieldDonCount(state, opponentOf(playerId));
    const eligibleInstanceIds = player.hand
      .filter((card) => {
        const definition = db.require(card.cardNumber);
        return (
          definition.category === "character" &&
          definition.types.includes("Big Mom Pirates") &&
          (definition.cost ?? 99) <= opponentDon
        );
      })
      .map((card) => card.instanceId);
    return eligibleInstanceIds.length > 0
      ? {
          kind: "free-play",
          playerId,
          sourceCardNumber: source.cardNumber,
          sourceInstanceId: source.instanceId,
          eligibleInstanceIds,
          returnDon: 1,
          resumePhase: "main",
          resumePlayerId,
        }
      : null;
  }
  if (source.cardNumber === "ST33-002") {
    const eligibleInstanceIds = player.hand
      .filter((card) => {
        const definition = db.require(card.cardNumber);
        return (
          definition.category === "character" &&
          definition.colors?.includes("Blue") === true &&
          definition.types.includes("Navy") &&
          (definition.cost ?? 99) <= 4
        );
      })
      .map((card) => card.instanceId);
    return eligibleInstanceIds.length > 0
      ? {
          kind: "free-play",
          playerId,
          sourceCardNumber: source.cardNumber,
          sourceInstanceId: source.instanceId,
          eligibleInstanceIds,
          resumePhase: "main",
          resumePlayerId,
        }
      : null;
  }
  if (
    source.cardNumber === "ST36-001" &&
    player.hand.length > 0 &&
    player.deck.length > 0
  ) {
    return {
      kind: "discard-for-life",
      playerId,
      sourceCardNumber: source.cardNumber,
      sourceInstanceId: source.instanceId,
      eligibleInstanceIds: player.hand.map((card) => card.instanceId),
      resumePhase: "main",
      resumePlayerId,
    };
  }
  if (
    source.cardNumber === "OP10-109" &&
    state.players[opponentOf(playerId)].life.length > 0
  ) {
    return {
      kind: "trash-opponent-life",
      playerId,
      targetPlayerId: opponentOf(playerId),
      sourceCardNumber: source.cardNumber,
      sourceInstanceId: source.instanceId,
      resumePhase: "main",
      resumePlayerId,
    };
  }
  if (
    source.cardNumber === "OP12-113" &&
    hasCardType(player.leaderCardNumber, "Supernovas")
  ) {
    const eligibleInstanceIds = player.hand
      .filter((card) => {
        const definition = db.require(card.cardNumber);
        return (
          definition.category === "character" &&
          definition.types.includes("Supernovas") &&
          (definition.cost ?? 99) <= 4
        );
      })
      .map((card) => card.instanceId);
    return eligibleInstanceIds.length > 0
      ? {
          kind: "free-play-rested",
          playerId,
          sourceCardNumber: source.cardNumber,
          sourceInstanceId: source.instanceId,
          eligibleInstanceIds,
          resumePhase: "main",
          resumePlayerId,
        }
      : null;
  }
  return null;
}

export function createOnKoResult(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  resumePlayerId: PlayerId,
  db: CardDatabase = defaultCardDatabase,
  cause: "battle" | "effect" = "effect",
): OnPlayResult {
  const negated = effectsNegated(state, source.instanceId);
  // K.O. paths splice without emitting card-moved, so synthesize it here; includeOnKo stays off to avoid dispatching [On K.O.] twice.
  const removalWatchers = getMechanicSignalInvocations(
    state,
    [
      {
        kind: "card-moved",
        card: source,
        ownerId: playerId,
        from: "board",
        to: "trash",
        ko: true,
      },
    ],
    false,
  );
  const mechanicProgram = negated
    ? undefined
    : getOnKoMechanicProgram(source.cardNumber, cause);
  if (mechanicProgram) {
    const dispatched = dispatchMechanicInvocations(
      state,
      orderSimultaneous(state, [
        {
          context: { sourcePlayerId: playerId, source },
          program: mechanicProgram,
        },
        ...removalWatchers,
      ]),
      db,
    );
    return {
      pending:
        dispatched.pending && dispatched.invocation
          ? mechanicPendingEffect(
              dispatched.invocation,
              dispatched.pending,
              dispatched.continuations,
            )
          : null,
      events: dispatched.events,
    };
  }
  const legacy = negated
    ? null
    : createOnKoEffect(state, playerId, source, resumePlayerId, db);
  if (legacy || removalWatchers.length === 0) {
    return { pending: legacy, events: [] };
  }
  const dispatched = dispatchMechanicInvocations(state, removalWatchers, db);
  return {
    pending:
      dispatched.pending && dispatched.invocation
        ? mechanicPendingEffect(
            dispatched.invocation,
            dispatched.pending,
            dispatched.continuations,
          )
        : null,
    events: dispatched.events,
  };
}

export function createOnEndOfYourTurnResult(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  db: CardDatabase = defaultCardDatabase,
): OnPlayResult {
  if (effectsNegated(state, source.instanceId)) {
    return { pending: null, events: [] };
  }
  const mechanicProgram = getOnEndOfYourTurnMechanicProgram(source.cardNumber);
  if (!mechanicProgram) return { pending: null, events: [] };
  return runEndOfTurnProgram(state, playerId, source, mechanicProgram, db);
}

export function runEndOfTurnProgram(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  mechanicProgram: MechanicProgram,
  db: CardDatabase = defaultCardDatabase,
  bindings: Record<string, string[]> = {},
): OnPlayResult {
  const invocation = {
    context: { sourcePlayerId: playerId, source },
    program: mechanicProgram,
  };
  const result = executeMechanicProgram(
    state,
    invocation.context,
    mechanicProgram,
    db,
    bindings,
  );
  const continuations = getMechanicSignalInvocations(state, result.signals);
  if (result.pending) {
    return {
      pending: mechanicPendingEffect(
        invocation,
        result.pending,
        continuations,
        true,
      ),
      events: result.events,
    };
  }
  const dispatched = dispatchMechanicInvocations(state, continuations, db);
  return {
    pending:
      dispatched.pending && dispatched.invocation
        ? mechanicPendingEffect(
            dispatched.invocation,
            dispatched.pending,
            dispatched.continuations,
          )
        : null,
    events: [...result.events, ...dispatched.events],
  };
}

export function createOnStartOfYourTurnResult(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  db: CardDatabase = defaultCardDatabase,
): OnPlayResult {
  const mechanicProgram = getOnStartOfYourTurnMechanicProgram(
    source.cardNumber,
  );
  if (!mechanicProgram) return { pending: null, events: [] };
  const invocation = {
    context: { sourcePlayerId: playerId, source },
    program: mechanicProgram,
  };
  const result = executeMechanicProgram(
    state,
    invocation.context,
    mechanicProgram,
    db,
  );
  const continuations = getMechanicSignalInvocations(state, result.signals);
  if (result.pending) {
    return {
      pending: mechanicPendingEffect(invocation, result.pending, continuations),
      events: result.events,
    };
  }
  const dispatched = dispatchMechanicInvocations(state, continuations, db);
  return {
    pending:
      dispatched.pending && dispatched.invocation
        ? mechanicPendingEffect(
            dispatched.invocation,
            dispatched.pending,
            dispatched.continuations,
          )
        : null,
    events: [...result.events, ...dispatched.events],
  };
}

export function createTriggerResult(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  db: CardDatabase = defaultCardDatabase,
  reactions: readonly MechanicInvocation[] = [],
  held: readonly MechanicInvocation[] = [],
): OnPlayResult {
  const mechanicProgram = getTriggerMechanicProgram(source.cardNumber);
  if (!mechanicProgram) return { pending: null, events: [] };
  // Ruling (OP09-081 Q&A 1): Triggers running [On Play] are negated by [On Play] negation, but "when a [Trigger] activates" watchers still fire.
  if (mechanicProgram.runsOnPlay && onPlayEffectsNegated(state, playerId, db)) {
    const dispatched = dispatchMechanicInvocations(
      state,
      [...reactions, ...held],
      db,
    );
    return {
      pending:
        dispatched.pending && dispatched.invocation
          ? mechanicPendingEffect(
              dispatched.invocation,
              dispatched.pending,
              dispatched.continuations,
            )
          : null,
      events: dispatched.events,
    };
  }
  const invocation = {
    context: { sourcePlayerId: playerId, source, viaTrigger: true as const },
    program: mechanicProgram,
  };
  const result = executeMechanicProgram(
    state,
    invocation.context,
    mechanicProgram,
    db,
  );
  const continuations = [
    ...reactions,
    ...orderSimultaneous(state, [
      ...held,
      ...getMechanicSignalInvocations(state, result.signals),
    ]),
  ];
  if (result.pending) {
    return {
      pending: mechanicPendingEffect(invocation, result.pending, continuations),
      events: result.events,
    };
  }
  const dispatched = dispatchMechanicInvocations(state, continuations, db);
  return {
    pending:
      dispatched.pending && dispatched.invocation
        ? mechanicPendingEffect(
            dispatched.invocation,
            dispatched.pending,
            dispatched.continuations,
          )
        : null,
    events: [...result.events, ...dispatched.events],
  };
}

function activeRestTargets(
  state: GameState,
  playerId: PlayerId,
  maxCost: number,
  costRead: "current" | "base",
): string[] {
  return state.players[opponentOf(playerId)].board
    .filter(
      (card) =>
        !card.rested &&
        (card.cannotRestUntilTurn ?? -1) < state.turn &&
        !isRestImmune(state, opponentOf(playerId), card) &&
        (costRead === "base"
          ? (defaultCardDatabase.require(card.cardNumber).cost ?? 0)
          : effectiveCost(state, opponentOf(playerId), card)) <= maxCost,
    )
    .map((card) => card.instanceId);
}

export function restEffect(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  maxCost: number,
  remaining = 1,
  afterRest?: "give-three-don-to-leader" | "schedule-active-don",
  costRead: "current" | "base" = "current",
): PendingEffect | null {
  const eligibleInstanceIds = activeRestTargets(
    state,
    playerId,
    maxCost,
    costRead,
  );
  return eligibleInstanceIds.length > 0
    ? {
        kind: "rest-character",
        playerId,
        targetPlayerId: opponentOf(playerId),
        sourceCardNumber: source.cardNumber,
        sourceInstanceId: source.instanceId,
        eligibleInstanceIds,
        remaining,
        ...(afterRest ? { afterRest } : {}),
      }
    : null;
}

export function triggerPerona(
  state: GameState,
  playerId: PlayerId,
): PublicEvent[] {
  const player = state.players[playerId];
  if (state.activePlayer !== playerId || player.restedDon.length === 0) {
    return [];
  }
  const perona = player.board.find(
    (card) =>
      card.cardNumber === "OP10-036" &&
      !state.oncePerTurn.includes(
        `${state.turn}:${playerId}:${card.instanceId}:perona`,
      ),
  );
  if (!perona) return [];
  player.activeDon.push(...player.restedDon.splice(0, 1));
  state.oncePerTurn.push(
    `${state.turn}:${playerId}:${perona.instanceId}:perona`,
  );
  return [];
}

export function applyAfterRest(
  state: GameState,
  playerId: PlayerId,
  afterRest: "give-three-don-to-leader" | "schedule-active-don" | undefined,
): PublicEvent[] {
  const player = state.players[playerId];
  if (afterRest === "give-three-don-to-leader") {
    const moved = player.restedDon.splice(0, 3);
    player.leaderAttachedDon.push(...moved);
    return [
      {
        type: "don-attached",
        playerId,
        targetInstanceId: leaderInstanceId(playerId),
        count: moved.length,
      },
    ];
  }
  if (afterRest === "schedule-active-don") {
    player.activateDonAtEndOfTurn += 1;
  }
  return [];
}

export function queuePendingContinuations(
  state: GameState,
  invocations: readonly MechanicInvocation[],
): void {
  if (invocations.length === 0) return;
  state.pendingContinuations = [
    ...(state.pendingContinuations ?? []),
    ...invocations,
  ];
}

export function releaseDamageReactions(state: GameState): void {
  const held = state.pendingDamageReactions;
  if (!held) return;
  if (state.phase === "finished") {
    delete state.pendingDamageReactions;
    return;
  }
  if (
    state.phase === "trigger" ||
    state.pendingTrigger ||
    state.pendingBattleDamage ||
    state.pendingEffect
  ) {
    return;
  }
  delete state.pendingDamageReactions;
  queuePendingContinuations(state, held);
}

export function drainPendingContinuations(
  state: GameState,
  db: CardDatabase = defaultCardDatabase,
): PublicEvent[] {
  const events: PublicEvent[] = [];
  while (
    state.pendingContinuations &&
    state.pendingContinuations.length > 0 &&
    !state.pendingEffect &&
    !state.pendingTrigger
  ) {
    const next = state.pendingContinuations.shift()!;
    if ("program" in next || next.orderGroup !== undefined) {
      const batch = [next];
      while (
        next.orderGroup !== undefined &&
        state.pendingContinuations[0] !== undefined &&
        state.pendingContinuations[0].orderGroup === next.orderGroup
      ) {
        batch.push(state.pendingContinuations.shift()!);
      }
      const queued = state.pendingContinuations.length;
      const dispatched = dispatchMechanicInvocations(state, batch, db);
      events.push(...dispatched.events);
      // Move continuations parked during dispatch from the tail to the head so they resolve before already-queued outer continuations.
      const parked = state.pendingContinuations.splice(queued);
      if (dispatched.continuations.length > 0 || parked.length > 0) {
        state.pendingContinuations.unshift(
          ...parked,
          ...dispatched.continuations,
        );
      }
      if (dispatched.pending && dispatched.invocation) {
        state.pendingEffect = mechanicPendingEffect(
          dispatched.invocation,
          dispatched.pending,
          [],
        );
      }
      continue;
    }
    const result = runOnPlayHandler(
      state,
      next.context.sourcePlayerId,
      next.context.source,
      db,
    );
    events.push(...result.events);
    state.pendingEffect = result.pending;
  }
  if (state.pendingContinuations?.length === 0) {
    delete state.pendingContinuations;
  }
  return events;
}

export function createOnPlayEffect(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  db: CardDatabase = defaultCardDatabase,
): OnPlayResult {
  if (effectsNegated(state, source.instanceId)) {
    return noOnPlay();
  }
  const onPlayNegated = onPlayEffectsNegated(state, playerId, db);
  const watchers = getMechanicSignalInvocations(
    state,
    [{ kind: "card-played", card: source, playerId }],
    true,
    db,
    false,
  );
  const mechanicProgram = onPlayNegated
    ? undefined
    : getOnPlayMechanicProgram(source.cardNumber);
  if (mechanicProgram) {
    const dispatched = dispatchMechanicInvocations(
      state,
      orderSimultaneous(state, [
        {
          context: { sourcePlayerId: playerId, source },
          program: mechanicProgram,
        },
        ...watchers,
      ]),
      db,
    );
    return {
      pending:
        dispatched.pending && dispatched.invocation
          ? mechanicPendingEffect(
              dispatched.invocation,
              dispatched.pending,
              dispatched.continuations,
            )
          : null,
      events: dispatched.events,
    };
  }
  const own = onPlayNegated
    ? noOnPlay()
    : runOnPlayHandler(state, playerId, source, db);
  if (own.pending) {
    queuePendingContinuations(state, watchers);
    return own;
  }
  if (watchers.length === 0) return own;
  const dispatched = dispatchMechanicInvocations(state, watchers, db);
  return {
    pending:
      dispatched.pending && dispatched.invocation
        ? mechanicPendingEffect(
            dispatched.invocation,
            dispatched.pending,
            dispatched.continuations,
          )
        : null,
    events: [...own.events, ...dispatched.events],
  };
}

// Intentionally omits Life: face-down Life cards are hidden even from their owner and must not be resolved/named by describeCardOption.
function findCardByInstanceId(
  state: GameState,
  instanceId: string,
): CardInstance | null {
  for (const playerId of ["p1", "p2"] as const) {
    const player = state.players[playerId];
    if (instanceId === `${playerId}-leader`) {
      return { instanceId, cardNumber: player.leaderCardNumber };
    }
    const zones: readonly (CardInstance | null)[] = [
      ...player.deck,
      ...player.hand,
      ...player.life.filter((card) => card.faceUp === true),
      ...player.board,
      player.stage,
      ...player.trash,
    ];
    const found = zones.find((card) => card?.instanceId === instanceId);
    if (found) return found;
  }
  return null;
}

function reactionSourceName(
  reactions: readonly MechanicInvocation[],
  optionId: string,
  db: CardDatabase,
): string {
  const instanceId = optionId.slice("reaction:".length);
  const source = reactions.find(
    (reaction) => reaction.context.source.instanceId === instanceId,
  )?.context.source;
  if (!source) throw new Error(`MISSING_EFFECT_TARGET: ${instanceId}`);
  return `${db.require(source.cardNumber).name} [${source.cardNumber}]`;
}

export function hiddenPickPosition(
  state: GameState,
  instanceId: string,
):
  | { owner: PlayerId; zone: "deck" | "life"; position?: "top" | "bottom" }
  | undefined {
  const pending = state.pendingEffect;
  const blindDeck =
    pending?.kind === "mechanic-choice" &&
    pending.choice.kind === "cards" &&
    pending.choice.selector.position !== undefined &&
    [pending.choice.selector.zone].flat().includes("deck");
  for (const owner of ["p1", "p2"] as const) {
    const player = state.players[owner];
    for (const [zone, cards] of [
      ["deck", blindDeck ? player.deck : []],
      ["life", player.life.filter((card) => card.faceUp !== true)],
    ] as const) {
      if (!cards.some((card) => card.instanceId === instanceId)) continue;
      const all = zone === "deck" ? player.deck : player.life;
      const position =
        all[0]?.instanceId === instanceId
          ? "top"
          : all.at(-1)?.instanceId === instanceId
            ? "bottom"
            : undefined;
      return { owner, zone, ...(position ? { position } : {}) };
    }
  }
  return undefined;
}

function describeCardOption(
  state: GameState,
  instanceId: string,
  db: CardDatabase,
): string {
  const hidden = hiddenPickPosition(state, instanceId);
  if (hidden) {
    const whose =
      hidden.owner === state.pendingEffect?.playerId
        ? "your"
        : "your opponent's";
    if (hidden.zone === "deck") {
      return `the ${hidden.position ?? "top"} card of ${whose} deck`;
    }
    return hidden.position
      ? `${whose} ${hidden.position} Life card`
      : `one of ${whose} face-down Life cards`;
  }
  const visible = findCardByInstanceId(state, instanceId);
  if (visible) return db.require(visible.cardNumber).name;
  const donOwner = activeDonOwner(state, instanceId);
  if (donOwner) return `1 active DON!! of ${donOwner}`;
  throw new Error(`MISSING_EFFECT_TARGET: ${instanceId}`);
}

function rawInstanceId(optionId: string): string {
  return optionId.split(":").at(-1) ?? optionId;
}

interface EffectOption {
  optionId: string;
  summary: string;
  optionCardNumber?: string;
}

export function getEffectOptions(
  state: GameState,
  db: CardDatabase = defaultCardDatabase,
): EffectOption[] {
  return computeEffectOptions(state, db).map((option) => {
    const instanceId = rawInstanceId(option.optionId);
    const optionCardNumber =
      option.optionCardNumber ??
      (hiddenPickPosition(state, instanceId)
        ? undefined
        : findCardByInstanceId(state, instanceId)?.cardNumber);
    return { ...option, ...(optionCardNumber ? { optionCardNumber } : {}) };
  });
}

function computeEffectOptions(
  state: GameState,
  db: CardDatabase = defaultCardDatabase,
): EffectOption[] {
  const effect = state.pendingEffect;
  if (!effect) return [];
  if (effect.kind === "return-don") {
    const remaining = effect.origins.length;
    const ordinal = remaining > 1 ? ` (${remaining} left)` : "";
    return donReturnPools(
      state,
      effect.playerId,
      effect.origins,
      effect.onFieldAtPayment,
    ).map((pool) => {
      const held = donPoolSize(
        state,
        effect.playerId,
        pool,
        effect.onFieldAtPayment,
      );
      const available =
        held + effect.origins.filter((origin) => origin === pool).length;
      if (pool === DON_POOL_ACTIVE || pool === DON_POOL_RESTED) {
        const posture = pool === DON_POOL_ACTIVE ? "an active" : "a rested";
        return {
          optionId: `return-don:${pool}`,
          summary: `Return ${posture} DON!! (${available} there)${ordinal}`,
        };
      }
      return {
        optionId: `return-don:${pool}`,
        summary: `Return a DON!! given to ${describeCardOption(state, pool, db)} (${available} given)${ordinal}`,
      };
    });
  }
  if (effect.kind === "character-area-replacement") {
    return effect.eligibleInstanceIds.map((optionId) => ({
      optionId,
      summary: `Trash ${describeCardOption(state, optionId, db)} to make room for ${db.require(effect.card.cardNumber).name}`,
    }));
  }
  if (effect.kind === "p105-life-cost") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Add ${describeCardOption(state, optionId, db)} to hand`,
      })),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "st35-attack-cost") {
    return [
      ...(state.players[effect.playerId].deck.length >= 2
        ? [
            {
              optionId: "apply",
              summary: "Trash 2 cards from the top of your deck",
            },
          ]
        : []),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "reduce-cost") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Reduce ${describeCardOption(state, optionId, db)}'s cost`,
      })),
      { optionId: "skip", summary: "Choose no Character" },
    ];
  }

  if (
    effect.kind === "mechanic-choice" &&
    effect.choice.kind === "order-to-bottom"
  ) {
    const choice = effect.choice;
    const { instanceIds } = choice;
    return getMechanicChoiceOptions(state, choice, db).map((optionId) => {
      const order = parseOrderOption(optionId, instanceIds.length) ?? [];
      const names = order.map((index) =>
        describeCardOption(state, instanceIds[index]!, db),
      );
      if (!choice.alternate) {
        const destination =
          choice.to.zone === "deck" && choice.to.position === "bottom"
            ? undefined
            : describeMoveDestination(choice.to);
        return {
          optionId,
          summary: orderSummary(
            names,
            destination === undefined ? undefined : { primary: destination },
          ),
        };
      }
      return {
        optionId,
        summary: orderSummary(names, {
          primary: describeMoveDestination(choice.to),
          alternate: describeMoveDestination(choice.alternate),
          atPrimary: parseOrderSplit(optionId, names.length) ?? names.length,
        }),
      };
    });
  }
  if (
    effect.kind === "mechanic-choice" &&
    effect.choice.kind === "blind-hand-pick"
  ) {
    const { instanceIds, targetPlayerId } = effect.choice;
    const whose =
      targetPlayerId === effect.playerId ? "your" : "your opponent's";
    return getMechanicChoiceOptions(state, effect.choice, db).map(
      (optionId, index) => ({
        optionId,
        summary: `Choose face-down card ${index + 1} of ${instanceIds.length} from ${whose} hand`,
      }),
    );
  }
  if (effect.kind === "mechanic-choice") {
    const choice = effect.choice;
    return getMechanicChoiceOptions(state, choice, db).map((optionId) => ({
      optionId,
      summary:
        choice.kind === "choice"
          ? (choice.branches.find((branch) => branch.id === optionId)?.label ??
            optionId)
          : choice.kind === "area-replacement"
            ? `Trash ${describeCardOption(state, optionId, db)} to make room for ${
                db.require(choice.card.cardNumber).name
              }`
            : choice.kind === "rest-opponent-cards"
              ? optionId === "skip"
                ? "Rest no more cards"
                : optionId === "don"
                  ? "Rest 1 opponent DON!!"
                  : `Rest ${describeCardOption(state, optionId, db)}`
              : choice.kind === "return-don-choice"
                ? `Return ${optionId.slice("return:".length)} DON!! to your DON!! deck`
                : choice.kind === "order-reactions"
                  ? `Resolve ${reactionSourceName(choice.reactions, optionId, db)}'s effect first`
                  : choice.kind === "give-rested-don"
                    ? optionId === "skip"
                      ? "Give no DON!!"
                      : (() => {
                          const gift = parseGiftOption(state, choice, optionId);
                          return `Give ${String(gift?.count ?? 1)} ${choice.from === "active" ? "active" : "rested"} DON!! to ${describeCardOption(state, gift?.recipient ?? optionId, db)}`;
                        })()
                    : optionId === "apply"
                      ? optionalEffectSummary(
                          effect.sourceCardNumber,
                          choice.kind === "optional"
                            ? choice.effect
                            : undefined,
                          db,
                        )
                      : optionId === "skip" &&
                          choice.kind === "optional" &&
                          onceKeyOf(choice.effect) === undefined &&
                          !isClauseOpeningOptional(
                            effect.sourceCardNumber,
                            choice.effect,
                          )
                        ? `Skip this step of ${db.require(effect.sourceCardNumber).name} [${effect.sourceCardNumber}]'s effect`
                        : optionId === "skip"
                          ? `Don't apply ${db.require(effect.sourceCardNumber).name} [${effect.sourceCardNumber}]'s effect`
                          : optionId === "done"
                            ? "Choose no more cards"
                            : `Choose ${describeCardOption(state, optionId, db)}`,
    }));
  }
  if (effect.kind === "add-top-deck-to-life") {
    return [
      { optionId: "apply", summary: "Add the top deck card to Life" },
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "search-top-five") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => {
        const card = effect.revealed.find(
          (candidate) => candidate.instanceId === optionId,
        );
        if (!card) throw new Error(`MISSING_SEARCH_CARD: ${optionId}`);
        return {
          optionId: `search-select:${optionId}`,
          optionCardNumber: card.cardNumber,
          summary: `Add ${db.require(card.cardNumber).name} to hand`,
        };
      }),
      { optionId: "search-select:skip", summary: "Add no card" },
    ];
  }
  if (effect.kind === "free-play") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => {
        const card = state.players[effect.playerId].hand.find(
          (candidate) => candidate.instanceId === optionId,
        );
        if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
        return {
          optionId,
          summary: `Play ${db.require(card.cardNumber).name} for free`,
        };
      }),
      { optionId: "skip", summary: "Play no card" },
    ];
  }
  if (effect.kind === "navy-discard") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => {
        const card = state.players[effect.playerId].hand.find(
          (candidate) => candidate.instanceId === optionId,
        );
        if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
        return {
          optionId,
          summary: `Trash ${db.require(card.cardNumber).name}`,
        };
      }),
      ...(effect.optional
        ? [{ optionId: "skip", summary: "Skip card effect" }]
        : []),
    ];
  }
  if (effect.kind === "hand-trash-replacement") {
    return effect.eligibleInstanceIds.map((optionId) => {
      const card = state.players[effect.playerId].hand.find(
        (candidate) => candidate.instanceId === optionId,
      );
      if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
      return {
        optionId,
        summary: `Trash ${db.require(card.cardNumber).name}`,
      };
    });
  }
  if (
    effect.kind === "bottom-deck-character" ||
    effect.kind === "prevent-attack"
  ) {
    return [
      ...effect.eligibleInstanceIds
        .filter((optionId) => {
          if (effect.kind !== "bottom-deck-character") return true;
          const target = state.players[effect.targetPlayerId].board.find(
            (card) => card.instanceId === optionId,
          );
          return (
            !target ||
            !isRemovalImmune(
              state,
              effect.targetPlayerId,
              target,
              effect.playerId,
              undefined,
              db,
              "off-field",
            )
          );
        })
        .map((optionId) => ({
          optionId,
          summary:
            effect.kind === "bottom-deck-character"
              ? `Place ${describeCardOption(state, optionId, db)} at the bottom of its owner's deck`
              : `Prevent ${describeCardOption(state, optionId, db)} from attacking`,
        })),
      { optionId: "skip", summary: "Choose no more Characters" },
    ];
  }
  if (effect.kind === "damage-replacement") {
    return [
      ...effect.protectorInstanceIds.map((instanceId) => ({
        optionId: damageReplacementOption(instanceId),
        summary: `Trash ${describeCardOption(state, instanceId, db)} instead of taking the damage`,
      })),
      { optionId: "skip", summary: "Take the damage" },
    ];
  }
  if (effect.kind === "battle-ko-replacement") {
    return [
      ...(effect.lifeProtection === false
        ? []
        : [
            {
              optionId: "apply",
              summary:
                "Add the top Life card to your hand instead of losing this Character",
            },
          ]),
      ...(effect.mechanicOptions ?? []),
      { optionId: "skip", summary: "Let the Character be K.O.'d" },
    ];
  }
  if (effect.kind === "opponent-discard") {
    return effect.eligibleInstanceIds.map((optionId) => {
      const card = state.players[effect.playerId].hand.find(
        (candidate) => candidate.instanceId === optionId,
      );
      if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
      return {
        optionId,
        summary: `Trash ${db.require(card.cardNumber).name}`,
      };
    });
  }
  if (effect.kind === "navy-search") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => {
        const card = effect.revealed.find(
          (candidate) => candidate.instanceId === optionId,
        );
        if (!card) throw new Error(`MISSING_SEARCH_CARD: ${optionId}`);
        return {
          optionId,
          optionCardNumber: card.cardNumber,
          summary: `Add ${db.require(card.cardNumber).name} to hand`,
        };
      }),
      { optionId: "skip", summary: "Choose no more cards" },
    ];
  }
  if (effect.kind === "free-play-rested") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => {
        const card = state.players[effect.playerId].hand.find(
          (candidate) => candidate.instanceId === optionId,
        );
        if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
        return {
          optionId,
          summary: `Play ${db.require(card.cardNumber).name} rested`,
        };
      }),
      { optionId: "skip", summary: "Play no card" },
    ];
  }
  if (
    effect.kind === "discard-for-life" ||
    effect.kind === "discard-supernova-draw-two"
  ) {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => {
        const card = state.players[effect.playerId].hand.find(
          (candidate) => candidate.instanceId === optionId,
        );
        if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
        return {
          optionId,
          summary: `Trash ${db.require(card.cardNumber).name}`,
        };
      }),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "bege-life-swap") {
    if (effect.stage === "take-life") {
      return [
        { optionId: "top", summary: "Take the top Life card" },
        ...(state.players[effect.playerId].life.length > 1
          ? [{ optionId: "bottom", summary: "Take the bottom Life card" }]
          : []),
        { optionId: "skip", summary: "Skip card effect" },
      ];
    }
    return [
      ...effect.eligibleInstanceIds.map((optionId) => {
        const card = state.players[effect.playerId].hand.find(
          (candidate) => candidate.instanceId === optionId,
        );
        if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
        return {
          optionId,
          summary: `Place ${db.require(card.cardNumber).name} on Life face-up`,
        };
      }),
      { optionId: "skip", summary: "Place no card" },
    ];
  }
  if (effect.kind === "move-character-to-life") {
    return [
      ...effect.eligibleInstanceIds
        .filter((optionId) => {
          const target = state.players[effect.targetPlayerId].board.find(
            (card) => card.instanceId === optionId,
          );
          return (
            !target ||
            !isRemovalImmune(
              state,
              effect.targetPlayerId,
              target,
              effect.playerId,
              undefined,
              db,
              "off-field",
            )
          );
        })
        .flatMap((optionId) => [
          {
            optionId: `top:${optionId}`,
            summary: `Move ${describeCardOption(state, optionId, db)} to the top of Life face-up`,
          },
          {
            optionId: `bottom:${optionId}`,
            summary: `Move ${describeCardOption(state, optionId, db)} to the bottom of Life face-up`,
          },
        ]),
      { optionId: "skip", summary: "Move no Character" },
    ];
  }
  if (effect.kind === "trash-opponent-life") {
    return [
      { optionId: "apply", summary: "Trash the top Life card" },
      { optionId: "skip", summary: "Trash no Life card" },
    ];
  }
  if (effect.kind === "kid-leader-end-turn") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Set ${describeCardOption(state, optionId, db)} active and give it Blocker`,
      })),
      { optionId: "skip", summary: "Skip Leader effect" },
    ];
  }
  if (effect.kind === "borsalino-end-turn") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `DON!! −2: set ${describeCardOption(state, optionId, db)} active and give it Blocker`,
      })),
      { optionId: "skip", summary: "Skip Borsalino effect" },
    ];
  }
  if (effect.kind === "reduce-power") {
    const amount = effect.applyAllAtOnce
      ? effect.amount * effect.remaining
      : effect.amount;
    return [
      ...state.players[effect.targetPlayerId].board.map((card) => ({
        optionId: card.instanceId,
        summary: `Give ${db.require(card.cardNumber).name} ${amount} power`,
      })),
      { optionId: "skip", summary: "Stop reducing power" },
    ];
  }
  if (effect.kind === "give-rested-don") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Give rested DON!! to ${optionId.endsWith("-leader") ? "Leader" : db.require(state.players[effect.playerId].board.find((card) => card.instanceId === optionId)!.cardNumber).name}`,
      })),
      { optionId: "skip", summary: "Give no DON!!" },
    ];
  }
  if (effect.kind === "bad-manners-counter") {
    const seenCardNumbers = new Set<string>();
    const discards = effect.eligibleInstanceIds.flatMap((optionId) => {
      const card = state.players[effect.playerId].hand.find(
        (candidate) => candidate.instanceId === optionId,
      );
      if (!card) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
      if (seenCardNumbers.has(card.cardNumber)) return [];
      seenCardNumbers.add(card.cardNumber);
      const definition = db.require(card.cardNumber);
      return [
        {
          optionId,
          summary: `Trash ${definition.name} [${definition.cardNumber}]`,
        },
      ];
    });
    return [
      ...discards,
      { optionId: "skip", summary: "Trash nothing: no card gains +3000" },
    ];
  }
  if (effect.kind === "draw-trash") {
    return state.players[effect.playerId].hand.map((card) => ({
      optionId: card.instanceId,
      summary: `Trash ${db.require(card.cardNumber).name}`,
    }));
  }
  if (effect.kind === "kinemon-cost") {
    const player = state.players[effect.playerId];
    return [
      ...(!player.leaderRested
        ? [{ optionId: "leader", summary: "Rest your Leader" }]
        : []),
      ...(player.activeDon.length > 0
        ? [{ optionId: "don", summary: "Rest 1 DON!!" }]
        : []),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "prevent-rest") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Prevent ${describeCardOption(state, optionId, db)} from being rested`,
      })),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "st34-discard") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Trash ${db.require(state.players[effect.playerId].hand.find((card) => card.instanceId === optionId)!.cardNumber).name}`,
      })),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "st34-guess-cost") {
    return Array.from({ length: 11 }, (_, cost) => ({
      optionId: `cost:${cost}`,
      summary: `Choose cost ${cost}`,
    }));
  }
  if (effect.kind === "set-base-power-zero") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Set ${describeCardOption(state, optionId, db)}'s base power to 0`,
      })),
      { optionId: "skip", summary: "Choose no Character" },
    ];
  }
  if (effect.kind === "st34-don-minus-ko") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Return 1 DON!! and K.O. ${describeCardOption(state, optionId, db)}`,
      })),
      ...(effect.eligibleInstanceIds.length === 0
        ? [
            {
              optionId: "apply",
              summary: "Return 1 DON!! and K.O. no Character",
            },
          ]
        : []),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "katakuri-leader") {
    return [
      { optionId: "apply", summary: "Return 1 DON!! and gain +1000 power" },
      { optionId: "skip", summary: "Skip Leader effect" },
    ];
  }
  if (effect.kind === "nami-leader") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Trash ${describeCardOption(state, optionId, db)} to give this Leader +2000 power`,
      })),
      { optionId: "skip", summary: "Skip Leader effect" },
    ];
  }
  if (effect.kind === "st34-power-boost") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Give ${describeCardOption(state, optionId, db)} +2000 power`,
      })),
      { optionId: "skip", summary: "Choose no Katakuri" },
    ];
  }
  if (effect.kind === "return-own-for-free-play") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Return ${db.require(state.players[effect.playerId].board.find((card) => card.instanceId === optionId)!.cardNumber).name} to hand`,
      })),
      { optionId: "skip", summary: "Skip card effect" },
    ];
  }
  if (effect.kind === "grant-prisoner-blocker") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Give ${describeCardOption(state, optionId, db)} Blocker for this turn`,
      })),
      { optionId: "skip", summary: "Give no card Blocker" },
    ];
  }
  if (effect.kind === "replacement-choice") {
    if (effect.options.some((option) => option.mandatory)) {
      return effect.options.map(({ optionId, summary }) => ({
        optionId,
        summary,
      }));
    }
    return [
      ...effect.options,
      {
        optionId: "skip",
        summary: `Allow ${
          db.require(
            state.players[effect.playerId].board.find(
              (card) => card.instanceId === effect.targetInstanceId,
            )?.cardNumber ?? effect.sourceCardNumber,
          ).name
        } to be K.O.'d`,
      },
    ];
  }
  if (effect.kind === "slave-arrow-cost" && effect.step === "target") {
    const player = state.players[effect.playerId];
    const attacked = state.activeAttack?.targetInstanceId;
    return effect.eligibleInstanceIds.map((optionId) => {
      const name =
        optionId === `${effect.playerId}-leader`
          ? "your Leader"
          : db.require(
              player.board.find((card) => card.instanceId === optionId)!
                .cardNumber,
            ).name;
      const aside =
        optionId === attacked ? "" : ", which is not the card being attacked";
      return {
        optionId,
        summary: `+${effect.power} power on ${name} during this battle${aside}`,
      };
    });
  }
  if (effect.kind === "slave-arrow-cost") {
    return [
      ...effect.eligibleInstanceIds.map((optionId) => ({
        optionId,
        summary: `Return ${db.require(state.players[effect.playerId].board.find((card) => card.instanceId === optionId)!.cardNumber).name} to hand for +${effect.power} power`,
      })),
      { optionId: "skip", summary: "Pay no cost, so Slave Arrow adds nothing" },
    ];
  }
  const targetPlayer = state.players[effect.targetPlayerId];
  return [
    ...effect.eligibleInstanceIds.flatMap((optionId) => {
      const target = targetPlayer.board.find(
        (card) => card.instanceId === optionId,
      );
      if (!target) throw new Error(`MISSING_EFFECT_TARGET: ${optionId}`);
      if (
        effect.kind === "ko-character" &&
        isRemovalImmune(state, effect.targetPlayerId, target, effect.playerId)
      ) {
        return [];
      }
      return [
        {
          optionId,
          summary:
            effect.kind === "ko-character"
              ? `K.O. ${db.require(target.cardNumber).name}`
              : `Rest ${db.require(target.cardNumber).name}`,
        },
      ];
    }),
    { optionId: "skip", summary: "Skip card effect" },
  ];
}

const KEEPS_EFFECT_PENDING: ReadonlySet<PendingEffect["kind"]> = new Set([
  "character-area-replacement",
  "p105-life-cost",
  "st35-attack-cost",
  "reduce-cost",
  "replacement-choice",
  "mechanic-choice",
  "return-own-for-free-play",
  "slave-arrow-cost",
  "grant-prisoner-blocker",
]);

export function resolveEffect(
  state: GameState,
  optionId: string,
  db: CardDatabase = defaultCardDatabase,
): PublicEvent[] {
  const effect = state.pendingEffect;
  if (!effect) throw new Error("NO_PENDING_EFFECT");
  if (!KEEPS_EFFECT_PENDING.has(effect.kind)) state.pendingEffect = null;
  const resolve = EFFECT_RESOLVERS[effect.kind] as EffectResolver<
    PendingEffect["kind"]
  >;
  return resolve({ state, effect, optionId, db });
}
