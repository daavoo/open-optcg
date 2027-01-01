import {
  deckManifests,
  findDeckManifest,
  SEALED_LEADER,
  type DeckManifest,
} from "@one-piece-sim/decks";
import type { GameState } from "@one-piece-sim/engine-core";
import type { PlayerId } from "@one-piece-sim/protocol";
import { closeCatalogMenus, EMPTY_CATALOG_FILTER } from "./catalog.js";
import { hydrateIcons } from "./icons.js";
import {
  bindCardDetailDialog,
  bindImportDialog,
  renderCardDetailDialog,
  renderImportDialog,
  toggleAppDialog,
  type ObservedPowerDetails,
} from "./dialogs.js";
import { valueOfOptional } from "./dom.js";
import { escapeHtml } from "./card-text.js";
import {
  deckLabel,
  deckLeaderName,
  leaderColors,
  type SavedDeck,
} from "./deck-labels.js";
import {
  BrowserGameController,
  type MatchConfig,
  type SavedMatch,
} from "./controller.js";
import { inspectExportedMatch, type RawLlmRecord } from "./diagnostics.js";
import { parseScorerReview, type ScorerReview } from "./scorer-review.js";
import { forgetMatch, rememberMatch, resumableMatch } from "./match-resume.js";
import { rememberedSetupDecks, rememberSetupDecks } from "./setup-decks.js";
import { replayTurnStarts, replayViewer, takeoverConfig } from "./replay.js";
import { beginSimulation } from "./simulate.js";
import { settleTurnOrder } from "./turn-order.js";
import { boardViewer } from "./viewer.js";
import { loadBuiltInPrintedText } from "./assets.js";
import { loadPrintedText, onPrintedTextChange } from "@one-piece-sim/cards";
import { initEngine } from "@one-piece-sim/engine-core";
import * as analyticsScreen from "./screens/analytics.js";
import type { AnalyticsContext, AnalyticsState } from "./screens/analytics.js";
import * as editorScreen from "./screens/editor.js";
import type { EditorContext, EditorState } from "./screens/editor.js";
import * as sealedScreen from "./screens/sealed.js";
import { playHeadlessTables } from "./swiss-tables.js";
import type { SealedContext, SealedState } from "./screens/sealed.js";
import * as homeScreen from "./screens/home.js";
import * as ladderScreen from "./screens/ladder.js";
import type {
  LadderContext,
  LadderMode,
  LadderScreenState,
} from "./screens/ladder.js";
import {
  casualDeal,
  clockFace,
  forgetPlayerKey,
  HumanClock,
  ladderApi,
  ladderConfig,
  ladderMatchConfig,
  playerKey,
  type LadderDeal,
} from "./ladder.js";
import type { HomeContext } from "./screens/home.js";
import {
  learnedModelIsFetched,
  learnedModelText,
  sendLearnedModel,
} from "./learned-model.js";
import { createMainWorker } from "./worker-sources.js";
import * as setupScreen from "./screens/setup.js";
import type { SeatPilot, SetupContext } from "./screens/setup.js";
import * as replayScreen from "./screens/replay-screen.js";
import * as stateBuilderScreen from "./screens/state-builder.js";
import type {
  StateBuilderContext,
  StateBuilderScreenState,
} from "./screens/state-builder.js";
import { resolvePlayerDeck } from "./state-builder.js";
import * as tournamentScreen from "./screens/tournament.js";
import type {
  TournamentContext,
  TournamentState,
} from "./screens/tournament.js";
import { bestDeckForLeader, META_LEADER_SHARES } from "./meta-distribution.js";
import { createBattleScreen, type BattleContext } from "./screens/battle.js";
import {
  initialBattleState,
  type BattleState,
} from "./screens/battle-state.js";

const appElement = document.querySelector<HTMLDivElement>("#app");
if (!appElement) throw new Error("MISSING_APP_ROOT");
const app: HTMLDivElement = appElement;

/**
 * Root wiring for the screen modules under `screens/`: owns shared state,
 * routes between screens, and passes each screen its slice and context.
 */

/**
 * Named decks the user saved from the deck editor, keyed by their `CUSTOM-`
 * id. Every save is written to localStorage, so a deck outlives the session
 * and shows up as an option in the deck selects next time the page opens.
 */
const SAVED_DECKS_KEY = "open-optcg.saved-decks";
const SAVED_DECK_ID_COUNTER_KEY = "open-optcg.saved-decks.counter";

function loadSavedDecks(): Record<string, SavedDeck> {
  try {
    const raw = localStorage.getItem(SAVED_DECKS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const decks: Record<string, SavedDeck> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (
        !id.startsWith("CUSTOM-") ||
        typeof value !== "object" ||
        value === null
      )
        continue;
      const entry = value as {
        name?: unknown;
        deck?: unknown;
      };
      if (typeof entry.name !== "string") continue;
      const deck = entry.deck;
      if (typeof deck !== "object" || deck === null) continue;
      const manifest = deck as {
        id?: unknown;
        leader?: unknown;
        cards?: unknown;
      };
      if (
        typeof manifest.id !== "string" ||
        typeof manifest.leader !== "string" ||
        typeof manifest.cards !== "object" ||
        manifest.cards === null
      )
        continue;
      decks[id] = {
        name: entry.name,
        deck: manifest as DeckManifest,
      };
    }
    return decks;
  } catch {
    return {};
  }
}

function persistSavedDecks(): void {
  try {
    localStorage.setItem(SAVED_DECKS_KEY, JSON.stringify(store.savedDecks));
  } catch {
    // Storage full or blocked — the deck still works for this session.
  }
}

/** Where each seat starts, and where it falls back to when the deck it was
    set to is deleted. */
const DEFAULT_SETUP_DECKS: Record<PlayerId, string> = {
  p1: "ST21-001#20",
  p2: "OP10-099#12",
};

/**
 * Forget a deck the player saved.
 *
 * A seat set to it cannot stay there -- the deck is about to stop existing --
 * so it falls back to that seat's default, and the analytics page forgets the
 * games it played: their results are about a deck nobody can open again.
 */
function deleteSavedDeck(deckId: string): void {
  if (!store.savedDecks[deckId]) return;
  // In place, not a fresh object: every screen's context holds a reference to
  // this same record, so reassigning it would leave them all on the old one.
  Reflect.deleteProperty(store.savedDecks, deckId);
  persistSavedDecks();
  for (const seat of ["p1", "p2"] as const) {
    if (store.setupDecks[seat] === deckId) {
      store.setupDecks[seat] = DEFAULT_SETUP_DECKS[seat];
    }
  }
  analyticsScreen.forgetSimulated(
    store.analytics,
    (game) => game.firstDeck === deckId || game.secondDeck === deckId,
  );
  if (store.tournament.yourDeckId === deckId) {
    store.tournament.yourDeckId = DEFAULT_SETUP_DECKS.p1;
    store.setupDecks.p1 = DEFAULT_SETUP_DECKS.p1;
    persistSetupDecks();
  }
  store.tournament.opponents = store.tournament.opponents.map((opponent) => {
    if (opponent.deckId !== deckId) return opponent;
    const fallbackDeck = bestDeckForLeader(opponent.leader);
    return {
      ...opponent,
      deckId: fallbackDeck,
      metaShare: META_LEADER_SHARES[opponent.leader] ?? 0,
    };
  });
}

