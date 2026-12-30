import { cards } from "@one-piece-sim/cards";
import {
  deckManifests,
  findDeckManifest,
  type DeckManifest,
} from "@one-piece-sim/decks";
import {
  assertGameStateInvariants,
  battleAttackPower,
  createGame,
  currentPower,
  hashState,
  nextInt,
  observe,
  recordDeckTopKnowledge,
  rulesStamp,
  seedRng,
  type ActiveAttack,
  type BoardCard,
  type CardInstance,
  type GameState,
  type RulesStamp,
} from "@one-piece-sim/engine-core";
import { prunedActions } from "@one-piece-sim/agents/scorer";
import type {
  GameObservation,
  LegalAction,
  PlayerId,
  ResolvedDeck,
} from "@one-piece-sim/protocol";
import type { SavedDeck } from "./deck-labels.js";

export type BuilderPhase =
  "main" | "block" | "counter" | "trigger" | "mulligan";
export type BuilderZone =
  "hand" | "board" | "stage" | "life" | "trash" | "deck";

export type GrantableKeywordName =
  | "Rush"
  | "Rush: Character"
  | "Blocker"
  | "Double Attack"
  | "Banish"
  | "Unblockable";

export type LeaderKeywordName =
  "Blocker" | "Double Attack" | "Banish" | "Unblockable";

export const GRANTABLE_KEYWORD_LIST: readonly GrantableKeywordName[] = [
  "Rush",
  "Rush: Character",
  "Blocker",
  "Double Attack",
  "Banish",
  "Unblockable",
];

export const LEADER_KEYWORD_LIST: readonly LeaderKeywordName[] = [
  "Blocker",
  "Double Attack",
  "Banish",
  "Unblockable",
];

export const FALLBACK_DECK_ID = "(Red) Monkey.D.Luffy - Starter Deck 31";
export const MAX_BOARD_SIZE = 5;

export interface BoardCardDraft {
  uid: string;
  cardNumber: string;
  rested: boolean;
  attachedDon: number;
  playedThisTurn: boolean;
  powerMod: number;
  costMod: number;
  cannotAttack: boolean;
  cannotRest: boolean;
  cannotRefresh: boolean;
  blockerDisabled: boolean;
  effectsNegated: boolean;
  activatedThisTurn: boolean;
  keywords: GrantableKeywordName[];
}

export interface StageDraft {
  uid: string;
  cardNumber: string;
  rested: boolean;
  activatedThisTurn: boolean;
}

export interface LifeCardDraft {
  uid: string;
  cardNumber: string;
  faceUp: boolean;
}

export interface ZoneCardDraft {
  uid: string;
  cardNumber: string;
}

export interface LeaderDraft {
  rested: boolean;
  attachedDon: number;
  powerMod: number;
  cannotAttack: boolean;
  activatedThisTurn: boolean;
  keywords: LeaderKeywordName[];
}

export interface TurnHistoryDraft {
  handTrashedThisTurn: boolean;
  characterKoedThisTurn: boolean;
  onPlayNegated: boolean;
  maxEventCostThisTurn: number;
}

export interface PlayerDraft {
  deckId: string;
  leaderOverride: string | null;
  leader: LeaderDraft;
  activeDon: number;
  restedDon: number;
  board: BoardCardDraft[];
  stage: StageDraft | null;
  hand: ZoneCardDraft[];
  life: LifeCardDraft[];
  trash: ZoneCardDraft[];
  deck: ZoneCardDraft[];
  knownOwnDeckTop: boolean;
  knownOpponentDeckTop: boolean;
  history: TurnHistoryDraft;
}

export interface BattleDraft {
  attackerInstanceId: string;
  targetInstanceId: string;
  battleAttackBonus: number;
  counterPower: number;
  blockersDisabled: boolean;
}

export interface BoardBuilderDraft {
  id: string;
  category: string;
  notes: string;
  seed: string;
  turn: number;
  turnPlayer: PlayerId;
  phase: BuilderPhase;
  mulliganPlayer: PlayerId;
  battle: BattleDraft;
  triggerCard: ZoneCardDraft | null;
  triggerInBattle: boolean;
  players: Record<PlayerId, PlayerDraft>;
}

export interface EvalActionSummary {
  index: number;
  actionId: string;
  type: LegalAction["type"];
  summary: string;
}

export interface EvalLabels {
  targetActionIds: string[];
  targetIndices: number[];
  badActionIds: string[];
  badIndices: number[];
}

export interface ExportedDeckInfo {
  deckId: string;
  leader: string;
  cards: Record<string, number>;
}

export interface ExportedEvalState {
  version: 1;
  id: string;
  category: string;
  notes: string;
  createdAt: string;
  rules: RulesStamp;
  draft: BoardBuilderDraft;
  decks: Record<PlayerId, ExportedDeckInfo>;
  state: GameState;
  observation: GameObservation;
  seat: PlayerId;
  offeredActions: EvalActionSummary[];
  labels?: EvalLabels;
}

