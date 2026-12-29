import { resolveReturnDon } from "./don.js";
import { resolveMechanicChoiceEffect } from "./mechanic-choice.js";
import {
  resolveBattleKoReplacement,
  resolveCharacterAreaReplacement,
  resolveDamageReplacement,
  resolveReplacementChoice,
} from "./replacements.js";
import type { EffectResolvers } from "./context.js";

export type {
  EffectContext,
  EffectResolver,
  EffectResolvers,
} from "./context.js";

export const EFFECT_RESOLVERS: EffectResolvers = {
  "battle-ko-replacement": resolveBattleKoReplacement,
  "character-area-replacement": resolveCharacterAreaReplacement,
  "damage-replacement": resolveDamageReplacement,
  "mechanic-choice": resolveMechanicChoiceEffect,
  "replacement-choice": resolveReplacementChoice,
  "return-don": resolveReturnDon,
};
