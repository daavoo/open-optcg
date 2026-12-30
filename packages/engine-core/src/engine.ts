import {
  cards as defaultCardDatabase,
  type CardDatabase,
} from "@one-piece-sim/cards";
import type {
  GameObservation,
  LegalAction,
  PlayerId,
  RecordedShuffles,
  ResolvedDeck,
  TimeLimit,
} from "@one-piece-sim/protocol";
import { cloneGameData } from "./clone.js";
import type { GameAction, GameState, TransitionResult } from "./model.js";
import {
  RustInvariantError,
  rustApplyAction,
  rustCreateGame,
  rustGetLegalActions,
  rustObserve,
} from "./rust-runtime.js";

function stripEvents(state: GameState): GameState {
  return state.events.length === 0 ? state : { ...state, events: [] };
}

export interface Callback<T> {
  handle(event: T): void;
  readonly readOnly?: boolean;
}

export interface GameTransitionEvent {
  previousState: GameState;
  action: GameAction;
  legalAction: LegalAction;
  result: TransitionResult;
}

export function notifyCallbacks<T>(
  callbacks: readonly Callback<T>[],
  event: T,
  clone: (event: T) => T = structuredClone,
): unknown[] {
  const errors: unknown[] = [];
  for (const callback of callbacks) {
    try {
      callback.handle(callback.readOnly ? event : clone(event));
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

export function cloneTransitionEvent(
  event: GameTransitionEvent,
): GameTransitionEvent {
  return {
    previousState: cloneStateSharingLog(event.previousState),
    action: cloneGameData(event.action),
    legalAction: cloneGameData(event.legalAction),
    result: {
      state: cloneStateSharingLog(event.result.state),
      events: cloneGameData(event.result.events),
    },
  };
}

function cloneStateSharingLog(state: GameState): GameState {
  const { events, ...position } = state;
  return { ...cloneGameData(position), events: [...events] };
}

export function createGame(input: {
  gameId: string;
  p1: ResolvedDeck;
  p2: ResolvedDeck;
  seed: string;
  seedMode?: "seat" | "matchup";
  startingPlayer?: PlayerId | "random";
  cards?: CardDatabase;
  timeLimit?: TimeLimit;
  recordedShuffles?: RecordedShuffles;
}): GameState {
  if (
    input.timeLimit !== undefined &&
    (!Number.isInteger(input.timeLimit.turns) || input.timeLimit.turns < 1)
  ) {
    throw new Error(
      "INVALID_TIME_LIMIT: timeLimit.turns must be a positive integer",
    );
  }
  return rustCreateGame(
    JSON.stringify({
      gameId: input.gameId,
      p1: input.p1,
      p2: input.p2,
      seed: input.seed,
      seedMode: input.seedMode,
      startingPlayer: input.startingPlayer,
      timeLimit: input.timeLimit,
      recordedShuffles: input.recordedShuffles,
    }),
  );
}

export function getLegalActions(
  state: GameState,
  playerId: PlayerId,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db: CardDatabase = defaultCardDatabase,
): LegalAction[] {
  return rustGetLegalActions(stripEvents(state), playerId);
}

export function canActivate(
  state: GameState,
  playerId: PlayerId,
  sourceInstanceId: string,
): boolean {
  return getLegalActions(state, playerId).some(
    (action) =>
      action.type === "activate-main" &&
      action.optionId.split(":").includes(sourceInstanceId),
  );
}

export function applyAction(
  current: GameState,
  action: GameAction,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db: CardDatabase = defaultCardDatabase,
): TransitionResult {
  if (current.eventSequence !== current.events.length) {
    throw new RustInvariantError(
      "event sequence must equal the public event count",
    );
  }
  const result = rustApplyAction(
    stripEvents(current),
    action.revision,
    action.type,
    action.actionId,
  );
  result.state.events = [...current.events, ...result.events];
  return result;
}

export function applyOfferedAction(
  current: GameState,
  action: GameAction,
  offered: LegalAction | undefined,
  _db: CardDatabase = defaultCardDatabase,
): TransitionResult {
  if (!offered || offered.type !== action.type) {
    return rustApplyAction(
      stripEvents(current),
      action.revision,
      action.type,
      "__invalid__",
    );
  }
  return applyAction(current, action, _db);
}

export function observe(
  state: GameState,
  viewer: PlayerId,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _db: CardDatabase = defaultCardDatabase,
  legalActions?: LegalAction[],
): GameObservation {
  return rustObserve(state, viewer, legalActions);
}
