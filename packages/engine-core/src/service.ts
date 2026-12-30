import type {
  GameObservation,
  PlayerId,
  PublicEvent,
  RecordedShuffles,
  ResolvedDeck,
  TimeLimit,
} from "@one-piece-sim/protocol";
import { getEngineBackend } from "#backend";
import {
  cloneTransitionEvent,
  notifyCallbacks,
  type Callback,
  type GameTransitionEvent,
} from "./engine.js";
import { EngineError } from "./errors.js";
import type { GameState } from "./model.js";
import {
  describeStampMismatch,
  rulesStamp,
  type RulesStamp,
} from "./provenance.js";
import { parseObservation, rethrowEngineError } from "./rust-runtime.js";
import {
  simulateLine,
  toGameAction,
  type Plan,
  type Simulate,
} from "./simulate.js";

export interface SavedGame {
  rules: RulesStamp;
  state: GameState;
}

export interface SearchConfig {
  determinizations?: number;
  topK?: number;
  maxDepth?: number;
  priorWeight?: number;
  checkTactics?: boolean;
}

export interface ServiceScorerChoice {
  actionId: string;
  probs?: number[];
  value?: number;
  rootValue?: number;
  qValues?: Array<number | null>;
  tacticalOverride?: string;
}

let nextServiceInstance = 0;

export class GameService {
  readonly #instanceId = `svc-${++nextServiceInstance}`;
  readonly #games = new Set<string>();
  readonly #callbacks: readonly Callback<GameTransitionEvent>[];
  #sequence = 0;

  constructor(options?: {
    callbacks?: readonly Callback<GameTransitionEvent>[];
  }) {
    this.#callbacks = options?.callbacks ?? [];
  }

  #slotKey(gameId: string): string {
    return `${this.#instanceId}:${gameId}`;
  }

  create(params: {
    p1: ResolvedDeck;
    p2: ResolvedDeck;
    seed: string;
    seedMode?: "seat" | "matchup";
    startingPlayer?: PlayerId | "random";
    timeLimit?: TimeLimit;
    recordedShuffles?: RecordedShuffles;
  }): GameObservation {
    const gameId = `g-${++this.#sequence}`;
    const key = this.#slotKey(gameId);
    try {
      const raw = getEngineBackend().serviceCreate(
        JSON.stringify({ gameId, ...params }),
        key,
      );
      this.#games.add(gameId);
      return parseObservation(raw);
    } catch (error) {
      rethrowEngineError(error);
    }
  }

  observe(gameId: string, playerId: PlayerId): GameObservation {
    this.#requireGame(gameId);
    try {
      return parseObservation(
        getEngineBackend().serviceObserve(this.#slotKey(gameId), playerId),
      );
    } catch (error) {
      rethrowEngineError(error);
    }
  }

  simulate(
    gameId: string,
    playerId: PlayerId,
    actionId: string,
  ): GameObservation | undefined {
    this.#requireGame(gameId);
    try {
      const raw = getEngineBackend().serviceSimulate(
        this.#slotKey(gameId),
        playerId,
        actionId,
      );
      const parsed = JSON.parse(raw) as { obs: GameObservation };
      return parsed.obs;
    } catch {
      return undefined;
    }
  }

  simulatorFor(gameId: string, playerId: PlayerId): Simulate {
    return (actionId) => this.simulate(gameId, playerId, actionId);
  }

  plannerFor(gameId: string, playerId: PlayerId): Plan {
    return (actionId) =>
      simulateLine(this.save(gameId).state, actionId, playerId);
  }

  act(gameId: string, revision: number, actionId: string): GameObservation {
    this.#requireGame(gameId);
    const key = this.#slotKey(gameId);
    const needCallbacks = this.#callbacks.length > 0;
    const previousState = needCallbacks ? this.save(gameId).state : undefined;
    const prevLegal = needCallbacks
      ? this.observe(gameId, previousState!.activePlayer).legalActions.find(
          (a) => a.actionId === actionId,
        )
      : undefined;
    try {
      const raw = getEngineBackend().serviceAct(key, revision, actionId);
      const parsed = JSON.parse(raw) as {
        obs: GameObservation;
        events: PublicEvent[];
      };
      if (needCallbacks && previousState && prevLegal) {
        const nextState = this.save(gameId).state;
        notifyCallbacks(
          this.#callbacks,
          {
            previousState,
            action: toGameAction(prevLegal, revision),
            legalAction: prevLegal,
            result: { state: nextState, events: parsed.events },
          },
          cloneTransitionEvent,
        );
      }
      return parsed.obs;
    } catch (error) {
      rethrowEngineError(error);
    }
  }

  save(gameId: string): SavedGame {
    this.#requireGame(gameId);
    try {
      const state = JSON.parse(
        getEngineBackend().serviceSave(this.#slotKey(gameId)),
      ) as GameState;
      return { rules: rulesStamp(), state };
    } catch (error) {
      rethrowEngineError(error);
    }
  }

  restore(saved: { rules?: RulesStamp; state: GameState }): GameObservation {
    const mismatch = saved.rules
      ? describeStampMismatch(saved.rules)
      : "The save carries no rules stamp.";
    if (mismatch) throw new EngineError("INCOMPATIBLE_SAVE", mismatch);
    const { state } = saved;
    if (this.#games.has(state.gameId)) {
      throw new EngineError(
        "ILLEGAL_ACTION",
        `Game ${state.gameId} is already running here.`,
      );
    }
    try {
      const raw = getEngineBackend().serviceRestore(
        JSON.stringify(state),
        this.#slotKey(state.gameId),
      );
      this.#games.add(state.gameId);
      const sequence = /^g-(\d+)$/.exec(state.gameId)?.[1];
      if (sequence) this.#sequence = Math.max(this.#sequence, Number(sequence));
      return parseObservation(raw);
    } catch (error) {
      rethrowEngineError(error);
    }
  }

  drop(gameId: string): boolean {
    if (!this.#games.delete(gameId)) return false;
    getEngineBackend().serviceDrop(this.#slotKey(gameId));
    return true;
  }

  chooseAction(
    gameId: string,
    scorerHandle: number,
    options?: {
      playerId?: PlayerId;
      ownDeck?: Record<string, number>;
      features?: Record<string, boolean>;
      search?: boolean | SearchConfig;
    },
  ): ServiceScorerChoice {
    this.#requireGame(gameId);
    try {
      const raw = getEngineBackend().serviceScorerChoose(
        this.#slotKey(gameId),
        scorerHandle,
        options?.playerId ?? null,
        options?.ownDeck ? JSON.stringify(options.ownDeck) : null,
        options?.features ? JSON.stringify(options.features) : null,
        options?.search !== undefined ? JSON.stringify(options.search) : null,
      );
      return JSON.parse(raw) as ServiceScorerChoice;
    } catch (error) {
      rethrowEngineError(error);
    }
  }

  #requireGame(gameId: string): void {
    if (!this.#games.has(gameId)) {
      throw new EngineError("ILLEGAL_ACTION", `Unknown game: ${gameId}`);
    }
  }
}
