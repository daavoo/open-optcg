/**
 * ST-38 `[Trigger]` programs.
 *
 * Split by timing window like every other whole-product import; see
 * `mechanics/README.md`.
 */
import { type SetMechanics } from "./registry.js";
import { st38PoisonEffect } from "./st38-shared.js";

export const st38TriggerMechanics: SetMechanics = {
  trigger: [
    // ST38-017: `[Trigger]` activates this card's `[Main]` effect.
    ["ST38-017", { effect: st38PoisonEffect }],
  ],
};