/** A fresh, unique `CUSTOM-` id that no saved deck already owns. */
function nextCustomDeckId(): string {
  let counter = Number(localStorage.getItem(SAVED_DECK_ID_COUNTER_KEY) ?? "0");
  let id: string;
  do {
    counter += 1;
    id = `CUSTOM-${counter.toString(36).toUpperCase()}`;
  } while (store.savedDecks[id]);
  try {
    localStorage.setItem(SAVED_DECK_ID_COUNTER_KEY, String(counter));
  } catch {
    // Ignore: the id still works for this session.
  }
  return id;
}

/** Root state shared across screens, plus one slice per screen. */
interface Store {
  /** The match on screen. */
  game: BrowserGameController | null;
  worker: Worker;
  savedDecks: Record<string, SavedDeck>;
  setupDecks: Record<PlayerId, string>;
  /** Who plays each seat in a local match. Two agents is a match to watch;
      two people is one screen passed between them. */
  seatPilots: Record<PlayerId, SeatPilot>;
  /** The card shown in the "Card details" popup — shared by the deck
      editor's catalog and any in-game card that's clickable but not
      actionable, like a mulligan preview. The two screens never render at
      once, so one field is simpler than threading a duplicate through both. */
  cardDetailCard: string | null;
  /** The board instance the popup was raised from, when the card is in play.
      See `CardDetailState`. */
  cardDetailInstance: string | null;
  /** Whether the "Import a deck list" modal is open. */
  importDialogOpen: boolean;
  /** The deck list textarea's contents, kept in state so an import error
      (which re-renders the whole page) doesn't wipe out what the player
      typed. */
  importDraft: string;
  /** Which screen opened the import dialog, so one shared dialog can apply
      the parsed list to either the constructed deck editor or a sealed run. */
  importTarget: "editor" | "sealed";
  /** Parse-error text shown inside the import dialog itself. */
  importMessage: string;
  battle: BattleState;
  editor: EditorState;
  sealed: SealedState;
  analytics: AnalyticsState;
  tournament: TournamentState;
  stateBuilder: StateBuilderScreenState;
  ladder: LadderScreenState;
  /** The casual or ranked game on screen, when there is one; see ./ladder.ts. */
  ladderMatch: LadderMatch | null;
  activeView:
    | "ladder"
    | "tournament"
    | "setup"
    | "modes"
    | "sealed"
    | "editor"
    | "analytics"
    | "replay"
    | "state-builder";
}

/** A game dealt from the ladder screen, and what became of it. */
interface LadderMatch {
  mode: LadderMode;
  /** The Worker's id for a ranked game; casual games have none. */
  matchId: string | null;
  botDeck: string;
  /** Ranked only: casual games are untimed. */
  clock: HumanClock | null;
  /** How it ended, once it has; a game is reported once. */
  ended: "engine" | "timeout" | "concede" | null;
  /** The rating line, or why the report failed. */
  outcome: string;
  /** Kept when a report fails, for the retry button. */
  unreported: (() => Promise<void>) | null;
}

type EditorReturnTarget =
  | { kind: "setup" }
  | { kind: "ladder" }
  | { kind: "tournament-self" }
  | { kind: "tournament-opponent"; index: number };

let editorReturn: EditorReturnTarget = { kind: "setup" };
let editorInitialDeck = "";

/** Set once a fetched learned model has failed to arrive; see `learnedModelAvailable`. */
let learnedModelMissing = false;

const initialSavedDecks = loadSavedDecks();

const mainWorker = createMainWorker();

const initialSetupDecks = rememberedSetupDecks(
  localStorage,
  DEFAULT_SETUP_DECKS,
  (id) => Boolean(findDeckManifest(id) ?? initialSavedDecks[id]),
);

const store: Store = {
  game: null,
  worker: mainWorker,
  savedDecks: initialSavedDecks,
  setupDecks: initialSetupDecks,
  seatPilots:
    app.dataset.defaultView === "selfplay" ||
    window.location.hash === "#selfplay"
      ? { p1: "you", p2: "you" }
      : { p1: "you", p2: "ai" },
  cardDetailCard: null,
  cardDetailInstance: null,
  importDialogOpen: false,
  importDraft: "",
  importTarget: "editor",
  importMessage: "",
  battle: initialBattleState(),
  editor: {
    target: null,
    deck: null,
    filter: { ...EMPTY_CATALOG_FILTER },
    sort: "cost",
    message: "",
    deckName: "",
    savedDeckId: null,
    catalogScrollTop: 0,
    stage: "edit",
    leaderDialogOpen: false,
    nameDialogOpen: false,
    nameMessage: "",
    replaceConfirmedFor: null,
    overviewOpen: true,
  },
  sealed: sealedScreen.emptyState(),
  analytics: analyticsScreen.emptyState(),
  tournament: tournamentScreen.emptyState(initialSetupDecks.p1),
  stateBuilder: stateBuilderScreen.emptyState(
    initialSetupDecks.p1,
    initialSetupDecks.p2,
    initialSavedDecks,
  ),
  ladder: ladderScreen.initialLadderState(),
  ladderMatch: null,
  activeView: "tournament",
};

function randomSeed(): string {
  const values = new Uint32Array(2);
  crypto.getRandomValues(values);
  return `match-${values[0]!.toString(16)}${values[1]!.toString(16)}`;
}

