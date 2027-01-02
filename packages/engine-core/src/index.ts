export { EngineError } from "./errors.js";
export {
  getEngineBackend,
  getEngineBootstrap,
  initEngine,
  isEngineReady,
  syncCompactLeaderPriors,
  type EngineBootstrap,
} from "#backend";
export {
  applyAction,
  applyOfferedAction,
  createGame,
  getLegalActions,
  observe,
  type Callback,
  type GameTransitionEvent,
} from "./engine.js";
export {
  battleAttackPower,
  canAttack,
  counterEventPower,
  currentPower,
  effectiveCost,
  fieldDonCount,
  hasKeyword,
  leaderEffectsNegated,
  playCostFromHand,
  recordDeckTopKnowledge,
  searchRevealIsPublic,
} from "./rust-queries.js";
export type { ResolvedDeck } from "@one-piece-sim/protocol";
export type {
  ActiveAttack,
  BoardCard,
  CardInstance,
  GameState,
  RngState,
} from "./model.js";

export {
  GameService,
  type SavedGame,
  type SearchConfig,
  type ServiceScorerChoice,
} from "./service.js";
export { DON_RETURNED_REACTIONS } from "./don-reactions.js";
export {
  type MechanicInvocation,
  type MechanicProgram,
} from "./mechanic-dsl.js";
export {
  damageReplacementCards,
  donCountReaders,
  type DonCountReaders,
  getOnKoMechanicProgram,
  getOnPlayMechanicProgram,
  leaderWatcherCards,
  mechanicProgramCards,
  mechanicProgramEffects,
  mechanicProgramsByClause,
  onOpponentAttackCards,
  programBuffsOwnPowerForTheTurn,
  selfWhenRestedCards,
} from "./mechanics-meta.js";
export {
  mergeSetMechanics,
  type MergedMechanics,
  type SetMechanics,
} from "./mechanics/registry.js";
export { REMOVAL_IMMUNITIES, STATIC_ABILITIES } from "./static-abilities.js";
export { REACTION_RULES } from "./reaction-rules.js";
export {
  activateMainPrograms,
  counterEventPrograms,
  damageReplacementPrograms,
  eventMainPrograms,
  leaderWatcherPrograms,
  onBlockPrograms,
  onEndOfYourTurnPrograms,
  onKoPrograms,
  onOpponentAttackPrograms,
  onPlayPrograms,
  onStartOfYourTurnPrograms,
  replacementPrograms,
  triggerPrograms,
  whenAttackingPrograms,
  whenRestedPrograms,
} from "./mechanics/index.js";

export {
  cardLabel,
  collectCardInstances,
  eventText,
  formatCompactStat,
  gameEndText,
  restrictionClause,
  seat,
  seatOwns,
  sourceSuffix,
  GRANTED_KEYWORD_CONSEQUENCE,
  type CardInstanceNames,
} from "./event-text.js";
export { canonicalJson, hashState } from "./canonical.js";
export { cloneGameData } from "./clone.js";
export {
  RULES_VERSION,
  describeStampMismatch,
  rulesStamp,
  type RulesStamp,
} from "./provenance.js";
export { nextInt, seedRng, sha256Hex } from "@one-piece-sim/protocol";

export { findOfferedAction, reorderAction } from "./offered-action.js";
export {
  checkConformanceCase,
  conforms,
  createConformanceCase,
  ENGINE_NAMESPACE,
  exportGameRecord,
  exportPosition,
  findLegalAction,
  importPosition,
  mapActionIds,
  portableLegalActions,
  PositionHistory,
  replayGameRecord,
  resumePosition,
  toPortableAction,
  type ConformanceResult,
  type GameRecordExport,
  type GameRecordReplay,
  type ImportOptions,
  type PositionExport,
  type RecordableGame,
  type ResumedPosition,
} from "./state-format.js";

export {
  replayActions,
  type ReplayCheckpoint,
  type ReplayFixture,
} from "./replay.js";
export {
  isSimulatingAgent,
  simulateLine,
  toGameAction,
  type Plan,
  type Simulate,
  type SimulatedLine,
  type SimulatingAgent,
} from "./simulate.js";

export { GameInvariantError, assertGameStateInvariants } from "./invariants.js";
