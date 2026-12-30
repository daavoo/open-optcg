// Critic-only training features from full GameState; never expose to the policy or inference (observe() invariant).
import { getEngineBackend, type GameState } from "@one-piece-sim/engine-core";
import type { PlayerId } from "@one-piece-sim/protocol";

export function privilegedFeatures(state: GameState, seat: PlayerId): number[] {
  const stripped = state.events.length === 0 ? state : { ...state, events: [] };
  return getEngineBackend().privilegedFeatures(JSON.stringify(stripped), seat);
}

export const PRIVILEGED_FEATURES = 2 + 2 * (3 * 7 + 12);
