import {
  cards as defaultCardDatabase,
  type CardDatabase,
} from "@one-piece-sim/cards";
import type { PlayerId } from "@one-piece-sim/protocol";
import {
  dispatchMechanicInvocations,
  getMechanicSignalInvocations,
  orderSimultaneous,
  getOnEndOfYourTurnMechanicProgram,
  getOnStartOfYourTurnMechanicProgram,
  getOnKoMechanicProgram,
  getTriggerMechanicProgram,
} from "./card-mechanics.js";
import {
  executeMechanicProgram,
  type MechanicInvocation,
  type MechanicProgram,
} from "./mechanics.js";
import { type CardInstance, type GameState } from "./model.js";
import { effectsNegated, onPlayEffectsNegated } from "./static-abilities.js";
import { mechanicPendingEffect, type OnPlayResult } from "./effects.js";

export function createOnKoResult(
  state: GameState,
  playerId: PlayerId,
  source: CardInstance,
  _resumePlayerId: PlayerId,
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
  const queued = mechanicProgram
    ? orderSimultaneous(state, [
        {
          context: { sourcePlayerId: playerId, source },
          program: mechanicProgram,
        },
        ...removalWatchers,
      ])
    : removalWatchers;
  if (queued.length === 0) return { pending: null, events: [] };
  const dispatched = dispatchMechanicInvocations(state, queued, db);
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