/** Whose deck colours each half of the mat: yours and theirs. */
function matDecks(): { self: DeckManifest; opponent: DeckManifest } {
  const deckFor = (player: PlayerId, deckId: string): DeckManifest =>
    store.game?.config[`${player}CustomDeck`] ??
    (deckId.startsWith("CUSTOM-") || deckId.startsWith("SEALED-")
      ? store.savedDecks[deckId]?.deck
      : findDeckManifest(deckId)) ??
    deckManifests["ST21-001#20"]!;
  if (!store.game) {
    if (store.activeView === "state-builder") {
      return {
        self: resolvePlayerDeck(
          store.stateBuilder.draft.players.p1,
          store.savedDecks,
        ),
        opponent: resolvePlayerDeck(
          store.stateBuilder.draft.players.p2,
          store.savedDecks,
        ),
      };
    }
    if (store.activeView === "tournament") {
      const oppDeck =
        tournamentScreen.activeOpponentDeckId(store.tournament) ??
        store.tournament.yourDeckId;
      return {
        self: deckFor("p1", store.tournament.yourDeckId),
        opponent: deckFor("p2", oppDeck),
      };
    }
    const p1Deck = valueOfOptional("p1-deck") ?? "ST21-001#20";
    const p2Deck = valueOfOptional("p2-deck") ?? "OP10-099#12";
    return {
      self: deckFor("p1", p1Deck),
      opponent: deckFor("p2", p2Deck),
    };
  }
  // The seat the board is drawn from, not "the human seat": with a person in
  // both of them the board changes hands at the turn, and the mat has to go
  // with it or the second player plays their turn on the first one's colours.
  // A spectator's fixed side is the same question and the same answer.
  const self = boardViewer(
    store.game.config,
    store.battle.replay?.viewer ?? store.battle.simulation?.viewer ?? null,
    store.game.activeObservation.activePlayer,
  );
  return {
    self: deckFor(self, store.game.config[`${self}Deck`]),
    opponent: deckFor(
      self === "p1" ? "p2" : "p1",
      store.game.config[self === "p1" ? "p2Deck" : "p1Deck"],
    ),
  };
}

function applyTheme(): void {
  const decks = matDecks();
  const [self, selfSecondary] = leaderColors(decks.self);
  const [opponent, opponentSecondary] = leaderColors(decks.opponent);
  document.documentElement.dataset.theme = self;
  document.documentElement.dataset.themeSecondary = selfSecondary;
  document.documentElement.dataset.themeDual = String(self !== selfSecondary);
  document.documentElement.dataset.oppTheme = opponent;
  document.documentElement.dataset.oppThemeSecondary = opponentSecondary;
  document.documentElement.dataset.oppThemeDual = String(
    opponent !== opponentSecondary,
  );
  // The Sealed Leader answers to every colour, so its mat and card back get a
  // genuine six-colour treatment instead of the two leader colours other
  // decks pick a mat theme from.
  document.documentElement.toggleAttribute(
    "data-self-rainbow",
    decks.self.leader === SEALED_LEADER,
  );
  document.documentElement.toggleAttribute(
    "data-opp-rainbow",
    decks.opponent.leader === SEALED_LEADER,
  );
}

function goHome(): void {
  if (store.ladderMatch) {
    leaveLadderMatch();
    return;
  }
  if (tournamentScreen.playingTournamentRound(store.tournament)) {
    const observation = store.game?.activeObservation;
    const finished = observation?.phase === "finished";
    if (
      !finished &&
      !window.confirm(
        "Leave this match? Leaving an unfinished tournament match counts as a loss.",
      )
    ) {
      return;
    }
    forgetMatch(localStorage);
    tournamentScreen.finishRound(
      store.tournament,
      tournamentDeps,
      finished ? (observation.winner ?? null) : null,
    );
    showTournament();
    return;
  }
  // A Swiss round's match goes back to its event, recorded, rather than home.
  if (sealedScreen.playingEventRound(store.sealed)) {
    const observation = store.game?.activeObservation;
    sealedScreen.finishRound(
      store.sealed,
      sealedDeps,
      observation?.phase === "finished" ? (observation.winner ?? null) : null,
    );
    showSealedLobby();
    return;
  }
  if (store.activeView === "state-builder") {
    showStateBuilder();
    return;
  }
  showHome();
}

/* ---------------------------------------------------------------------------
   The match view

   The board itself lives in ./screens/battle.ts. It is built once, closing
   over the battle slice it owns plus the pieces it shares -- the live match,
   the AI worker, the card-detail popup, the theme and the way home.
   ------------------------------------------------------------------------ */

const battleDeps: BattleContext = {
  match: store,
  worker: store.worker,
  cardDetail: store,
  applyTheme,
  goHome,
  exitLabel: () =>
    store.ladderMatch
      ? "Back to lobby"
      : tournamentScreen.playingTournamentRound(store.tournament)
        ? "Back to tournament"
        : store.activeView === "replay"
          ? "Back to replay"
          : store.activeView === "state-builder"
            ? "Back to builder"
            : "New match",
  takeSeat,
  topbarExtra: () =>
    store.ladderMatch ? renderLadderBar(store.ladderMatch) : "",
  allowRewind: () => store.ladderMatch === null,
  onBoardPainted: () => {
    if (store.ladderMatch) {
      // A ladder game is not offered back on the next visit: a ranked one
      // left open is scored a loss, and neither could restore its clock.
      ladderBoardPainted(store.ladderMatch);
      return;
    }
    // After the paint, not before: the board may still take a forced pass or
    // two on its way to the screen, and the position remembered should be the
    // one shown. Not a replay: the remembered match is the one to be picked
    // back up, and a trace being watched is nobody's match to resume.
    if (
      store.game &&
      !store.battle.replay &&
      store.activeView !== "state-builder" &&
      !tournamentScreen.playingTournamentRound(store.tournament)
    )
      rememberMatch(localStorage, store.game);
  },
  renderCardDetailDialog: (powerDetails?: ObservedPowerDetails) =>
    renderCardDetailDialog(store, powerDetails),
  bindCardDetailDialog: (rerender) => {
    bindCardDetailDialog(store, rerender);
  },
  app,
};

const battle = createBattleScreen(store.battle, battleDeps);

/** Why the remembered match could not be resumed, until the next attempt. */
let resumeNotice: string | null = null;

/**
 * The ways to play the landing page offers. 1v1 is the staple; sealed is one
 * format beside it, listed rather than hardcoded so another set's sealed or a
 * limited-time event is an entry here plus a screen, not a rewrite of the
 * page (see ./screens/home.ts).
 */
const homeDeps: HomeContext = {
  resumable: () => {
    const remembered = resumableMatch(localStorage);
    if (!remembered) return null;
    const { config } = remembered.save;
    // Leaders rather than deck ids: "Monkey.D.Luffy vs Eustass Kid" fits a
    // phone's banner where two full deck names do not, and a deck the player
    // built keeps the name they gave it.
    const name = (deck: string): string => {
      const leader = deckLeaderName(deck, store.savedDecks);
      return leader === "—" ? deckLabel(deck, store.savedDecks) : leader;
    };
    return {
      turn: remembered.turn,
      p1Deck: name(config.p1Deck),
      p2Deck: name(config.p2Deck),
    };
  },
  resume: () => {
    const remembered = resumableMatch(localStorage);
    if (!remembered) return;
    resumeNotice = null;
    try {
      resetBattleState();
      loadSave(remembered.save);
    } catch (error) {
      // A save from a build whose rules have since changed replays into an
      // illegal action somewhere in the middle. The file was right when it was
      // written; this build simply cannot reach the same position, and the
      // offer is dropped rather than made again on the next visit.
      forgetMatch(localStorage);
      store.game = null;
      resumeNotice = `That match could not be picked up again: ${error instanceof Error ? error.message : String(error)}`;
      showHome();
    }
  },
  resumeNotice: () => resumeNotice,
  modes: [
    {
      id: "1v1",
      icon: "swords",
      title: "1v1 match",
      blurb: "Pick two decks, choose an opponent, and play a full match.",
      open: () => {
        showSetup();
      },
    },
    {
      id: "sealed",
      icon: "sparkles",
      title: "Sealed",
      blurb:
        "Open boosters from any supported set, build a 40-card deck, and play a seeded match.",
      open: () => {
        showSealedLobby();
      },
    },
  ],
};

