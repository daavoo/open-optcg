export {
  adapterFor,
  isCompactPack,
  loadCompact,
  type CompactAdapter,
  type CompactPack,
} from "./pack.js";
export { CompactScorerAgent } from "./compact-agent.js";
export { CompactModel } from "./compact-model.js";
export { compactDecision, type CompactDecision } from "./compact.js";

export {
  isDebuffForADecidedBattle,
  isDoomedAttack,
  isLethalCounterPass,
  isNoOpActivation,
  isRedundantModalKeywordGrant,
  isSpentLeaderOverride,
  isWastedCounter,
  prunedActions,
} from "./dominance.js";
