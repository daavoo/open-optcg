import {
  type GameObservation,
  type LegalAction,
  type PlayerId,
  type PublicEvent,
} from "@one-piece-sim/protocol";
import { getEngineBackend } from "#backend";
import { EngineError } from "./errors.js";
import type { GameState } from "./model.js";

export class RustInvariantError extends Error {
  constructor(message: string) {
    super(
      message.startsWith("GAME_INVARIANT:")
        ? message
        : `GAME_INVARIANT: ${message}`,
    );
  }
}

export function rethrowEngineError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  const engineMatch =
    /^ENGINE_ERROR:(STALE_ACTION|ILLEGAL_ACTION|GAME_FINISHED|INCOMPATIBLE_SAVE):([\s\S]*)$/.exec(
      message,
    );
  if (engineMatch) {
    throw new EngineError(
      engineMatch[1] as
        | "STALE_ACTION"
        | "ILLEGAL_ACTION"
        | "GAME_FINISHED"
        | "INCOMPATIBLE_SAVE",
      engineMatch[2]!,
    );
  }
  if (message.startsWith("GAME_INVARIANT:")) {
    throw new RustInvariantError(message);
  }
  throw error;
}

export function parseObservation(
  json: string,
  stateForHash?: GameState,
): GameObservation {
  const obs = JSON.parse(json) as GameObservation;
  if (stateForHash) {
    let cachedHash: string | undefined = obs.stateHash;
    Object.defineProperty(obs, "stateHash", {
      enumerable: true,
      configurable: true,
      get(): string {
        if (cachedHash === undefined) {
          const position: Record<string, unknown> = { ...stateForHash };
          delete position.events;
          cachedHash = getEngineBackend().hashState(JSON.stringify(position));
        }
        return cachedHash;
      },
    });
  }
  return obs;
}

export function rustCreateGame(inputJson: string): GameState {
  try {
    return JSON.parse(getEngineBackend().createGame(inputJson)) as GameState;
  } catch (error) {
    rethrowEngineError(error);
  }
}

export function rustGetLegalActions(
  state: GameState,
  playerId: PlayerId,
): LegalAction[] {
  try {
    return JSON.parse(
      getEngineBackend().getLegalActions(JSON.stringify(state), playerId),
    ) as LegalAction[];
  } catch (error) {
    rethrowEngineError(error);
  }
}

export function rustObserve(
  state: GameState,
  viewer: PlayerId,
  legalActions?: LegalAction[],
): GameObservation {
  try {
    const raw = getEngineBackend().observe(
      JSON.stringify(state),
      viewer,
      legalActions ? JSON.stringify(legalActions) : null,
    );
    return parseObservation(raw);
  } catch (error) {
    rethrowEngineError(error);
  }
}

export function rustApplyAction(
  current: GameState,
  revision: number,
  actionType: string,
  actionId: string,
): { state: GameState; events: PublicEvent[] } {
  try {
    const raw = getEngineBackend().applyAction(
      JSON.stringify(current),
      revision,
      actionType,
      actionId,
    );
    return JSON.parse(raw) as { state: GameState; events: PublicEvent[] };
  } catch (error) {
    rethrowEngineError(error);
  }
}

export function rustAssertInvariants(
  state: GameState,
  exactDonCount: boolean,
  uniqueIdentities: boolean,
): void {
  try {
    getEngineBackend().assertGameStateInvariants(
      JSON.stringify(state),
      exactDonCount,
      uniqueIdentities,
    );
  } catch (error) {
    rethrowEngineError(error);
  }
}