/** Reset transient match/battle state while preserving monotonic session counters. */
function resetBattleState(
  importedRecords: readonly RawLlmRecord[] = [],
  overrides: Partial<BattleState> = {},
): void {
  const fresh: Partial<BattleState> = initialBattleState();
  delete fresh.llmDebugRecords;
  delete fresh.agentSession;
  delete fresh.workerSequence;
  store.battle.llmDebugRecords.splice(
    0,
    store.battle.llmDebugRecords.length,
    ...importedRecords,
  );
  Object.assign(store.battle, fresh, {
    agentSession: store.battle.agentSession + 1,
    workerSequence: store.battle.workerSequence + 1,
    ...overrides,
  });
  store.cardDetailCard = null;
  store.cardDetailInstance = null;
}

/** Leaving a match for any menu screen abandons the AI's turn loop. */
function leaveMatch(): void {
  store.game = null;
  resetBattleState();
}

/**
 * The landing page is the 1v1 lobby.
 *
 * 1v1 is the one mode that ships, so a player lands on it rather than on a
 * choice of one. The fan of modes -- sealed beside 1v1 -- stays
 * as code behind `#modes`, for the formats that are not shipped yet and the
 * tests that drive them; nothing on the page leads there.
 */
function showHome(): void {
  if (
    ladderConfig() &&
    (!window.location.hash || window.location.hash === "#play")
  ) {
    showLadder();
    return;
  }
  if (window.location.hash === "#modes") {
    store.activeView = "modes";
    leaveMatch();
    app.innerHTML = homeScreen.render(homeDeps);
    // Bound before the icons are hydrated, not after: binding is what points
    // each painted mode card at its image, and a mode with no painting is
    // rewritten there as a composed card whose icon still needs hydrating.
    homeScreen.bind(homeDeps);
    hydrateIcons();
    return;
  }
  if (window.location.hash === "#1v1") {
    showSetup();
    return;
  }
  if (
    window.location.hash === "#selfplay" ||
    (!window.location.hash && app.dataset.defaultView === "selfplay")
  ) {
    if (window.location.hash === "#selfplay") {
      store.seatPilots.p1 = "you";
      store.seatPilots.p2 = "you";
    }
    showSetup();
    return;
  }
  if (
    window.location.hash === "#replay" ||
    (!window.location.hash && app.dataset.defaultView === "replay")
  ) {
    showReplayLoader();
    return;
  }
  if (
    window.location.hash === "#state-builder" ||
    window.location.hash === "#sandbox" ||
    (!window.location.hash && app.dataset.defaultView === "state-builder")
  ) {
    showStateBuilder();
    return;
  }
  showTournament();
}

let replayLoaderError: string | null = null;

function renderReplayLoader(): void {
  const ctx: replayScreen.ReplayScreenContext = {
    error: replayLoaderError,
    loadTraceText: (text) => {
      try {
        const imported = {
          ...inspectExportedMatch(text),
          review: parseScorerReview(text),
        };
        replayLoaderError = null;
        loadReplay(imported.match, imported.llmRecords, imported.review);
      } catch (error) {
        replayLoaderError =
          error instanceof Error ? error.message : String(error);
        renderReplayLoader();
      }
    },
    goToTournament: () => {
      if (window.location.hash === "#replay") window.location.hash = "";
      showTournament();
    },
  };
  app.innerHTML = replayScreen.render(ctx);
  hydrateIcons();
  replayScreen.bind(ctx);
  applyTheme();
}

function showReplayLoader(): void {
  store.activeView = "replay";
  leaveMatch();
  replayLoaderError = null;
  renderReplayLoader();
}

const stateBuilderDeps: StateBuilderContext = {
  savedDecks: store.savedDecks,
  scorerAvailable: learnedModelAvailable,
  applyTheme,
  rerender: renderStateBuilder,
  goToTournament: () => {
    if (
      window.location.hash === "#state-builder" ||
      window.location.hash === "#sandbox"
    ) {
      window.location.hash = "";
    }
    showTournament();
  },
  playFromState: startMatchFromState,
  openCardDetail: (cardNumber) => {
    store.cardDetailCard = cardNumber;
    store.cardDetailInstance = null;
  },
  renderCardDetailDialog: () => renderCardDetailDialog(store),
  bindCardDetailDialog: (rerender) => {
    bindCardDetailDialog(store, rerender);
  },
};

function renderStateBuilder(): void {
  app.innerHTML = stateBuilderScreen.render(
    store.stateBuilder,
    stateBuilderDeps,
  );
  hydrateIcons();
  stateBuilderScreen.bind(store.stateBuilder, stateBuilderDeps);
  applyTheme();
}

function showStateBuilder(): void {
  store.activeView = "state-builder";
  leaveMatch();
  renderStateBuilder();
}

const tournamentDeps: TournamentContext = {
  savedDecks: store.savedDecks,
  persistYourDeck: (deckId) => {
    store.setupDecks.p1 = deckId;
    persistSetupDecks();
  },
  scorerAvailable: learnedModelAvailable,
  randomSeed,
  applyTheme,
  beginMatch,
  editDeck: (target, basedOn) => {
    if (target.kind === "self") {
      openDeckEditor("p1", basedOn, { kind: "tournament-self" });
    } else {
      openDeckEditor("p2", basedOn, {
        kind: "tournament-opponent",
        index: target.index,
      });
    }
  },
  deleteDeck: deleteSavedDeck,
  rerender: () => {
    if (store.activeView === "tournament" && !store.game) {
      renderTournament();
    }
  },
  playTables: playHeadlessTables,
  storage: localStorage,
};

function renderTournament(): void {
  app.innerHTML = tournamentScreen.render(store.tournament, tournamentDeps);
  hydrateIcons();
  tournamentScreen.bind(store.tournament, tournamentDeps);
  applyTheme();
}

function showTournament(): void {
  store.activeView = "tournament";
  leaveMatch();
  renderTournament();
}

