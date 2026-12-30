export { EngineError } from "./errors.js";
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
  canAttack,
  counterEventPower,
  couldAttackThisTurn,
  hasKeyword,
} from "./board.js";
export type { ResolvedDeck } from "@one-piece-sim/protocol";
export type {
  ActiveAttack,
  BoardCard,
  CardInstance,
  GameState,
  RngState,
} from "./model.js";

export { GameService, type SavedGame } from "./service.js";

export {
  battleAttackPower,
  currentPower,
  donPowerApplies,
  effectiveCost,
  recordDeckTopKnowledge,
  searchRevealIsPublic,
} from "./queries.js";
export {
  DON_RETURNED_REACTIONS,
  fieldDonCount,
  returnDonToDeck,
} from "./don.js";
export { playCostFromHand } from "./hand-price.js";

export {
  createOnKoResult,
  createOnPlayEffect,
  createTriggerResult,
  getEffectOptions,
  resolveEffect,
} from "./effects.js";
export {
  executeMechanicProgram,
  getMechanicChoiceOptions,
  resolveMechanicChoice,
  programBuffsOwnPowerForTheTurn,
  type MechanicInvocation,
  type MechanicProgram,
} from "./mechanics.js";
export {
  dispatchMechanicInvocations,
  donCountReaders,
  type DonCountReaders,
  mechanicProgramCards,
  mechanicProgramsByClause,
  mechanicProgramEffects,
  getOnKoMechanicProgram,
  getOnPlayMechanicProgram,
  leaderWatcherCards,
  onOpponentAttackCards,
  selfWhenRestedCards,
} from "./card-mechanics.js";
export {
  mergeSetMechanics,
  type MergedMechanics,
  type SetMechanics,
} from "./mechanics/registry.js";
export {
  leaderEffectsNegated,
  REMOVAL_IMMUNITIES,
  STATIC_ABILITIES,
} from "./static-abilities.js";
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
export { damageReplacementCards } from "./damage-replacement.js";
export { knockOut } from "./removal.js";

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
  replayActions,
  type ReplayCheckpoint,
  type ReplayFixture,
} from "./replay.js";
export {
  isSimulatingAgent,
  simulateAction,
  simulateLine,
  toGameAction,
  type Plan,
  type Simulate,
  type SimulatedLine,
  type SimulatingAgent,
} from "./simulate.js";
export { walkLegalActions } from "./random-walk.js";

export { GameInvariantError, assertGameStateInvariants } from "./invariants.js";
