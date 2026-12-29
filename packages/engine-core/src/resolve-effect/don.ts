import {
  donReturnHasChoice,
  donReturnPools,
  placeReturnedDon,
} from "../don.js";
import { type EffectContext } from "./context.js";
import { type PublicEvent } from "@one-piece-sim/protocol";

export function resolveReturnDon({
  state,
  effect,
  optionId,
}: EffectContext<"return-don">): PublicEvent[] {
  const pool = optionId.slice("return-don:".length);
  if (
    !optionId.startsWith("return-don:") ||
    !donReturnPools(
      state,
      effect.playerId,
      effect.origins,
      effect.onFieldAtPayment,
    ).includes(pool)
  ) {
    throw new Error(`INVALID_EFFECT_OPTION: ${optionId}`);
  }
  const origins = placeReturnedDon(
    state,
    effect.playerId,
    effect.origins,
    pool,
    effect.onFieldAtPayment,
  );
  if (
    origins.length > 0 &&
    donReturnHasChoice(state, effect.playerId, origins, effect.onFieldAtPayment)
  ) {
    state.pendingEffect = { ...effect, origins };
    return [];
  }
  state.pendingEffect = effect.displaced;
  state.phase = effect.resumePhase;
  state.activePlayer = effect.resumePlayerId;
  return [];
}