const setupDeps: SetupContext = {
  savedDecks: store.savedDecks,
  setupDecks: store.setupDecks,
  seatPilots: store.seatPilots,
  refreshLobby: () => {
    renderSetup();
  },
  persistSetupDecks,
  scorerAvailable: learnedModelAvailable,
  randomSeed,
  applyTheme,
  beginMatch,
  bindTraceImport: bindImport,
  landing: {
    render: () => homeScreen.renderLanding(homeDeps),
    bind: () => {
      homeScreen.bindLanding(homeDeps);
    },
  },
  simulateMatchup: (games) => {
    showAnalytics();
    analyticsScreen.simulate(store.analytics, analyticsDeps, games);
  },
  editDeck: (target, basedOn) => {
    openDeckEditor(target, basedOn);
  },
  deleteDeck: deleteSavedDeck,
};

function renderSetup(): void {
  // Every other way a pick changes -- a deck saved from the editor, a deleted
  // save falling back to the default -- comes back through the lobby here.
  persistSetupDecks();
  app.innerHTML = setupScreen.render(setupDeps);
  hydrateIcons();
  setupScreen.bind(setupDeps);
}

function showSetup(): void {
  store.activeView = "setup";
  leaveMatch();
  renderSetup();
}

function persistSetupDecks(): void {
  rememberSetupDecks(localStorage, store.setupDecks);
}

/** Pull the lobby's two deck fields into {@link Store.setupDecks}. */
function readDeckSelects(): void {
  store.setupDecks.p1 = valueOfOptional("p1-deck") ?? store.setupDecks.p1;
  store.setupDecks.p2 = valueOfOptional("p2-deck") ?? store.setupDecks.p2;
}

function beginMatch(config: MatchConfig): void {
  void settleTurnOrder(config).then(startMatch);
}

function startMatch(config: MatchConfig): void {
  store.game = new BrowserGameController(config);
  resetBattleState([], { simulation: beginSimulation(config) });
  applyTheme();
  battle.render();
}

function startMatchFromState(config: MatchConfig, state: GameState): void {
  store.game = BrowserGameController.fromState(config, { state });
  resetBattleState([], { simulation: beginSimulation(config) });
  applyTheme();
  battle.render();
}

/**
 * Open the deck editor for one seat.
 *
 * `basedOn` is the deck to load: a saved deck opens as itself, and a format
 * deck opens as a copy to build from -- which is how the lobby's picker doubles
 * as a way to read a preset list. Without it the editor opens empty, with no
 * Leader and no cards: "build your own deck" used to start as a copy of
 * whatever was selected, which meant deleting fifty cards before adding one.
 */
function openDeckEditor(
  target: PlayerId,
  basedOn?: string,
  returnTo: EditorReturnTarget = { kind: "setup" },
): void {
  readDeckSelects();
  editorReturn = returnTo;
  editorInitialDeck = store.setupDecks[target];
  store.activeView = "editor";
  store.editor.target = target;
  const saved = basedOn ? store.savedDecks[basedOn] : undefined;
  const manifest =
    basedOn && !saved ? findDeckManifest(basedOn) : (saved?.deck ?? undefined);
  store.editor.deck = manifest
    ? { leader: manifest.leader, cards: { ...manifest.cards } }
    : { leader: "", cards: {} };
  store.editor.savedDeckId = saved && basedOn ? basedOn : null;
  // Named only when the deck already has a name of its own. A copy of a preset,
  // like a deck from scratch, is named in the save dialog.
  store.editor.deckName = saved?.name ?? "";
  store.editor.filter = { ...EMPTY_CATALOG_FILTER };
  closeCatalogMenus();
  store.editor.message = "";
  store.editor.nameMessage = "";
  store.editor.replaceConfirmedFor = null;
  store.editor.nameDialogOpen = false;
  // No Leader means no card pool, so a deck started from nothing opens on the
  // choice of how to get one, ahead of the editor itself.
  store.editor.stage = store.editor.deck.leader ? "edit" : "choose";
  store.editor.leaderDialogOpen = false;
  store.cardDetailCard = null;
  store.cardDetailInstance = null;
  store.editor.catalogScrollTop = 0;
  renderEditor();
}

/* ---------------------------------------------------------------------------
   Sealed mode

   The page itself lives in ./screens/sealed.ts; this is the wiring that
   gives it the store slice it owns plus the shared pieces (the shared
   dialogs, match launch, navigation) it does not.
   ------------------------------------------------------------------------ */

const sealedDeps: SealedContext = {
  renderCardDetailDialog: (powerDetails?: ObservedPowerDetails) =>
    renderCardDetailDialog(store, powerDetails),
  bindCardDetailDialog: (rerender) => {
    bindCardDetailDialog(store, rerender);
  },
  renderImportDialog: () => renderImportDialog(store),
  bindImportDialog: (hostRerender, onImported) => {
    bindImportDialog(store, hostRerender, onImported);
  },
  openImportDialog: () => {
    store.importTarget = "sealed";
    store.importDialogOpen = true;
    store.importMessage = "";
  },
  applyTheme,
  beginMatch,
  randomSeed,
  scorerAvailable: learnedModelAvailable,
  rerender: () => {
    if (store.sealed.event) showSealedLobby();
    else if (store.sealed.run) renderSealedBuilder();
    else showSealedLobby();
  },
  goHome,
  playTables: playHeadlessTables,
};

function showSealedLobby(): void {
  store.activeView = "sealed";
  store.game = null;
  battle.clearSelection();
  // An event in progress is where sealed opens until it is left.
  if (store.sealed.event) {
    app.innerHTML = sealedScreen.renderEvent(store.sealed);
    hydrateIcons();
    sealedScreen.bindEvent(store.sealed, sealedDeps);
    return;
  }
  store.sealed.message = "";
  app.innerHTML = sealedScreen.renderLobby(store.sealed, sealedDeps);
  hydrateIcons();
  sealedScreen.bindLobby(store.sealed, sealedDeps);
}

function renderSealedBuilder(): void {
  if (!store.sealed.run) {
    showSealedLobby();
    return;
  }
  store.sealed.catalogScrollTop =
    document.querySelector<HTMLElement>(".card-catalog")?.scrollTop ??
    store.sealed.catalogScrollTop;
  sealedScreen.normalizeOpponentController(store.sealed, sealedDeps);
  app.innerHTML = sealedScreen.renderBuilder(store.sealed, sealedDeps);
  hydrateIcons();
  sealedScreen.bindBuilder(store.sealed, sealedDeps);
  const catalog = document.querySelector<HTMLElement>(".card-catalog");
  if (catalog) catalog.scrollTop = store.sealed.catalogScrollTop;
}

