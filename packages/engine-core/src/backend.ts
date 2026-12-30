export interface NativeEngineBinding {
  init(bundleJson: string, compactAssetsJson?: string | null): void;
  setCompactAssets(compactAssetsJson: string): void;
  registerCards(cardsJson: string): void;
  setPrintedText(textJson: string): void;
  clearPrintedText(): void;
  createGame(inputJson: string): string;
  getLegalActions(stateJson: string, playerId: string): string;
  observe(
    stateJson: string,
    viewer: string,
    legalActionsJson?: string | null,
  ): string;
  applyAction(
    stateJson: string,
    revision: number,
    actionType: string,
    actionId: string,
  ): string;
  assertGameStateInvariants(
    stateJson: string,
    exactDonCount: boolean,
    uniqueIdentities: boolean,
  ): void;
  hashState(valueJson: string): string;
  serviceCreate(inputJson: string, slotKey?: string | null): string;
  serviceObserve(gameId: string, viewer: string): string;
  serviceAct(gameId: string, revision: number, actionId: string): string;
  serviceSimulate(gameId: string, viewer: string, actionId: string): string;
  serviceSave(gameId: string): string;
  serviceRestore(stateJson: string, slotKey?: string | null): string;
  serviceDrop(gameId: string): void;
  currentPower(
    stateJson: string,
    playerId: string,
    instanceId: string,
    includeAttachedDon: boolean,
  ): number;
  effectiveCost(
    stateJson: string,
    playerId: string,
    instanceId: string,
  ): number;
  hasKeyword(
    stateJson: string,
    playerId: string,
    instanceId: string,
    keyword: string,
  ): boolean;
  canAttack(stateJson: string, playerId: string, instanceId: string): boolean;
  couldAttackThisTurn(
    stateJson: string,
    playerId: string,
    instanceId: string,
  ): boolean;
  playCostFromHand(
    stateJson: string,
    playerId: string,
    cardNumber: string,
    printedCost: number,
  ): number;
  battleAttackPower(stateJson: string): number;
  donPowerApplies(stateJson: string, playerId: string): boolean;
  fieldDonCount(stateJson: string, playerId: string): number;
  counterEventPower(
    stateJson: string,
    playerId: string,
    cardNumber: string,
  ): number | null;
  leaderEffectsNegated(stateJson: string, playerId: string): boolean;
  prunedActionsJson(obsJson: string): number[];
  dominancePredicate(
    predicate: string,
    actionJson: string,
    obsJson: string,
  ): boolean;
  compactDecisionJson(
    obsJson: string,
    offeredJson: string,
    rowsJson?: string | null,
    ownDeckJson?: string | null,
    featuresJson?: string | null,
  ): string;
  privilegedFeatures(stateJson: string, seat: string): number[];
  scorerLoad(packJson: string, adapterJson?: string | null): number;
  scorerDrop(handle: number): void;
  scorerScoreDecision(handle: number, decisionJson: string): string;
  scorerChooseFromObs(
    handle: number,
    obsJson: string,
    ownDeckJson?: string | null,
    featuresJson?: string | null,
  ): string;
  serviceScorerChoose(
    gameId: string,
    handle: number,
    playerId?: string | null,
    ownDeckJson?: string | null,
    featuresJson?: string | null,
    searchJson?: string | null,
  ): string;
}

export interface CompactLeaderPriorsSetter {
  (leaderPriors: Record<string, [string, number][]>): void;
}

export interface EngineBootstrap {
  wasmModule: WebAssembly.Module;
  bundleDeflated: Uint8Array;
  assetsDeflated: Uint8Array;
  bundleCardCount: number;
}
