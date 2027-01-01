import {
  applyAction,
  assertGameStateInvariants,
  getLegalActions,
  toGameAction,
  type GameState,
} from "@one-piece-sim/engine-core";
import { nextInt, seedRng } from "@one-piece-sim/protocol";

type GameAction = ReturnType<typeof toGameAction>;

export interface LegalActionWalkResult {
  state: GameState;
  actions: GameAction[];
  completed: boolean;
}

export function walkLegalActions(
  initialState: GameState,
  seed: string,
  maxActions: number,
): LegalActionWalkResult {
  let state = structuredClone(initialState);
  let rng = seedRng(seed);
  const actions: GameAction[] = [];
  assertGameStateInvariants(state);

  while (state.phase !== "finished" && actions.length < maxActions) {
    const legalActions = getLegalActions(state, state.activePlayer);
    if (legalActions.length === 0) {
      throw new Error(
        `LEGAL_WALK_STALLED: seed=${seed} revision=${state.revision} phase=${state.phase}`,
      );
    }
    const choice = nextInt(rng, legalActions.length);
    rng = choice.state;
    const action = toGameAction(legalActions[choice.value]!, state.revision);
    state = applyAction(state, action).state;
    actions.push(action);
  }

  return { state, actions, completed: state.phase === "finished" };
}