const editorDeps: EditorContext = {
  savedDecks: store.savedDecks,
  setupDecks: store.setupDecks,
  renderCardDetailDialog: (powerDetails?: ObservedPowerDetails) =>
    renderCardDetailDialog(store, powerDetails),
  bindCardDetailDialog: (rerender) => {
    bindCardDetailDialog(store, rerender);
  },
  clearCardDetail: () => {
    store.cardDetailCard = null;
    store.cardDetailInstance = null;
  },
  renderImportDialog: () => renderImportDialog(store),
  bindImportDialog: (hostRerender, onImported) => {
    bindImportDialog(store, hostRerender, onImported);
  },
  openImportDialog: () => {
    store.importTarget = "editor";
    store.importDialogOpen = true;
    store.importMessage = "";
  },
  nextCustomDeckId,
  persistSavedDecks,
  forgetSimulatedFor: (deckId) => {
    analyticsScreen.forgetSimulated(
      store.analytics,
      (game) => game.firstDeck === deckId || game.secondDeck === deckId,
    );
  },
  rerender: renderEditor,
  goToSetup: () => {
    const returnTarget = editorReturn;
    editorReturn = { kind: "setup" };
    if (returnTarget.kind === "ladder") {
      persistSetupDecks();
      showLadder();
      return;
    }
    if (returnTarget.kind === "tournament-self") {
      if (store.setupDecks.p1 !== editorInitialDeck) {
        store.tournament.yourDeckId = store.setupDecks.p1;
        persistSetupDecks();
      }
      showTournament();
      return;
    }
    if (returnTarget.kind === "tournament-opponent") {
      const updatedDeckId = store.setupDecks.p2;
      if (updatedDeckId !== editorInitialDeck) {
        const opp = store.tournament.opponents[returnTarget.index];
        const manifest =
          store.savedDecks[updatedDeckId]?.deck ??
          findDeckManifest(updatedDeckId);
        if (opp && manifest) {
          store.tournament.opponents[returnTarget.index] = {
            ...opp,
            deckId: updatedDeckId,
            leader: manifest.leader,
            metaShare: META_LEADER_SHARES[manifest.leader] ?? 0,
            source: "edited",
          };
        }
      }
      showTournament();
      return;
    }
    showSetup();
  },
};

function renderEditor(): void {
  if (!store.editor.target || !store.editor.deck) {
    showSetup();
    return;
  }
  store.editor.catalogScrollTop =
    document.querySelector<HTMLElement>(".card-catalog")?.scrollTop ??
    store.editor.catalogScrollTop;
  const { theme, secondaryTheme } = editorScreen.editorTheme(store.editor);
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeSecondary = secondaryTheme;
  document.documentElement.dataset.themeDual = String(theme !== secondaryTheme);
  app.innerHTML = editorScreen.render(store.editor, editorDeps);
  hydrateIcons();
  editorScreen.bind(store.editor, editorDeps);
  const catalog = document.querySelector<HTMLElement>(".card-catalog");
  if (catalog) catalog.scrollTop = store.editor.catalogScrollTop;
}

/* ---------------------------------------------------------------------------
   Matchup analytics

   The lobby picks two decks; this page plays the games the reader picks between them in
   the analytics worker, both turn orders, and reads the result. The decks are
   changed only in the lobby, so the page has no selects of its own.

   The page itself lives in ./screens/analytics.ts; this is the wiring that
   gives it the store slice it owns plus the shared pieces (the card-detail
   dialog, navigation) it does not.
   ------------------------------------------------------------------------ */

const analyticsDeps: AnalyticsContext = {
  setupDecks: store.setupDecks,
  savedDecks: store.savedDecks,
  renderCardDetailDialog: (powerDetails?: ObservedPowerDetails) =>
    renderCardDetailDialog(store, powerDetails),
  bindCardDetailDialog: (rerender) => {
    bindCardDetailDialog(store, rerender);
  },
  rerender: renderAnalytics,
  goToSetup: showSetup,
  randomSeed,
  scorerAvailable: learnedModelAvailable,
};

function showAnalytics(): void {
  store.activeView = "analytics";
  store.game = null;
  battle.clearSelection();
  readDeckSelects();
  renderAnalytics();
}

function renderAnalytics(): void {
  app.innerHTML = analyticsScreen.render(store.analytics, analyticsDeps);
  hydrateIcons();
  analyticsScreen.bind(store.analytics, analyticsDeps);
  applyTheme();
}

/**
 * A file that has been read and parsed, waiting on the one thing the file
 * cannot say: whether it is to be played on from or watched back.
 */
let pendingImport: {
  match: SavedMatch;
  llmRecords: readonly RawLlmRecord[];
  review: ScorerReview | null;
} | null = null;

function bindImport(buttonSelector: string, inputSelector: string): void {
  const input = document.querySelector<HTMLInputElement>(inputSelector);
  document.querySelector(buttonSelector)?.addEventListener("click", () => {
    input?.click();
  });
  input?.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file)
      void file
        .text()
        .then((text) => {
          pendingImport = {
            ...inspectExportedMatch(text),
            review: parseScorerReview(text),
          };
          askHowToLoad(pendingImport.match);
        })
        .catch((error: unknown) => {
          window.alert(error instanceof Error ? error.message : String(error));
        });
    // Cleared so that picking the same file twice in a row still fires a
    // change event, which is the only signal this input gives.
    input.value = "";
  });
  document.querySelector("#trace-pilot")?.addEventListener("click", () => {
    const imported = pendingImport;
    pendingImport = null;
    toggleAppDialog("trace-load-choice", false);
    if (imported) loadSave(imported.match, imported.llmRecords);
  });
  document.querySelector("#trace-replay")?.addEventListener("click", () => {
    const imported = pendingImport;
    pendingImport = null;
    toggleAppDialog("trace-load-choice", false);
    if (imported)
      loadReplay(imported.match, imported.llmRecords, imported.review);
  });
}

/** The dialog, with the file it is about named in it. */
function askHowToLoad(save: SavedMatch): void {
  const summary = document.querySelector("#trace-choice-summary");
  if (summary) {
    const count = save.actions.length;
    summary.textContent = `${deckLabel(save.config.p1Deck, store.savedDecks)} against ${deckLabel(save.config.p2Deck, store.savedDecks)} — ${String(count)} action${count === 1 ? "" : "s"}.`;
  }
  toggleAppDialog("trace-load-choice", true);
}

function loadSave(
  save: SavedMatch,
  importedRecords: readonly RawLlmRecord[] = [],
): void {
  store.game = BrowserGameController.load(save);
  resetBattleState(importedRecords, {
    simulation: beginSimulation(save.config),
    historyOpen: importedRecords.length > 0,
  });
  battle.render();
}

/** Open a trace as a spectator wound back to before its first action. */
function loadReplay(
  save: SavedMatch,
  importedRecords: readonly RawLlmRecord[] = [],
  review: ScorerReview | null = null,
): void {
  let controller: BrowserGameController;
  try {
    controller = BrowserGameController.load(save);
  } catch (error) {
    window.alert(error instanceof Error ? error.message : String(error));
    return;
  }
  const turns = replayTurnStarts(controller.trace().checkpoints);
  controller.rewindTo(0);
  store.game = controller;
  resetBattleState(importedRecords, {
    replay: {
      actions: [...save.actions],
      turns,
      playing: false,
      viewer: replayViewer(save.config),
      review,
      flags: [],
      hideOtherHand: false,
      flagging: null,
    },
  });
  applyTheme();
  battle.render();
}