export interface SynthesizedBattlePreview {
  attackerInstanceId: string;
  targetInstanceId: string;
  attackPower: number;
  defensePower: number;
  counterPower: number;
}

export type SynthesisResult =
  | {
      ok: true;
      state: GameState;
      stateHash: string;
      observation: GameObservation;
      seatObservations: Record<PlayerId, GameObservation>;
      offeredActions: EvalActionSummary[];
      offeredLegalActions: LegalAction[];
      allLegalActions: LegalAction[];
      prunedIndices: Set<number>;
      prunedCount: number;
      warnings: string[];
      decks: Record<PlayerId, ExportedDeckInfo>;
      battlePreview: SynthesizedBattlePreview | null;
    }
  | {
      ok: false;
      error: string;
    };

export interface RandomFillResult {
  draft: BoardBuilderDraft;
  added: number;
  notice?: string;
}

let uidCounter = 0;

export function nextCardUid(prefix = "c"): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter.toString(36)}`;
}

export function otherPlayer(player: PlayerId): PlayerId {
  return player === "p1" ? "p2" : "p1";
}

export function boardInstanceId(seat: PlayerId, index: number): string {
  return `${seat}-board-${index + 1}`;
}

export function createBoardCardDraft(cardNumber: string): BoardCardDraft {
  return {
    uid: nextCardUid("b"),
    cardNumber,
    rested: false,
    attachedDon: 0,
    playedThisTurn: false,
    powerMod: 0,
    costMod: 0,
    cannotAttack: false,
    cannotRest: false,
    cannotRefresh: false,
    blockerDisabled: false,
    effectsNegated: false,
    activatedThisTurn: false,
    keywords: [],
  };
}

export function createStageDraft(cardNumber: string): StageDraft {
  return {
    uid: nextCardUid("s"),
    cardNumber,
    rested: false,
    activatedThisTurn: false,
  };
}

export function createLifeCardDraft(
  cardNumber: string,
  faceUp = false,
): LifeCardDraft {
  return {
    uid: nextCardUid("l"),
    cardNumber,
    faceUp,
  };
}

export function createZoneCardDraft(cardNumber: string): ZoneCardDraft {
  return {
    uid: nextCardUid("z"),
    cardNumber,
  };
}

export function emptyPlayerDraft(deckId: string): PlayerDraft {
  return {
    deckId,
    leaderOverride: null,
    leader: {
      rested: false,
      attachedDon: 0,
      powerMod: 0,
      cannotAttack: false,
      activatedThisTurn: false,
      keywords: [],
    },
    activeDon: 0,
    restedDon: 0,
    board: [],
    stage: null,
    hand: [],
    life: [],
    trash: [],
    deck: [],
    knownOwnDeckTop: false,
    knownOpponentDeckTop: false,
    history: {
      handTrashedThisTurn: false,
      characterKoedThisTurn: false,
      onPlayNegated: false,
      maxEventCostThisTurn: 0,
    },
  };
}

export function resolvePlayerDeck(
  playerDraft: Pick<PlayerDraft, "deckId" | "leaderOverride">,
  savedDecks: Record<string, SavedDeck>,
): DeckManifest {
  const base =
    savedDecks[playerDraft.deckId]?.deck ??
    findDeckManifest(playerDraft.deckId) ??
    deckManifests[FALLBACK_DECK_ID]!;
  if (playerDraft.leaderOverride && cards.get(playerDraft.leaderOverride)) {
    return {
      ...base,
      leader: playerDraft.leaderOverride,
      cards: { ...base.cards },
    };
  }
  return {
    ...base,
    cards: { ...base.cards },
  };
}

function expandDeckCards(manifest: DeckManifest): string[] {
  const out: string[] = [];
  for (const [cardNumber, qty] of Object.entries(manifest.cards)) {
    if (!cards.get(cardNumber)) continue;
    for (let i = 0; i < qty; i += 1) out.push(cardNumber);
  }
  return out;
}

export function totalPlacedCards(player: PlayerDraft): number {
  return (
    player.hand.length +
    player.board.length +
    (player.stage ? 1 : 0) +
    player.life.length +
    player.trash.length +
    player.deck.length
  );
}

export function totalPlacedDon(player: PlayerDraft): number {
  return (
    player.activeDon +
    player.restedDon +
    player.leader.attachedDon +
    player.board.reduce((sum, card) => sum + card.attachedDon, 0)
  );
}

export function remainingDeckCounts(
  player: PlayerDraft,
  manifest: DeckManifest,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [cardNumber, qty] of Object.entries(manifest.cards)) {
    if (!cards.get(cardNumber)) continue;
    counts.set(cardNumber, qty);
  }
  const subtract = (cardNumber: string): void => {
    const cur = counts.get(cardNumber);
    if (cur === undefined) return;
    counts.set(cardNumber, Math.max(0, cur - 1));
  };
  for (const c of player.hand) subtract(c.cardNumber);
  for (const c of player.board) subtract(c.cardNumber);
  if (player.stage) subtract(player.stage.cardNumber);
  for (const c of player.life) subtract(c.cardNumber);
  for (const c of player.trash) subtract(c.cardNumber);
  for (const c of player.deck) subtract(c.cardNumber);
  return counts;
}

export function remainingDeckPool(
  player: PlayerDraft,
  manifest: DeckManifest,
): string[] {
  const counts = remainingDeckCounts(player, manifest);
  const pool: string[] = [];
  for (const [cardNumber, qty] of counts) {
    for (let i = 0; i < qty; i += 1) pool.push(cardNumber);
  }
  return pool;
}

export function expectedDonForTurn(
  turn: number,
  seat: PlayerId,
  turnPlayer: PlayerId,
): number {
  const safeTurn = Math.max(1, Math.trunc(turn));
  const firstPlayer = safeTurn % 2 === 1 ? turnPlayer : otherPlayer(turnPlayer);
  if (seat === firstPlayer) {
    if (safeTurn === 1) return 1;
    return Math.min(10, Math.ceil(safeTurn / 2) * 2 - 1);
  }
  return Math.min(10, Math.floor(safeTurn / 2) * 2);
}

export function autoDonForTurn(
  draft: BoardBuilderDraft,
  seat: PlayerId,
): BoardBuilderDraft {
  const next = structuredClone(draft);
  const player = next.players[seat];
  const leaderDef = cards.get(player.leaderOverride ?? "");
  const donMax = leaderDef ? cards.facts(leaderDef.cardNumber).donDeckSize : 10;
  const target = Math.min(
    donMax,
    expectedDonForTurn(next.turn, seat, next.turnPlayer),
  );
  const attached =
    player.leader.attachedDon +
    player.board.reduce((sum, card) => sum + card.attachedDon, 0);
  const remainder = Math.max(0, target - attached);
  if (seat === next.turnPlayer) {
    player.activeDon = remainder;
    player.restedDon = 0;
  } else {
    player.activeDon = 0;
    player.restedDon = remainder;
  }
  return next;
}

export function createDefaultDraft(
  p1DeckId: string,
  p2DeckId: string,
  savedDecks: Record<string, SavedDeck>,
): BoardBuilderDraft {
  const resolvedP1 =
    savedDecks[p1DeckId] || findDeckManifest(p1DeckId)
      ? p1DeckId
      : FALLBACK_DECK_ID;
  const resolvedP2 =
    savedDecks[p2DeckId] || findDeckManifest(p2DeckId)
      ? p2DeckId
      : FALLBACK_DECK_ID;
  let draft: BoardBuilderDraft = {
    id: "eval-state-1",
    category: "sequencing",
    notes: "",
    seed: "eval-seed-1",
    turn: 7,
    turnPlayer: "p1",
    phase: "main",
    mulliganPlayer: "p1",
    battle: {
      attackerInstanceId: "p1-leader",
      targetInstanceId: "p2-leader",
      battleAttackBonus: 0,
      counterPower: 0,
      blockersDisabled: false,
    },
    triggerCard: null,
    triggerInBattle: true,
    players: {
      p1: emptyPlayerDraft(resolvedP1),
      p2: emptyPlayerDraft(resolvedP2),
    },
  };
  draft = autoDonForTurn(draft, "p1");
  draft = autoDonForTurn(draft, "p2");
  return draft;
}

function deterministicShuffle<T>(items: readonly T[], seedString: string): T[] {
  const out = [...items];
  let rng = seedRng(seedString);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const step = nextInt(rng, i + 1);
    rng = step.state;
    const j = step.value;
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

function drawFromPool(
  primary: string[],
  fallback: string[],
  count: number,
  seedString: string,
): string[] {
  if (count <= 0) return [];
  const shuffledPrimary = deterministicShuffle(primary, `${seedString}:p`);
  if (shuffledPrimary.length >= count) {
    return shuffledPrimary.slice(0, count);
  }
  const picked = [...shuffledPrimary];
  const need = count - picked.length;
  if (fallback.length === 0) return picked;
  let rng = seedRng(`${seedString}:f`);
  for (let i = 0; i < need; i += 1) {
    const step = nextInt(rng, fallback.length);
    rng = step.state;
    picked.push(fallback[step.value]!);
  }
  return picked;
}

export function randomFillSection(
  draft: BoardBuilderDraft,
  seat: PlayerId,
  zone: BuilderZone,
  count: number,
  savedDecks: Record<string, SavedDeck>,
  rollCounter: number,
): RandomFillResult {
  const next = structuredClone(draft);
  const player = next.players[seat];
  const manifest = resolvePlayerDeck(player, savedDecks);
  const pool = remainingDeckPool(player, manifest);
  const fullDeck = expandDeckCards(manifest);
  const rollSeed = `${next.seed || "state-builder"}:roll:${rollCounter}:${seat}:${zone}`;
  const requested = Math.max(0, Math.trunc(count));

  if (zone === "board") {
    const room = MAX_BOARD_SIZE - player.board.length;
    if (room <= 0) {
      return {
        draft: next,
        added: 0,
        notice: "Board is already full (5 Characters max).",
      };
    }
    const drawCount = Math.min(room, requested);
    const poolChars = pool.filter(
      (cn) => cards.get(cn)?.category === "character",
    );
    const allChars = fullDeck.filter(
      (cn) => cards.get(cn)?.category === "character",
    );
    const chosen = drawFromPool(poolChars, allChars, drawCount, rollSeed);
    if (chosen.length === 0) {
      return {
        draft: next,
        added: 0,
        notice: "This deck has no Character cards.",
      };
    }
    for (const cn of chosen) {
      player.board.push(createBoardCardDraft(cn));
    }
    return { draft: next, added: chosen.length };
  }

  if (zone === "stage") {
    const poolStages = pool.filter((cn) => cards.get(cn)?.category === "stage");
    const allStages = fullDeck.filter(
      (cn) => cards.get(cn)?.category === "stage",
    );
    const chosen = drawFromPool(poolStages, allStages, 1, rollSeed);
    if (chosen.length === 0) {
      return {
        draft: next,
        added: 0,
        notice: "This deck has no Stage cards.",
      };
    }
    player.stage = createStageDraft(chosen[0]!);
    return { draft: next, added: 1 };
  }

  const chosen = drawFromPool(pool, fullDeck, requested, rollSeed);
  if (zone === "hand") {
    for (const cn of chosen) player.hand.push(createZoneCardDraft(cn));
  } else if (zone === "life") {
    for (const cn of chosen) player.life.push(createLifeCardDraft(cn, false));
  } else if (zone === "trash") {
    for (const cn of chosen) player.trash.push(createZoneCardDraft(cn));
  } else {
    for (const cn of chosen) player.deck.push(createZoneCardDraft(cn));
  }
  return { draft: next, added: chosen.length };
}

export function randomTriggerCard(
  draft: BoardBuilderDraft,
  savedDecks: Record<string, SavedDeck>,
  rollCounter: number,
): RandomFillResult {
  const next = structuredClone(draft);
  const defender = otherPlayer(next.turnPlayer);
  const player = next.players[defender];
  const manifest = resolvePlayerDeck(player, savedDecks);
  const pool = remainingDeckPool(player, manifest);
  const fullDeck = expandDeckCards(manifest);
  const poolTriggers = pool.filter((cn) => cards.get(cn)?.rules.hasTrigger);
  const allTriggers = fullDeck.filter((cn) => cards.get(cn)?.rules.hasTrigger);
  const seed = `${next.seed || "state-builder"}:roll:${rollCounter}:trigger`;
  const chosen = drawFromPool(
    poolTriggers.length > 0 ? poolTriggers : allTriggers,
    allTriggers.length > 0 ? allTriggers : fullDeck,
    1,
    seed,
  );
  if (chosen.length === 0) {
    return { draft: next, added: 0, notice: "No eligible trigger card found." };
  }
  next.triggerCard = createZoneCardDraft(chosen[0]!);
  return { draft: next, added: 1 };
}

export function fillRemainingDeck(
  draft: BoardBuilderDraft,
  seat: PlayerId,
  savedDecks: Record<string, SavedDeck>,
  rollCounter: number,
): RandomFillResult {
  const next = structuredClone(draft);
  const player = next.players[seat];
  const manifest = resolvePlayerDeck(player, savedDecks);
  const pool = remainingDeckPool(player, manifest);
  if (pool.length === 0) {
    return {
      draft: next,
      added: 0,
      notice: "All 50 deck cards are already placed.",
    };
  }
  const shuffled = deterministicShuffle(
    pool,
    `${next.seed || "state-builder"}:fill:${rollCounter}:${seat}`,
  );
  for (const cn of shuffled) player.deck.push(createZoneCardDraft(cn));
  return { draft: next, added: shuffled.length };
}

export function randomizeMidgameBoard(
  draft: BoardBuilderDraft,
  savedDecks: Record<string, SavedDeck>,
  rollCounter: number,
): BoardBuilderDraft {
  let next = structuredClone(draft);
  next.turn = Math.max(5, next.turn);
  next.phase = "main";
  let step = rollCounter * 10;

  for (const seat of ["p1", "p2"] as const) {
    const p = next.players[seat];
    p.board = [];
    p.stage = null;
    p.hand = [];
    p.life = [];
    p.trash = [];
    p.deck = [];
    p.leader.rested = false;
    p.leader.attachedDon = 0;
    p.leader.powerMod = 0;
    p.leader.cannotAttack = false;
    p.leader.activatedThisTurn = false;
    p.leader.keywords = [];

    const manifest = resolvePlayerDeck(p, savedDecks);
    const leaderLife = cards.get(manifest.leader)?.cost ?? 5;
    const rng = nextInt(seedRng(`${next.seed}:mid:${rollCounter}:${seat}`), 2);
    const lifeCount = Math.max(1, leaderLife - 2);
    const boardCount = 2 + rng.value;
    const handCount = 4 + (1 - rng.value);
    const trashCount = 5;

    next = randomFillSection(
      next,
      seat,
      "life",
      lifeCount,
      savedDecks,
      ++step,
    ).draft;
    next = randomFillSection(
      next,
      seat,
      "board",
      boardCount,
      savedDecks,
      ++step,
    ).draft;
    next = randomFillSection(
      next,
      seat,
      "hand",
      handCount,
      savedDecks,
      ++step,
    ).draft;
    next = randomFillSection(
      next,
      seat,
      "trash",
      trashCount,
      savedDecks,
      ++step,
    ).draft;
    next = fillRemainingDeck(next, seat, savedDecks, ++step).draft;
    next = autoDonForTurn(next, seat);
  }
  return next;
}

function flipInstanceId(id: string): string {
  if (id.startsWith("p1-")) return `p2-${id.slice(3)}`;
  if (id.startsWith("p2-")) return `p1-${id.slice(3)}`;
  return id;
}

export function swapPlayers(draft: BoardBuilderDraft): BoardBuilderDraft {
  const next = structuredClone(draft);
  const oldP1 = next.players.p1;
  next.players.p1 = next.players.p2;
  next.players.p2 = oldP1;
  next.turnPlayer = otherPlayer(next.turnPlayer);
  next.mulliganPlayer = otherPlayer(next.mulliganPlayer);
  next.battle = {
    ...next.battle,
    attackerInstanceId: flipInstanceId(next.battle.attackerInstanceId),
    targetInstanceId: flipInstanceId(next.battle.targetInstanceId),
  };
  return next;
}

function resolveBattleTarget(
  state: GameState,
  requested: string,
  owner: PlayerId,
): string {
  const leaderId = `${owner}-leader`;
  if (requested === leaderId) return leaderId;
  if (state.players[owner].board.some((c) => c.instanceId === requested)) {
    return requested;
  }
  return leaderId;
}

function toResolvedDeck(manifest: DeckManifest, deckId: string): ResolvedDeck {
  return {
    leader: manifest.leader,
    cards: expandDeckCards(manifest),
    seedKey: deckId,
  };
}

export function synthesizeEngineState(
  draft: BoardBuilderDraft,
  savedDecks: Record<string, SavedDeck>,
): SynthesisResult {
  try {
    const p1Manifest = resolvePlayerDeck(draft.players.p1, savedDecks);
    const p2Manifest = resolvePlayerDeck(draft.players.p2, savedDecks);
    const p1Resolved = toResolvedDeck(p1Manifest, draft.players.p1.deckId);
    const p2Resolved = toResolvedDeck(p2Manifest, draft.players.p2.deckId);
    const turn = Math.max(1, Math.trunc(draft.turn));
    const startingPlayer: PlayerId =
      turn % 2 === 1 ? draft.turnPlayer : otherPlayer(draft.turnPlayer);

    const state = createGame({
      gameId: draft.id.trim() || "state-builder",
      p1: p1Resolved,
      p2: p2Resolved,
      seed: draft.seed.trim() || "state-builder",
      startingPlayer,
    });

    state.turn = turn;
    state.turnPlayerId = draft.turnPlayer;
    state.revision = 0;
    state.pendingEffect = null;
    state.pendingEffectResume = null;
    state.donReturn = null;
    state.pendingTrigger = null;
    state.activeAttack = null;
    state.oncePerTurn = [];
    delete state.negatedEffects;
    delete state.handTrashedByEffectOnTurn;
    delete state.characterKoedOnTurn;
    delete state.eventsActivatedOnTurn;

    const warnings: string[] = [];
    const handTrashed: { p1?: number; p2?: number } = {};
    const characterKoed: { p1?: number; p2?: number } = {};
    const eventsActivated: { turn: number; p1?: number; p2?: number } = {
      turn,
    };
    let hasHandTrashed = false;
    let hasCharacterKoed = false;
    let hasEventsActivated = false;

    for (const seat of ["p1", "p2"] as const) {
      const pDraft = draft.players[seat];
      const manifest = seat === "p1" ? p1Manifest : p2Manifest;
      const target = state.players[seat];
      const leaderDef = cards.get(manifest.leader);
      if (!leaderDef) {
        return {
          ok: false,
          error: `Unknown Leader card for ${seat.toUpperCase()}: ${manifest.leader}`,
        };
      }

      if (pDraft.board.length > MAX_BOARD_SIZE) {
        return {
          ok: false,
          error: `${seat.toUpperCase()} board exceeds ${MAX_BOARD_SIZE} Characters.`,
        };
      }

      target.leaderCardNumber = manifest.leader;
      target.leaderRested = pDraft.leader.rested;
      target.leaderPowerModifiers =
        pDraft.leader.powerMod !== 0
          ? [{ amount: pDraft.leader.powerMod, expiresAtTurn: turn }]
          : [];
      delete target.leaderCannotAttackUntilTurn;
      delete target.leaderBlockerUntilTurn;
      delete target.leaderDoubleAttackUntilTurn;
      delete target.leaderBanishUntilTurn;
      delete target.leaderUnblockableUntilTurn;
      delete target.onPlayNegatedUntilTurn;
      delete target.knownOwnDeckTop;
      delete target.knownOpponentDeckTop;

      if (pDraft.leader.cannotAttack) {
        target.leaderCannotAttackUntilTurn = turn;
      }
      const lkw = new Set(pDraft.leader.keywords);
      if (lkw.has("Blocker")) target.leaderBlockerUntilTurn = turn;
      if (lkw.has("Double Attack")) target.leaderDoubleAttackUntilTurn = turn;
      if (lkw.has("Banish")) target.leaderBanishUntilTurn = turn;
      if (lkw.has("Unblockable")) target.leaderUnblockableUntilTurn = turn;

      if (pDraft.leader.activatedThisTurn) {
        state.oncePerTurn.push(
          `${turn}:${seat}:${seat}-leader:activate-main`,
          `${turn}:${seat}:${seat}-leader:on-opponent-attack`,
          `${turn}:${seat}:${seat}-leader:leader-watcher`,
        );
        if (manifest.leader === "OP15-058") {
          state.oncePerTurn.push(`${turn}:${seat}:enel-leader`);
        }
      }

      const donTotalNeeded = totalPlacedDon(pDraft);
      const standardDonSize = cards.facts(manifest.leader).donDeckSize;
      const poolSize = Math.max(standardDonSize, donTotalNeeded);
      const donPool = Array.from(
        { length: poolSize },
        (_, i) => `${seat}-don-${i + 1}`,
      );
      const takeDon = (n: number): string[] =>
        donPool.splice(0, Math.max(0, Math.trunc(n)));

      target.leaderAttachedDon = takeDon(pDraft.leader.attachedDon);

      target.board = pDraft.board.map((card, idx): BoardCard => {
        const instanceId = boardInstanceId(seat, idx);
        const kws = new Set(card.keywords);
        if (card.effectsNegated) {
          state.negatedEffects = [
            ...(state.negatedEffects ?? []),
            { instanceId, expiresAtTurn: turn },
          ];
        }
        if (card.activatedThisTurn) {
          state.oncePerTurn.push(
            `${turn}:${seat}:${instanceId}:activate-main`,
            `${turn}:${seat}:${instanceId}:on-opponent-attack`,
            `${turn}:${seat}:${instanceId}:leader-watcher`,
          );
        }
        return {
          instanceId,
          cardNumber: card.cardNumber,
          rested: card.rested,
          attachedDon: takeDon(card.attachedDon),
          playedTurn: card.playedThisTurn ? turn : Math.max(1, turn - 1),
          ...(card.powerMod !== 0
            ? {
                powerModifiers: [
                  { amount: card.powerMod, expiresAtTurn: turn },
                ],
              }
            : {}),
          ...(card.costMod !== 0
            ? { costModifiers: [{ amount: card.costMod, expiresAtTurn: turn }] }
            : {}),
          ...(card.cannotAttack ? { cannotAttackUntilTurn: turn } : {}),
          ...(card.cannotRest ? { cannotRestUntilTurn: turn } : {}),
          ...(card.cannotRefresh ? { cannotRefreshUntilTurn: turn + 2 } : {}),
          ...(card.blockerDisabled ? { blockerDisabledUntilTurn: turn } : {}),
          ...(kws.has("Rush") ? { rushUntilTurn: turn } : {}),
          ...(kws.has("Rush: Character")
            ? { rushCharacterUntilTurn: turn }
            : {}),
          ...(kws.has("Blocker") ? { blockerUntilTurn: turn } : {}),
          ...(kws.has("Double Attack") ? { doubleAttackUntilTurn: turn } : {}),
          ...(kws.has("Banish") ? { banishUntilTurn: turn } : {}),
          ...(kws.has("Unblockable") ? { unblockableUntilTurn: turn } : {}),
        };
      });

      target.stage = pDraft.stage
        ? {
            instanceId: `${seat}-stage`,
            cardNumber: pDraft.stage.cardNumber,
            rested: pDraft.stage.rested,
          }
        : null;
      if (pDraft.stage?.activatedThisTurn) {
        state.oncePerTurn.push(`${turn}:${seat}:${seat}-stage:activate-main`);
      }

      target.hand = pDraft.hand.map((c, idx) => ({
        instanceId: `${seat}-hand-${idx + 1}`,
        cardNumber: c.cardNumber,
      }));

      target.life = pDraft.life.map((c, idx) => ({
        instanceId: `${seat}-life-${idx + 1}`,
        cardNumber: c.cardNumber,
        ...(c.faceUp ? { faceUp: true } : {}),
      }));

      target.trash = pDraft.trash.map((c, idx) => ({
        instanceId: `${seat}-trash-${idx + 1}`,
        cardNumber: c.cardNumber,
      }));

      target.deck = pDraft.deck.map((c, idx) => ({
        instanceId: `${seat}-deck-${idx + 1}`,
        cardNumber: c.cardNumber,
      }));

      target.activeDon = takeDon(pDraft.activeDon);
      target.restedDon = takeDon(pDraft.restedDon);
      target.donDeck = donPool;

      if (draft.phase === "mulligan") {
        if (seat === draft.mulliganPlayer) {
          target.mulliganDecision = "pending";
        } else if (seat === startingPlayer) {
          target.mulliganDecision = "keep";
        } else {
          target.mulliganDecision = "pending";
        }
      } else {
        target.mulliganDecision = "keep";
      }

      if (pDraft.history.handTrashedThisTurn) {
        handTrashed[seat] = turn;
        hasHandTrashed = true;
      }
      if (pDraft.history.characterKoedThisTurn) {
        characterKoed[seat] = turn;
        hasCharacterKoed = true;
      }
      if (pDraft.history.onPlayNegated) {
        target.onPlayNegatedUntilTurn = turn;
      }
      if (pDraft.history.maxEventCostThisTurn > 0) {
        eventsActivated[seat] = Math.trunc(pDraft.history.maxEventCostThisTurn);
        hasEventsActivated = true;
      }

      const cardCount = totalPlacedCards(pDraft);
      if (cardCount !== 50) {
        warnings.push(
          `${seat.toUpperCase()} has ${cardCount}/50 cards placed across zones.`,
        );
      }
      if (donTotalNeeded !== standardDonSize) {
        warnings.push(
          `${seat.toUpperCase()} has ${donTotalNeeded}/${standardDonSize} DON!! on field (remaining ${donPool.length} in DON!! deck).`,
        );
      }
    }

    if (hasHandTrashed) state.handTrashedByEffectOnTurn = handTrashed;
    if (hasCharacterKoed) state.characterKoedOnTurn = characterKoed;
    if (hasEventsActivated) state.eventsActivatedOnTurn = eventsActivated;

    // Apply deck-top knowledge after both decks are populated.
    for (const seat of ["p1", "p2"] as const) {
      const pDraft = draft.players[seat];
      if (pDraft.knownOwnDeckTop && state.players[seat].deck.length > 0) {
        recordDeckTopKnowledge(state, seat, seat);
      }
      const opp = otherPlayer(seat);
      if (pDraft.knownOpponentDeckTop && state.players[opp].deck.length > 0) {
        recordDeckTopKnowledge(state, seat, opp);
      }
    }

    const attackerPlayer = draft.turnPlayer;
    const defenderPlayer = otherPlayer(draft.turnPlayer);
    const buildBattle = (): ActiveAttack => {
      const attackerInstanceId = resolveBattleTarget(
        state,
        draft.battle.attackerInstanceId,
        attackerPlayer,
      );
      const targetInstanceId = resolveBattleTarget(
        state,
        draft.battle.targetInstanceId,
        defenderPlayer,
      );
      return {
        attackerPlayerId: attackerPlayer,
        defenderPlayerId: defenderPlayer,
        attackerInstanceId,
        targetInstanceId,
        battleAttackBonus: Math.trunc(draft.battle.battleAttackBonus),
        counterPower: Math.trunc(draft.battle.counterPower),
        ...(draft.battle.blockersDisabled ? { blockersDisabled: true } : {}),
      };
    };

    let builtAttack: ActiveAttack | null = null;
    if (draft.phase === "mulligan") {
      state.phase = "mulligan";
      state.activePlayer = draft.mulliganPlayer;
    } else if (draft.phase === "main") {
      state.phase = "main";
      state.activePlayer = draft.turnPlayer;
    } else if (draft.phase === "block" || draft.phase === "counter") {
      state.phase = draft.phase;
      state.activePlayer = defenderPlayer;
      builtAttack = buildBattle();
      state.activeAttack = builtAttack;
    } else {
      const defManifest = defenderPlayer === "p1" ? p1Manifest : p2Manifest;
      const fallbackTrigger =
        draft.players[defenderPlayer].deck.find(
          (c) => cards.get(c.cardNumber)?.rules.hasTrigger,
        )?.cardNumber ??
        Object.keys(defManifest.cards).find(
          (cn) => cards.get(cn)?.rules.hasTrigger,
        ) ??
        Object.keys(defManifest.cards)[0] ??
        "ST31-003";
      const triggerCardNumber =
        draft.triggerCard && cards.get(draft.triggerCard.cardNumber)
          ? draft.triggerCard.cardNumber
          : fallbackTrigger;
      const triggerInstance: CardInstance = {
        instanceId: `${defenderPlayer}-trigger`,
        cardNumber: triggerCardNumber,
      };
      state.phase = "trigger";
      state.activePlayer = defenderPlayer;
      if (draft.triggerInBattle) {
        builtAttack = buildBattle();
        state.activeAttack = builtAttack;
        state.pendingTrigger = {
          playerId: defenderPlayer,
          card: triggerInstance,
        };
      } else {
        state.pendingTrigger = {
          playerId: defenderPlayer,
          card: triggerInstance,
          resume: { phase: "main", playerId: draft.turnPlayer },
        };
      }
      if (!draft.triggerCard) {
        warnings.push(
          `No trigger card picked — defaulted to ${triggerCardNumber}.`,
        );
      }
    }

    assertGameStateInvariants(state, { exactDonCount: false });
    const observation = observe(state, state.activePlayer);
    const seatObservations: Record<PlayerId, GameObservation> = {
      p1: state.activePlayer === "p1" ? observation : observe(state, "p1"),
      p2: state.activePlayer === "p2" ? observation : observe(state, "p2"),
    };
    const prunedIndices = prunedActions(observation);
    const offeredLegalActions: LegalAction[] = [];
    const offeredActions: EvalActionSummary[] = [];
    for (let i = 0; i < observation.legalActions.length; i += 1) {
      if (prunedIndices.has(i)) continue;
      const action = observation.legalActions[i]!;
      offeredLegalActions.push(action);
      offeredActions.push({
        index: offeredActions.length,
        actionId: action.actionId,
        type: action.type,
        summary: action.summary,
      });
    }

    let battlePreview: SynthesizedBattlePreview | null = null;
    const atk: ActiveAttack | null = builtAttack;
    if (atk) {
      const attackPower = battleAttackPower(state);
      const defensePower =
        currentPower(state, atk.defenderPlayerId, atk.targetInstanceId, false) +
        atk.counterPower;
      battlePreview = {
        attackerInstanceId: atk.attackerInstanceId,
        targetInstanceId: atk.targetInstanceId,
        attackPower,
        defensePower,
        counterPower: atk.counterPower,
      };
    }

    return {
      ok: true,
      state,
      stateHash: hashState(state),
      observation,
      seatObservations,
      offeredActions,
      offeredLegalActions,
      allLegalActions: observation.legalActions,
      prunedIndices,
      prunedCount: prunedIndices.size,
      warnings,
      decks: {
        p1: {
          deckId: draft.players.p1.deckId,
          leader: p1Manifest.leader,
          cards: { ...p1Manifest.cards },
        },
        p2: {
          deckId: draft.players.p2.deckId,
          leader: p2Manifest.leader,
          cards: { ...p2Manifest.cards },
        },
      },
      battlePreview,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function buildEvalLabels(
  offeredActions: readonly EvalActionSummary[],
  goodActionIds: readonly string[],
  badActionIds: readonly string[],
): EvalLabels | undefined {
  const goodSet = new Set(goodActionIds);
  const badSet = new Set(badActionIds);
  const targetActionIds: string[] = [];
  const targetIndices: number[] = [];
  const badIds: string[] = [];
  const badIndices: number[] = [];
  for (const action of offeredActions) {
    if (goodSet.has(action.actionId)) {
      targetActionIds.push(action.actionId);
      targetIndices.push(action.index);
    }
    if (badSet.has(action.actionId)) {
      badIds.push(action.actionId);
      badIndices.push(action.index);
    }
  }
  if (targetActionIds.length === 0 && badIds.length === 0) return undefined;
  return {
    targetActionIds,
    targetIndices,
    badActionIds: badIds,
    badIndices,
  };
}

export function buildExportedEvalState(
  draft: BoardBuilderDraft,
  synthesis: Extract<SynthesisResult, { ok: true }>,
  goodActionIds: readonly string[] = [],
  badActionIds: readonly string[] = [],
): ExportedEvalState {
  const labels = buildEvalLabels(
    synthesis.offeredActions,
    goodActionIds,
    badActionIds,
  );
  return {
    version: 1,
    id: draft.id.trim() || `eval-state-${synthesis.stateHash.slice(0, 8)}`,
    category: draft.category.trim() || "custom",
    notes: draft.notes,
    createdAt: new Date().toISOString(),
    rules: rulesStamp(),
    draft: structuredClone(draft),
    decks: synthesis.decks,
    state: synthesis.state,
    observation: synthesis.observation,
    seat: synthesis.observation.activePlayer,
    offeredActions: synthesis.offeredActions,
    ...(labels ? { labels } : {}),
  };
}

export function serializeEvalStateJson(entry: ExportedEvalState): string {
  return `${JSON.stringify(entry, null, 2)}\n`;
}

function isExportedEvalState(value: unknown): value is ExportedEvalState {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.version === 1 &&
    typeof obj.id === "string" &&
    typeof obj.draft === "object" &&
    obj.draft !== null &&
    typeof obj.state === "object" &&
    obj.state !== null &&
    Array.isArray(obj.offeredActions)
  );
}

export function parseImportedEvalState(rawText: string): ExportedEvalState {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error("The imported file is empty.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(
      `Invalid evaluation state file: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!isExportedEvalState(parsed)) {
    throw new Error("Unrecognized evaluation state JSON format.");
  }
  return parsed;
}

export function validatePlayableState(state: GameState): string | null {
  try {
    assertGameStateInvariants(state);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