/** Sit down at `seat` in the current replay/simulation position and play the rest. */
function takeSeat(seat: PlayerId): void {
  const game = store.game;
  if (!game) return;
  if (!store.battle.replay && !store.battle.simulation) return;
  const saved = game.save();
  const initial = saved.initialState
    ? {
        state: saved.initialState,
        ...(saved.rules ? { rules: saved.rules } : {}),
      }
    : undefined;
  const resumed = new BrowserGameController(
    takeoverConfig(game.config, seat),
    initial,
  );
  for (const actionId of saved.actions) resumed.act(actionId);
  store.game = resumed;
  resetBattleState();
  applyTheme();
  battle.render();
}

/* ---------------------------------------------------------------------------
   Casual and ranked play

   The lobby lives in ./screens/ladder.ts and the dealing, the clock and the
   calls to the ladder's Worker in ./ladder.ts; this is the wiring between
   them and the board. Only a `--ladder` build reaches any of it.
   ------------------------------------------------------------------------ */

const LADDER_CONSENT_KEY = "open-optcg.ladder-consent";

function ladderConsented(): boolean {
  try {
    return localStorage.getItem(LADDER_CONSENT_KEY) === "yes";
  } catch {
    return false;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showLadder(): void {
  if (!ladderConfig()) {
    showTournament();
    return;
  }
  store.activeView = "ladder";
  leaveMatch();
  renderLadder();
  if (store.ladder.mode === "ranked") void refreshLadder();
}

function renderLadder(): void {
  const config = ladderConfig();
  if (!config) return;
  const ctx = ladderContext(config);
  app.innerHTML = ladderScreen.render(store.ladder, ctx);
  hydrateIcons();
  ladderScreen.bind(store.ladder, ctx);
}

function ladderContext(
  config: NonNullable<ReturnType<typeof ladderConfig>>,
): LadderContext {
  return {
    config,
    savedDecks: store.savedDecks,
    deck: () => store.setupDecks.p1,
    setDeck: (deckId) => {
      store.setupDecks.p1 = deckId;
      persistSetupDecks();
      renderLadder();
    },
    deleteDeck: (deckId) => {
      deleteSavedDeck(deckId);
      renderLadder();
    },
    editDeck: (basedOn) => {
      openDeckEditor("p1", basedOn, { kind: "ladder" });
    },
    consented: ladderConsented,
    setConsent: (agreed) => {
      try {
        if (agreed) localStorage.setItem(LADDER_CONSENT_KEY, "yes");
        else localStorage.removeItem(LADDER_CONSENT_KEY);
      } catch {
        // Storage blocked: asked again next time, which is the safe side.
      }
    },
    modelAvailable: learnedModelAvailable,
    switchMode: (mode) => {
      store.ladder.mode = mode;
      store.ladder.message = "";
      renderLadder();
      // The table is fetched only here: casual play sends nothing anywhere,
      // not even a read.
      if (mode === "ranked") void refreshLadder();
    },
    play: () => {
      void playLadder(config);
    },
    saveName: () => {
      void saveLadderName().then(() => {
        renderLadder();
      });
    },
    forget: () => {
      void forgetLadderPlayer();
    },
    rerender: renderLadder,
    applyTheme,
  };
}

async function refreshLadder(): Promise<void> {
  try {
    store.ladder.view = await ladderApi.view(playerKey(localStorage));
  } catch (error) {
    store.ladder.message = `The ladder could not be reached: ${errorText(error)}`;
  }
  if (store.activeView === "ladder" && !store.game) renderLadder();
}

async function saveLadderName(): Promise<boolean> {
  const key = playerKey(localStorage);
  if (!key) {
    store.ladder.message =
      "This browser blocks site storage, which is where your ladder key lives. Casual play still works.";
    return false;
  }
  try {
    const you = await ladderApi.claimName(key, store.ladder.nameDraft);
    store.ladder.view = {
      players: store.ladder.view?.players ?? [],
      bots: store.ladder.view?.bots ?? [],
      you,
    };
    store.ladder.editingName = false;
    store.ladder.nameDraft = "";
    store.ladder.message = "";
    return true;
  } catch (error) {
    store.ladder.message = errorText(error);
    return false;
  }
}

async function forgetLadderPlayer(): Promise<void> {
  const key = playerKey(localStorage);
  if (
    !key ||
    !window.confirm(
      "Delete your name, your rating and your games not yet published? Published games carry no name and stay in the dataset.",
    )
  )
    return;
  try {
    await ladderApi.forget(key);
    forgetPlayerKey(localStorage);
    store.ladder.view = null;
    store.ladder.message = "You have been forgotten.";
  } catch (error) {
    store.ladder.message = errorText(error);
  }
  renderLadder();
  void refreshLadder();
}

async function playLadder(
  config: NonNullable<ReturnType<typeof ladderConfig>>,
): Promise<void> {
  const deck = store.setupDecks.p1;
  const list = store.savedDecks[deck]?.deck;
  if (store.ladder.mode === "casual") {
    startLadderMatch("casual", casualDeal(config, deck, list), null, null);
    return;
  }
  if (!ladderConsented()) {
    store.ladder.message =
      "Ranked games are published, so ranked needs the box above ticked.";
    renderLadder();
    return;
  }
  const key = playerKey(localStorage);
  if (!key) {
    store.ladder.message =
      "This browser blocks site storage, which is where your ladder key lives. Casual play still works.";
    renderLadder();
    return;
  }
  store.ladder.busy = true;
  store.ladder.message = "";
  renderLadder();
  try {
    if (!store.ladder.view?.you || store.ladder.editingName) {
      if (!(await saveLadderName())) return;
    }
    const dealt = await ladderApi.start(
      key,
      config.build,
      deck,
      list
        ? {
            leader: list.leader,
            cards: list.cards,
            ...(list.format ? { format: list.format } : {}),
          }
        : undefined,
    );
    startLadderMatch(
      "ranked",
      {
        seed: dealt.seed,
        humanDeck: deck,
        ...(list ? { humanList: list } : {}),
        botDeck: dealt.botDeck,
        startingPlayer: "random",
      },
      dealt.matchId,
      new HumanClock(dealt.clockMs),
    );
  } catch (error) {
    store.ladder.message = errorText(error);
  } finally {
    store.ladder.busy = false;
    if (!store.ladderMatch) renderLadder();
  }
}

function startLadderMatch(
  mode: LadderMode,
  deal: LadderDeal,
  matchId: string | null,
  clock: HumanClock | null,
): void {
  store.ladderMatch = {
    mode,
    matchId,
    botDeck: deal.botDeck,
    clock,
    ended: null,
    outcome: "",
    unreported: null,
  };
  store.ladder.message = "";
  beginMatch(ladderMatchConfig(deal));
}

/** Every paint: run the clock while the decision is the human's, and notice the end. */
function ladderBoardPainted(match: LadderMatch): void {
  const game = store.game;
  if (!game || match.ended !== null) return;
  const observation = game.activeObservation;
  const over = observation.phase === "finished";
  match.clock?.update(!over && observation.activePlayer === "p1", Date.now());
  if (over) endLadderMatch(match, "engine", observation.winner ?? null);
}

/** Settle a ladder game: stop its clock and, for ranked, report it. */
function endLadderMatch(
  match: LadderMatch,
  ending: "engine" | "timeout" | "concede",
  winner: PlayerId | null,
): void {
  match.ended = ending;
  match.clock?.update(false, Date.now());
  const game = store.game;
  const key = playerKey(localStorage);
  if (match.mode !== "ranked" || !match.matchId || !game || !key) return;
  const saved = game.save();
  const matchId = match.matchId;
  const report = {
    ending,
    ...(ending === "engine" ? { winner } : {}),
    startingPlayer: game.config.startingPlayer as PlayerId,
    actions: [...saved.actions],
    ...(saved.rules ? { rules: saved.rules } : {}),
  };
  const send = async (): Promise<void> => {
    match.outcome = "Reporting the result…";
    match.unreported = null;
    repaintLadderOutcome(match);
    try {
      const rated = await ladderApi.finish(key, matchId, report);
      const result =
        rated.score === 1 ? "Win" : rated.score === 0 ? "Loss" : "Draw";
      match.outcome = `${result} · rating ${String(rated.rating)} (${rated.delta >= 0 ? "+" : ""}${String(rated.delta)})`;
      // The table the lobby holds predates this game.
      store.ladder.view = null;
    } catch (error) {
      match.outcome = `Not reported: ${errorText(error)}`;
      match.unreported = send;
    }
    repaintLadderOutcome(match);
  };
  void send();
}

/** Show a report's outcome wherever the player now is: the board, or the lobby. */
function repaintLadderOutcome(match: LadderMatch): void {
  if (store.ladderMatch === match && store.game) {
    battle.render();
    return;
  }
  if (store.activeView === "ladder" && !store.game) {
    store.ladder.message = match.outcome;
    renderLadder();
  }
}

/** The way out of a ladder game: a concession when it is ranked and still on. */
function leaveLadderMatch(): void {
  const match = store.ladderMatch;
  if (!match) return;
  if (match.ended === null && store.game) {
    if (
      match.mode === "ranked" &&
      !window.confirm("Leave this ranked game? Leaving counts as a loss.")
    )
      return;
    if (match.mode === "ranked") endLadderMatch(match, "concede", "p2");
  }
  store.ladder.message = match.mode === "ranked" ? match.outcome : "";
  store.ladderMatch = null;
  showLadder();
}

function renderLadderBar(match: LadderMatch): string {
  const remaining = match.clock?.remaining(Date.now()) ?? 0;
  const clock = match.clock
    ? `<span class="ladder-clock${remaining < 60_000 ? " ladder-clock-low" : ""}${match.clock.running ? " ladder-clock-running" : ""}" title="Your time left">${clockFace(remaining)}</span>`
    : "";
  return `<div class="spectator-bar ladder-bar" aria-label="${match.mode === "ranked" ? "Ranked" : "Casual"} game">
    <span class="spectator-tag">${match.mode === "ranked" ? "Ranked" : "Casual"}</span>
    <span class="ladder-versus">vs ${escapeHtml(deckLeaderName(match.botDeck, store.savedDecks))}</span>
    ${clock}
    ${match.outcome ? `<span class="ladder-outcome">${escapeHtml(match.outcome)}</span>` : ""}
    ${match.unreported ? `<button class="text-button" type="button" data-ladder-retry>Retry</button>` : ""}
  </div>`;
}

// The clock face moves every quarter second without a repaint, and a clock
// that runs out ends the game where the player sits.
window.setInterval(() => {
  const match = store.ladderMatch;
  if (!match?.clock || match.ended !== null || !store.game) return;
  const now = Date.now();
  const face = document.querySelector(".ladder-clock");
  if (face) {
    face.textContent = clockFace(match.clock.remaining(now));
    face.classList.toggle(
      "ladder-clock-low",
      match.clock.remaining(now) < 60_000,
    );
  }
  if (!match.clock.expired(now)) return;
  endLadderMatch(match, "timeout", "p2");
  store.ladderMatch = null;
  store.ladder.message = "Your clock ran out, so that game is a loss.";
  showLadder();
}, 250);

document.addEventListener("click", (event) => {
  if ((event.target as HTMLElement | null)?.closest("[data-ladder-retry]"))
    void store.ladderMatch?.unreported?.();
});

window.addEventListener("beforeunload", (event) => {
  const match = store.ladderMatch;
  if (match?.mode === "ranked" && match.ended === null && store.game)
    event.preventDefault();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !store.battle.mainSelection) return;
  if (store.battle.targetMode) store.battle.targetMode = null;
  else battle.clearSelection();
  battle.render();
});

onPrintedTextChange(() => {
  if (store.game) battle.render();
  else if (store.activeView === "state-builder") renderStateBuilder();
});

// The learned model, where this page fetches it rather than carrying it
// (`learned-model.ts`): asked for now, in the background, so it is usually in
// hand before a match against it starts; a seat that is first waits for it.
sendLearnedModel(store.worker);

/**
 * Whether to offer the learned model. A page that fetches it stops offering
 * it once the fetch has failed -- a copy saved to disk, which has no file
 * beside it, or no network -- so its seats fall back to the rules agents
 * rather than stopping at the first decision.
 */
function learnedModelAvailable(): boolean {
  return __SCORER_AVAILABLE__ && !learnedModelMissing;
}
if (learnedModelIsFetched()) {
  void learnedModelText().then((text) => {
    if (text !== null) return;
    learnedModelMissing = true;
    // Redrawn only where the choice is on screen; a match in progress keeps
    // its seats.
    if (!store.game && document.getElementById("setup-form")) renderSetup();
    if (!store.game && store.activeView === "ladder") renderLadder();
  });
}

/* A `--with-text` build's own pack. */
loadBuiltInPrintedText();

/* A build for the e2e suite can set a card's printed text after the page is
   up, where a player's build gets it from the pack baked in at build time. */
if (typeof __TEST_HOOKS__ !== "undefined" && __TEST_HOOKS__) {
  (
    window as unknown as { __openOptcgLoadText?: typeof loadPrintedText }
  ).__openOptcgLoadText = loadPrintedText;
}

window.addEventListener("hashchange", () => {
  if (!store.game) showHome();
});

void initEngine().then(() => {
  goHome();
});
