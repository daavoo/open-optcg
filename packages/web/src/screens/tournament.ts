import { requireKnownCard } from "@one-piece-sim/cards";
import { deckDisplayName, findDeckManifest } from "@one-piece-sim/decks";
import { escapeHtml } from "../card-text.js";
import type { Seat } from "../analytics.js";
import {
  newLocalMatch,
  type ControllerKind,
  type MatchConfig,
} from "../controller.js";
import {
  bindBoardSkinPicker,
  renderBoardSkinPicker,
  type BoardSkin,
} from "../board-skin.js";
import { bindDeckBuilds, renderDeckBuilds } from "../deck-builds-view.js";
import {
  deckLabel,
  deckLeaderName,
  deckManifestFor,
  type SavedDeck,
} from "../deck-labels.js";
import {
  bindDeckPickerFilter,
  deckGroups,
  deckPickerDialog,
  leaderTitle,
  playsLeader,
  renderDeckLeaderPreview,
} from "../deck-select.js";
import { bindAppDialogDismissal, toggleAppDialog } from "../dialogs.js";
import { hydrateIcons, icon } from "../icons.js";
import type { StorageLike } from "../match-resume.js";
import {
  DEFAULT_SURPRISE_RATE,
  META_LEADER_SHARES,
  META_SNAPSHOT,
  metaSharePercent,
  sampleTournamentOpponents,
  type TournamentOpponentDraft,
} from "../meta-distribution.js";
import type { HeadlessTable } from "../swiss-tables.js";
import {
  BYE,
  DOUBLE_LOSS,
  TOURNAMENT_OPPONENT_COUNTS,
  YOU,
  abandonTournament,
  champion,
  clearTournament,
  continueAfterLoss,
  createSwissTournament,
  loadTournament,
  losses,
  matchPoints,
  opponentMatchWinRate,
  opponentOpponentMatchWinRate,
  pendingAiTables,
  recordTournamentResult,
  roundComplete,
  saveTournament,
  standings,
  tournamentComplete,
  tournamentRoundCount,
  wins,
  yourOpponent,
  yourTable,
  type SwissTournament,
  type TournamentOpponentCount,
  type TournamentTable,
} from "../tournament.js";
import * as footer from "./footer.js";

export type TournamentStage = "deck" | "size" | "opponents" | "active";

export interface TournamentState {
  stage: TournamentStage;
  yourDeckId: string;
  opponentCount: TournamentOpponentCount;
  draftSeed: string;
  opponents: TournamentOpponentDraft[];
  editingOpponentIndex: number | null;
  event: SwissTournament | null;
  playingTable: TournamentTable | null;
  message: string;
  resumableDismissed: boolean;
}

export interface TournamentContext {
  savedDecks: Record<string, SavedDeck>;
  persistYourDeck(deckId: string): void;
  scorerAvailable(): boolean;
  randomSeed(): string;
  applyTheme(): void;
  boardSkin(): BoardSkin;
  setBoardSkin(skin: BoardSkin): void;
  beginMatch(config: MatchConfig): void;
  editDeck(
    target: { kind: "self" } | { kind: "opponent"; index: number },
    basedOn?: string,
  ): void;
  deleteDeck(deckId: string): void;
  rerender(): void;
  playTables(
    tables: readonly HeadlessTable[],
    seedPrefix: string,
    pilot: Exclude<ControllerKind, "human">,
  ): Promise<Array<Seat | null>>;
  storage: StorageLike;
}

export function emptyState(defaultDeckId: string): TournamentState {
  return {
    stage: "deck",
    yourDeckId: defaultDeckId,
    opponentCount: 7,
    draftSeed: "",
    opponents: [],
    editingOpponentIndex: null,
    event: null,
    playingTable: null,
    message: "",
    resumableDismissed: false,
  };
}

export function playingTournamentRound(state: TournamentState): boolean {
  return state.event !== null && state.playingTable !== null;
}

export function activeOpponentDeckId(state: TournamentState): string | null {
  if (state.stage === "active" && state.event) {
    const oppSeat = yourOpponent(state.event);
    if (oppSeat !== null) {
      return state.event.players[oppSeat]?.deckId ?? null;
    }
  }
  return null;
}

function strongestPilot(
  ctx: Pick<TournamentContext, "scorerAvailable">,
): Exclude<ControllerKind, "human"> {
  return ctx.scorerAvailable() ? "scorer" : "rules";
}

function ordinal(place: number): string {
  const mod100 = place % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  const mod10 = place % 10;
  return mod10 === 1 ? "st" : mod10 === 2 ? "nd" : mod10 === 3 ? "rd" : "th";
}

function recordText(event: SwissTournament, seat: number): string {
  return `${wins(event, seat)}&ndash;${losses(event, seat)}`;
}

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function shortBuildLabel(
  deckId: string,
  savedDecks: Record<string, SavedDeck>,
): string {
  const saved = savedDecks[deckId];
  if (saved) return saved.name;
  const separator = deckId.indexOf(" ~ ");
  if (separator >= 0) return deckId.slice(separator + 3);
  return deckDisplayName(deckId);
}

function renderStepper(current: 1 | 2 | 3): string {
  const step = (num: 1 | 2 | 3, label: string): string => {
    const status =
      num < current ? "done" : num === current ? "current" : "upcoming";
    return `<li class="tournament-step ${status}"${num === current ? ' aria-current="step"' : ""}>
      <span class="tournament-step-num">${num < current ? icon("check", "Done") : num}</span>
      <span class="tournament-step-label">${escapeHtml(label)}</span>
    </li>`;
  };
  return `<ol class="tournament-stepper" aria-label="Tournament setup steps">
    ${step(1, "Your Deck")}
    ${step(2, "Opponents")}
    ${step(3, "Field")}
  </ol>`;
}

function renderTopbar(
  leftHtml: string,
  centerHtml: string = "",
  rightHtml: string = "",
): string {
  return `<header class="setup-topbar tournament-topbar">
    <div class="tournament-topbar-left">${leftHtml}</div>
    <div class="tournament-topbar-center">${centerHtml}</div>
    <div class="tournament-topbar-right">${rightHtml}</div>
  </header>`;
}

function renderBrand(): string {
  return `<span class="tournament-brand">
    <svg class="brand-mark small"><use href="#brand-hex" /></svg>
    <span class="setup-wordmark">Open OPTCG</span>
  </span>`;
}

function renderResumeBanner(
  saved: SwissTournament,
): string {
  const round = saved.rounds.length;
  const totalRounds = saved.roundCount;
  const youRecord = `${wins(saved, YOU)}–${losses(saved, YOU)}`;
  const players = saved.players.length;
  const extra = saved.pendingLossDecision ? " · Decision waiting" : "";
  return `<section class="tournament-resume-banner" role="region" aria-label="Tournament in progress">
    <div class="tournament-resume-info">
      <p class="eyebrow">Tournament in progress</p>
      <strong>Round ${round} of ${totalRounds} &middot; ${players} players &middot; ${escapeHtml(youRecord)}${escapeHtml(extra)}</strong>
    </div>
    <div class="tournament-resume-actions">
      <button class="primary" type="button" id="tournament-resume">${icon("play", "Resume tournament")}Resume</button>
      <button class="text-button" type="button" id="tournament-discard">${icon("trash-2", "Discard tournament")}Discard</button>
    </div>
  </section>`;
}

function renderDeckStep(
  state: TournamentState,
  ctx: TournamentContext,
): string {
  const manifest = deckManifestFor(state.yourDeckId, ctx.savedDecks);
  const leaderCode = manifest?.leader ?? "";
  const leaderCard = leaderCode ? requireKnownCard(leaderCode) : null;
  const leaderName = leaderCard?.name ?? deckLeaderName(state.yourDeckId, ctx.savedDecks);
  const colors = leaderCard?.colors?.join(" / ") ?? "—";
  const share = leaderCode ? metaSharePercent(leaderCode) : 0;
  const isCustom = Boolean(ctx.savedDecks[state.yourDeckId]);
  const buildName = isCustom
    ? ctx.savedDecks[state.yourDeckId]!.name
    : shortBuildLabel(state.yourDeckId, ctx.savedDecks);

  const savedEvent = state.resumableDismissed
    ? null
    : loadTournament(ctx.storage, ctx.savedDecks);
  const resumeBanner =
    savedEvent && !tournamentComplete(savedEvent)
      ? renderResumeBanner(savedEvent)
      : "";

  const [own, leaders] = deckGroups(Object.keys(ctx.savedDecks));

  const savedTile = (deckId: string): string => {
    const label = deckLabel(deckId, ctx.savedDecks);
    const tileLeader = deckManifestFor(deckId, ctx.savedDecks)?.leader;
    const card = tileLeader ? requireKnownCard(tileLeader) : undefined;
    const filter = [
      label,
      card?.name ?? "",
      card?.cardNumber ?? "",
      ...(card?.colors ?? []),
    ]
      .join(" ")
      .toLowerCase();
    const picked = deckId === state.yourDeckId;
    return `<div class="deck-tile-wrap" data-deck-filter="${escapeHtml(filter)}">
      <button class="deck-tile ${picked ? "picked" : ""}" type="button" data-pick-self-deck="${escapeHtml(deckId)}" aria-pressed="${picked}">
        ${renderDeckLeaderPreview(ctx.savedDecks, deckId)}
        <span class="deck-tile-name">${escapeHtml(label)}</span>
      </button>
      <button class="deck-tile-edit" type="button" data-edit-self-deck="${escapeHtml(deckId)}" title="Edit ${escapeHtml(label)}">${icon("settings", `Edit ${label}`)}</button>
      <button class="deck-tile-delete" type="button" data-delete-self-deck="${escapeHtml(deckId)}" title="Delete ${escapeHtml(label)}">${icon("trash-2", `Delete ${label}`)}</button>
    </div>`;
  };

  const leaderTile = (deckId: string): string => {
    const tileLeader = findDeckManifest(deckId)!.leader;
    const card = requireKnownCard(tileLeader);
    const label = leaderTitle(tileLeader);
    const tileShare = metaSharePercent(tileLeader);
    const picked = playsLeader(state.yourDeckId, tileLeader);
    const filter = [
      label,
      card.name,
      card.cardNumber,
      ...(card.colors ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return `<div class="deck-tile-wrap" data-deck-filter="${escapeHtml(filter)}">
      <button class="deck-tile ${picked ? "picked" : ""}" type="button" data-pick-self-deck="${escapeHtml(deckId)}" data-leader="${escapeHtml(tileLeader)}" aria-pressed="${picked}">
        ${renderDeckLeaderPreview(ctx.savedDecks, deckId)}
        <span class="deck-tile-name">${escapeHtml(label)}</span>
        ${tileShare > 0 ? `<span class="tournament-tile-meta">${tileShare.toFixed(1)}% meta</span>` : ""}
      </button>
      <button class="deck-tile-builds" type="button" data-self-builds="${escapeHtml(tileLeader)}" title="${escapeHtml(`Builds of ${label}`)}">${icon("layers", `Builds of ${label}`)}</button>
    </div>`;
  };

  const builderTile = `<button class="deck-tile deck-tile-builder" type="button" data-edit-self-deck="">
    <span class="deck-tile-slot" aria-hidden="true">+</span>
    <span class="deck-tile-name">Build and save your own deck</span>
  </button>`;

  const buildsDialog = `<div class="app-dialog-backdrop" id="tournament-builds-dialog" hidden>
    <div class="app-dialog deck-picker" role="dialog" aria-modal="true" aria-label="Leader builds">
      <div class="app-dialog-head">
        <h2>Choose a build</h2>
        <button class="text-button" type="button" data-close-dialog="tournament-builds-dialog">${icon("x", "Close")}Close</button>
      </div>
      <div class="deck-builds" id="tournament-builds-body"></div>
    </div>
  </div>`;

  return `<main class="setup-shell tournament-shell">
    ${renderTopbar(renderBrand(), renderStepper(1), renderBoardSkinPicker(ctx.boardSkin()))}
    <div class="tournament-main">
      ${resumeBanner}
      <section class="tournament-hero menu-card" aria-label="Selected deck">
        <div class="tournament-hero-preview">
          ${renderDeckLeaderPreview(ctx.savedDecks, state.yourDeckId)}
        </div>
        <div class="tournament-hero-copy">
          <p class="eyebrow">Step 1 &middot; Select your Leader &amp; Deck</p>
          <h1>${escapeHtml(leaderName)}</h1>
          <p class="tournament-hero-sub">${escapeHtml(leaderCode)} &middot; ${escapeHtml(colors)}${share > 0 ? ` &middot; <span class="tournament-badge badge-meta">${share.toFixed(1)}% meta</span>` : ""}</p>
          <p class="tournament-hero-build">List: <strong>${escapeHtml(buildName)}</strong></p>
          <div class="tournament-hero-actions">
            ${!isCustom && leaderCode ? `<button class="secondary" type="button" id="tournament-hero-builds" data-self-builds="${escapeHtml(leaderCode)}">${icon("layers", "Builds")}Builds</button>` : ""}
            <button class="secondary" type="button" id="tournament-hero-edit" data-edit-self-deck="${escapeHtml(state.yourDeckId)}">${icon("pencil", "Edit deck")}Edit deck</button>
            <button class="primary" type="button" id="tournament-next-size">Continue ${icon("arrow-right", "Continue to opponent count")}</button>
          </div>
        </div>
      </section>

      <section class="tournament-picker menu-card" id="tournament-self-picker" aria-label="Choose a Leader or saved deck">
        <div class="deck-picker-shelves">
          <section class="deck-picker-group">
            <h3>${escapeHtml(own!.label)}</h3>
            <div class="deck-picker-grid">${builderTile}${own!.deckIds.map(savedTile).join("")}</div>
          </section>
          <section class="deck-picker-group">
            <div class="deck-picker-group-head">
              <h3>${escapeHtml(leaders!.label)}</h3>
              <label class="deck-picker-filter">
                <span class="sr-only">Filter Leaders</span>
                <input type="search" data-deck-filter-input placeholder="Filter by name, number or colour" autocomplete="off" />
              </label>
            </div>
            <div class="deck-picker-grid">${leaders!.deckIds.map(leaderTile).join("")}</div>
            <p class="deck-picker-empty muted small" hidden>No Leader matches.</p>
          </section>
        </div>
      </section>
    </div>
    ${footer.render()}
    ${buildsDialog}
  </main>`;
}

function renderSizeStep(
  state: TournamentState,
  ctx: TournamentContext,
): string {
  const leaderName = deckLeaderName(state.yourDeckId, ctx.savedDecks);
  const yourLabel = deckLabel(state.yourDeckId, ctx.savedDecks);

  const cards = TOURNAMENT_OPPONENT_COUNTS.map((count) => {
    const totalPlayers = count + 1;
    const rounds = tournamentRoundCount(totalPlayers);
    const active = state.opponentCount === count;
    const label =
      count === 3
        ? "Quick bracket"
        : count === 7
          ? "Local Store Battle"
          : "Full tournament";
    return `<button class="tournament-size-card${active ? " picked" : ""}" type="button" data-opponent-count="${count}" aria-pressed="${active}">
      <span class="tournament-size-eyebrow">${escapeHtml(label)}</span>
      <strong class="tournament-size-number">${count}</strong>
      <span class="tournament-size-unit">AI opponents</span>
      <span class="tournament-size-detail">${totalPlayers} players &middot; ${rounds} Swiss rounds</span>
    </button>`;
  }).join("");

  return `<main class="setup-shell tournament-shell">
    ${renderTopbar(
      `<button class="text-button tournament-nav-back" type="button" id="tournament-back-deck">${icon("arrow-left", "Back")}Your Deck</button>`,
      renderStepper(2),
      renderBoardSkinPicker(ctx.boardSkin()),
    )}
    <div class="tournament-main tournament-main-centered">
      <div class="tournament-deck-chip">
        <span class="tournament-deck-chip-preview">${renderDeckLeaderPreview(ctx.savedDecks, state.yourDeckId)}</span>
        <div>
          <span class="eyebrow">Playing</span>
          <strong>${escapeHtml(leaderName)}</strong>
          <small>${escapeHtml(yourLabel)}</small>
        </div>
      </div>

      <section class="menu-card tournament-size-panel">
        <p class="eyebrow">Step 2 &middot; Tournament Size</p>
        <h1>How many AI opponents?</h1>
        <p class="tournament-subtitle">Bandai official Swiss format: Best of 1, 3 points per win, ranked by Match Points &rarr; OMW% &rarr; OOMW% &rarr; random tiebreak.</p>
        <div class="tournament-size-grid">${cards}</div>
      </section>
    </div>
    ${footer.render()}
  </main>`;
}

function sourceBadge(opponent: TournamentOpponentDraft): string {
  if (opponent.source === "edited") {
    return `<span class="tournament-badge badge-edited">Edited</span>`;
  }
  if (opponent.source === "surprise") {
    return `<span class="tournament-badge badge-surprise" title="Off-meta surprise draw">Surprise</span>`;
  }
  return `<span class="tournament-badge badge-meta">${(opponent.metaShare * 100).toFixed(1)}% meta</span>`;
}

function renderOpponentsStep(
  state: TournamentState,
  ctx: TournamentContext,
): string {
  const totalPlayers = state.opponents.length + 1;
  const rounds = tournamentRoundCount(totalPlayers);
  const uniqueLeaders = new Set(state.opponents.map((opp) => opp.leader)).size;
  const surpriseCount = state.opponents.filter(
    (opp) => opp.source === "surprise",
  ).length;
  const editedCount = state.opponents.filter(
    (opp) => opp.source === "edited",
  ).length;

  const cards = state.opponents
    .map((opponent, index) => {
      const card = requireKnownCard(opponent.leader);
      const colors = card.colors?.join(" / ") ?? "—";
      const build = shortBuildLabel(opponent.deckId, ctx.savedDecks);
      return `<article class="tournament-opponent-card source-${opponent.source}">
        <header class="tournament-opponent-head">
          <span class="tournament-opponent-seat">${escapeHtml(opponent.name)}</span>
          ${sourceBadge(opponent)}
        </header>
        <div class="tournament-opponent-body">
          <div class="tournament-opponent-preview">${renderDeckLeaderPreview(ctx.savedDecks, opponent.deckId)}</div>
          <div class="tournament-opponent-info">
            <strong>${escapeHtml(card.name)}</strong>
            <span class="tournament-opponent-meta">${escapeHtml(opponent.leader)} &middot; ${escapeHtml(colors)}</span>
            <span class="tournament-opponent-build" title="${escapeHtml(build)}">${escapeHtml(build)}</span>
          </div>
        </div>
        <button class="secondary tournament-opponent-edit" type="button" data-edit-opponent="${index}">${icon("pencil", `Edit ${opponent.name}`)}Edit</button>
      </article>`;
    })
    .join("");

  const editing =
    state.editingOpponentIndex !== null
      ? state.opponents[state.editingOpponentIndex]
      : undefined;
  const pickerTitle = editing ? `Edit ${editing.name}` : "Edit opponent";
  const selectedDeck = editing?.deckId ?? state.yourDeckId;

  return `<main class="setup-shell tournament-shell">
    ${renderTopbar(
      `<button class="text-button tournament-nav-back" type="button" id="tournament-back-size">${icon("arrow-left", "Back")}Opponents</button>`,
      renderStepper(3),
      renderBoardSkinPicker(ctx.boardSkin()),
    )}
    <div class="tournament-main">
      <section class="menu-card tournament-field-header">
        <div>
          <p class="eyebrow">Step 3 &middot; Review &amp; Edit Opponents</p>
          <h1>${state.opponents.length} AI opponents &middot; ${rounds} Swiss rounds</h1>
          <p class="tournament-subtitle">
            ${uniqueLeaders} unique leader${uniqueLeaders === 1 ? "" : "s"} &middot; ${surpriseCount} surprise${surpriseCount === 1 ? "" : "s"}${editedCount ? ` &middot; ${editedCount} edited` : ""}.
            Sampled from ${escapeHtml(META_SNAPSHOT.source)} ${escapeHtml(META_SNAPSHOT.format)} meta (${escapeHtml(META_SNAPSHOT.retrievedAt)}) with ${Math.round(DEFAULT_SURPRISE_RATE * 100)}% surprise slots, using each leader&rsquo;s top benchmarked list.
          </p>
        </div>
        <div class="tournament-field-actions">
          <button class="secondary" type="button" id="tournament-reroll">${icon("shuffle", "Re-roll field")}Re-roll field</button>
          <button class="primary" type="button" id="tournament-start">${icon("swords", "Start tournament")}Start tournament</button>
        </div>
      </section>

      <section class="tournament-opponent-grid" aria-label="AI opponents">
        ${cards}
      </section>
    </div>
    ${footer.render()}
    ${deckPickerDialog(ctx.savedDecks, "opponent", pickerTitle, selectedDeck)}
  </main>`;
}

function tableOutcomeHtml(
  event: SwissTournament,
  table: TournamentTable,
): string {
  const name = (seat: number): string => {
    const player = event.players[seat]!;
    const leader = requireKnownCard(player.leader).name;
    return `<span class="swiss-seat${seat === YOU ? " you" : ""}">${escapeHtml(player.name)} <small class="swiss-leader-tag">${escapeHtml(leader)}</small></span>`;
  };
  if (table.b === BYE) {
    return `<li class="swiss-table-row">${name(table.a)} <span class="swiss-outcome">Bye (+3 pts)</span></li>`;
  }
  const outcome =
    table.winner === null
      ? `<span class="swiss-pending">Playing&hellip;</span>`
      : table.winner === DOUBLE_LOSS
        ? `<span class="swiss-pending">Double loss</span>`
        : `${escapeHtml(event.players[table.winner]!.name)} won`;
  return `<li class="swiss-table-row">${name(table.a)} <span class="swiss-vs">vs</span> ${name(table.b)} <span class="swiss-outcome">${outcome}</span></li>`;
}

function renderActiveStep(
  state: TournamentState,
  ctx: TournamentContext,
): string {
  const event = state.event;
  if (!event) return "";

  const done = tournamentComplete(event);
  const ranking = standings(event);
  const place = ranking.indexOf(YOU) + 1;
  const roundNumber = event.rounds.length;
  const mine = yourTable(event);
  const oppSeat = yourOpponent(event);
  const waitingOnOthers =
    !done &&
    event.pendingLossDecision === null &&
    mine !== null &&
    mine.winner !== null &&
    !roundComplete(event.rounds.at(-1)!);
  const pendingOthers = pendingAiTables(event).length;
  const champSeat = champion(event);

  let heroHtml: string;
  if (event.pendingLossDecision) {
    const prompt = event.pendingLossDecision;
    const opponent = event.players[prompt.opponentSeat]!;
    const oppLeader = requireKnownCard(opponent.leader).name;
    heroHtml = `<section class="menu-card tournament-loss-card" id="tournament-loss-prompt" role="region" aria-label="Continue or abandon tournament">
      <div class="tournament-loss-icon">${icon("alert-triangle", "Loss")}</div>
      <p class="eyebrow">Round ${prompt.round} Result &middot; Loss</p>
      <h1>You lost to ${escapeHtml(opponent.name)} (${escapeHtml(oppLeader)})</h1>
      <p class="tournament-subtitle">Your record is now <strong>${prompt.wins}&ndash;${prompt.losses}</strong> (${matchPoints(event, YOU)} pts). In Bandai Swiss, you can keep playing the remaining rounds or drop from the tournament.</p>
      <div class="tournament-loss-actions">
        <button class="primary" type="button" id="tournament-continue-loss">${icon("play", "Continue tournament")}Continue tournament</button>
        <button class="secondary" type="button" id="tournament-abandon-loss">${icon("flag", "Abandon tournament")}Abandon tournament</button>
      </div>
    </section>`;
  } else if (done && event.abandoned) {
    heroHtml = `<section class="menu-card tournament-complete-card abandoned">
      <p class="eyebrow">Tournament ended &middot; Dropped</p>
      <h1>Tournament abandoned</h1>
      <p class="tournament-subtitle">You stepped out after Round ${roundNumber} with a ${recordText(event, YOU)} record (${matchPoints(event, YOU)} pts).</p>
      <div class="tournament-complete-actions">
        <button class="primary" type="button" id="tournament-new">${icon("sparkles", "New tournament")}New tournament</button>
        <button class="secondary" type="button" id="tournament-same-deck">${icon("refresh-cw", "Play again with same deck")}Play again with same deck</button>
      </div>
    </section>`;
  } else if (done && champSeat !== null) {
    const champ = event.players[champSeat]!;
    const champLeader = requireKnownCard(champ.leader).name;
    const youWon = champSeat === YOU;
    heroHtml = `<section class="menu-card tournament-complete-card${youWon ? " champion" : ""}">
      <div class="tournament-champion-preview">${renderDeckLeaderPreview(ctx.savedDecks, champ.deckId)}</div>
      <div class="tournament-complete-copy">
        <p class="eyebrow">${icon("trophy", "Champion")} ${youWon ? "Tournament Champion" : "Final Standings"}</p>
        <h1>${youWon ? "You won the tournament!" : `You finished ${place}${ordinal(place)} of ${event.players.length}`}</h1>
        <p class="tournament-subtitle">
          Champion: <strong>${escapeHtml(champ.name)}</strong> (${escapeHtml(champLeader)}) &middot; ${recordText(event, champSeat)} &middot; ${matchPoints(event, champSeat)} pts
        </p>
        <p class="tournament-subtitle">
          Your finish: ${place}${ordinal(place)} &middot; ${recordText(event, YOU)} &middot; ${matchPoints(event, YOU)} pts &middot; OMW ${formatPct(opponentMatchWinRate(event, YOU))}
        </p>
        <div class="tournament-complete-actions">
          <button class="primary" type="button" id="tournament-new">${icon("sparkles", "New tournament")}New tournament</button>
          <button class="secondary" type="button" id="tournament-same-deck">${icon("refresh-cw", "Play again with same deck")}Play again with same deck</button>
        </div>
      </div>
    </section>`;
  } else if (waitingOnOthers) {
    heroHtml = `<section class="menu-card tournament-pairing-card waiting">
      <p class="eyebrow">Round ${roundNumber} of ${event.roundCount}</p>
      <h1>Waiting for other tables&hellip;</h1>
      <p class="tournament-subtitle">${pendingOthers} AI table${pendingOthers === 1 ? " is" : "s are"} still finishing Round ${roundNumber}. Standings and the next round will appear automatically.</p>
    </section>`;
  } else if (oppSeat !== null) {
    const youPlayer = event.players[YOU]!;
    const oppPlayer = event.players[oppSeat]!;
    const oppLeader = requireKnownCard(oppPlayer.leader).name;
    const youLeader = requireKnownCard(youPlayer.leader).name;
    heroHtml = `<section class="menu-card tournament-pairing-card">
      <p class="eyebrow">Round ${roundNumber} of ${event.roundCount} &middot; Your Match</p>
      <div class="tournament-pairing-duel">
        <div class="tournament-pairing-seat">
          ${renderDeckLeaderPreview(ctx.savedDecks, youPlayer.deckId)}
          <strong>You</strong>
          <span>${escapeHtml(youLeader)}</span>
          <small>${recordText(event, YOU)} &middot; ${matchPoints(event, YOU)} pts</small>
        </div>
        <span class="tournament-pairing-vs" aria-hidden="true">VS</span>
        <div class="tournament-pairing-seat">
          ${renderDeckLeaderPreview(ctx.savedDecks, oppPlayer.deckId)}
          <strong>${escapeHtml(oppPlayer.name)}</strong>
          <span>${escapeHtml(oppLeader)}</span>
          <small>${recordText(event, oppSeat)} &middot; ${matchPoints(event, oppSeat)} pts</small>
        </div>
      </div>
      <div class="tournament-pairing-actions">
        <button class="primary" type="button" id="tournament-play-round">${icon("play", "Play round")}Play Round ${roundNumber}</button>
        <p class="swiss-note small">Leaving a match before it finishes counts as a loss.</p>
      </div>
    </section>`;
  } else {
    heroHtml = "";
  }

  const standingsRows = ranking
    .map((seat, index) => {
      const player = event.players[seat]!;
      const leaderName = requireKnownCard(player.leader).name;
      const isChamp = done && !event.abandoned && seat === champSeat;
      const rowClasses = [
        seat === YOU ? "you" : "",
        player.dropped ? "dropped" : "",
        isChamp ? "champion-row" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const statusTag = isChamp
        ? ` <span class="tournament-badge badge-champion">Champion</span>`
        : player.dropped
          ? ` <span class="tournament-badge badge-dropped">Dropped</span>`
          : "";
      return `<tr class="${rowClasses}">
        <td>${index + 1}</td>
        <td>${escapeHtml(player.name)}${statusTag}</td>
        <td>${escapeHtml(leaderName)}</td>
        <td>${recordText(event, seat)}</td>
        <td><strong>${matchPoints(event, seat)}</strong></td>
        <td>${formatPct(opponentMatchWinRate(event, seat))}</td>
        <td>${formatPct(opponentOpponentMatchWinRate(event, seat))}</td>
      </tr>`;
    })
    .join("");

  const roundsHtml = event.rounds
    .map(
      (round, index) =>
        `<section class="swiss-round">
          <h3>Round ${index + 1}</h3>
          <ul>${round.map((table) => tableOutcomeHtml(event, table)).join("")}</ul>
        </section>`,
    )
    .reverse()
    .join("");

  const leaveLabel = done ? "New tournament" : "Leave tournament";

  return `<main class="setup-shell tournament-shell">
    ${renderTopbar(
      renderBrand(),
      `<span class="tournament-event-pill">${event.players.length} Players &middot; Bandai Swiss</span>`,
      `${renderBoardSkinPicker(ctx.boardSkin(), { compact: true })}<button class="text-button tournament-nav-back" type="button" id="tournament-leave">${icon("arrow-left", leaveLabel)}${leaveLabel}</button>`,
    )}
    <div class="tournament-main">
      ${heroHtml}
      ${state.message ? `<p class="editor-message tournament-message">${escapeHtml(state.message)}</p>` : ""}

      <div class="tournament-event-grid">
        <section class="menu-card tournament-standings-card">
          <div class="tournament-card-head">
            <h2>Standings</h2>
            <span class="tournament-card-note">Pts &rarr; OMW% &rarr; OOMW%</span>
          </div>
          <div class="tournament-table-scroll">
            <table class="swiss-standings tournament-standings">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Player</th>
                  <th>Leader</th>
                  <th>Record</th>
                  <th>Pts</th>
                  <th title="Opponents' Match Win Percentage (33% floor)">OMW%</th>
                  <th title="Opponents' Opponents' Match Win Percentage">OOMW%</th>
                </tr>
              </thead>
              <tbody>${standingsRows}</tbody>
            </table>
          </div>
        </section>

        <section class="menu-card tournament-rounds-card">
          <div class="tournament-card-head">
            <h2>Rounds &amp; Pairings</h2>
            <span class="tournament-card-note">Round ${roundNumber} of ${event.roundCount}</span>
          </div>
          <div class="tournament-rounds-list">${roundsHtml}</div>
        </section>
      </div>
    </div>
    ${footer.render()}
  </main>`;
}

export function render(state: TournamentState, ctx: TournamentContext): string {
  switch (state.stage) {
    case "deck":
      return renderDeckStep(state, ctx);
    case "size":
      return renderSizeStep(state, ctx);
    case "opponents":
      return renderOpponentsStep(state, ctx);
    case "active":
      return renderActiveStep(state, ctx);
  }
}

function playAiTables(state: TournamentState, ctx: TournamentContext): void {
  const event = state.event;
  if (!event || event.abandoned) return;
  const tables = pendingAiTables(event);
  if (!tables.length) return;
  const round = event.rounds.length;
  const pilot = strongestPilot(ctx);
  const headless: HeadlessTable[] = tables.map((table) => ({
    first: event.players[table.a]!.deck,
    second: event.players[table.b]!.deck,
  }));
  const seedPrefix = `${event.seed}:round-${round}`;
  const record = (results: Array<Seat | null>) => {
    if (state.event !== event || event.abandoned) return;
    results.forEach((winner, index) => {
      const table = tables[index]!;
      settleTable(
        state,
        ctx,
        table,
        winner === "first"
          ? table.a
          : winner === "second"
            ? table.b
            : DOUBLE_LOSS,
      );
    });
    saveTournament(ctx.storage, event);
    if (!state.playingTable) ctx.rerender();
  };
  ctx
    .playTables(headless, seedPrefix, pilot)
    .catch(() =>
      pilot === "rules"
        ? Promise.reject(new Error("The other tables could not be played."))
        : ctx.playTables(headless, seedPrefix, "rules"),
    )
    .then(record, (error: unknown) => {
      if (state.event !== event) return;
      state.message = error instanceof Error ? error.message : String(error);
      if (!state.playingTable) ctx.rerender();
    });
}

function settleTable(
  state: TournamentState,
  ctx: TournamentContext,
  table: TournamentTable,
  winner: number,
): void {
  const event = state.event;
  if (!event || table.winner !== null) return;
  const pairedNext = recordTournamentResult(event, table, winner);
  saveTournament(ctx.storage, event);
  if (pairedNext) {
    playAiTables(state, ctx);
  }
}

export function finishRound(
  state: TournamentState,
  ctx: TournamentContext,
  winner: "p1" | "p2" | null,
): void {
  const table = state.playingTable;
  state.playingTable = null;
  if (!state.event || !table) return;
  const opponentSeat = table.a === YOU ? table.b : table.a;
  settleTable(state, ctx, table, winner === "p1" ? YOU : opponentSeat);
}

function startTournament(state: TournamentState, ctx: TournamentContext): void {
  const manifest = deckManifestFor(state.yourDeckId, ctx.savedDecks);
  if (!manifest) {
    state.message = "Selected deck could not be loaded.";
    ctx.rerender();
    return;
  }
  const event = createSwissTournament(
    ctx.randomSeed(),
    { deckId: state.yourDeckId, manifest },
    state.opponents,
    ctx.savedDecks,
  );
  state.event = event;
  state.playingTable = null;
  state.message = "";
  state.stage = "active";
  saveTournament(ctx.storage, event);
  playAiTables(state, ctx);
  ctx.applyTheme();
  ctx.rerender();
}

function playRound(state: TournamentState, ctx: TournamentContext): void {
  const event = state.event;
  if (!event || tournamentComplete(event) || event.pendingLossDecision) return;
  const table = yourTable(event);
  const oppSeat = yourOpponent(event);
  if (!table || table.winner !== null || oppSeat === null) return;
  const youPlayer = event.players[YOU]!;
  const oppPlayer = event.players[oppSeat]!;
  state.playingTable = table;
  const config = newLocalMatch({
    p1Deck: youPlayer.deckId,
    p2Deck: oppPlayer.deckId,
    ...(youPlayer.deckId.startsWith("CUSTOM-")
      ? { p1CustomDeck: youPlayer.deck }
      : {}),
    ...(oppPlayer.deckId.startsWith("CUSTOM-")
      ? { p2CustomDeck: oppPlayer.deck }
      : {}),
    p1Controller: "human",
    p2Controller: strongestPilot(ctx),
    seed: ctx.randomSeed(),
    startingPlayer: "random",
  });
  ctx.beginMatch(config);
}

function generateField(
  state: TournamentState,
  ctx: TournamentContext,
  count: TournamentOpponentCount,
): void {
  state.opponentCount = count;
  state.draftSeed = ctx.randomSeed();
  state.opponents = sampleTournamentOpponents(count, state.draftSeed);
}

function resetToSetup(
  state: TournamentState,
  ctx: TournamentContext,
  stage: TournamentStage,
): void {
  clearTournament(ctx.storage);
  state.event = null;
  state.playingTable = null;
  state.message = "";
  state.stage = stage;
  state.resumableDismissed = false;
  ctx.applyTheme();
  ctx.rerender();
}

function openSelfBuildsDialog(
  state: TournamentState,
  ctx: TournamentContext,
  leader: string,
): void {
  const body = document.querySelector<HTMLElement>("#tournament-builds-body");
  if (!body) return;
  body.innerHTML = renderDeckBuilds(leader, state.yourDeckId);
  hydrateIcons();
  bindDeckBuilds(body, leader, {
    play(buildId) {
      state.yourDeckId = buildId;
      ctx.persistYourDeck(buildId);
      toggleAppDialog("tournament-builds-dialog", false);
      ctx.applyTheme();
      ctx.rerender();
    },
    edit(buildId) {
      toggleAppDialog("tournament-builds-dialog", false);
      ctx.editDeck({ kind: "self" }, buildId);
    },
    back() {
      toggleAppDialog("tournament-builds-dialog", false);
    },
  });
  toggleAppDialog("tournament-builds-dialog", true);
}

function showOpponentBuilds(
  state: TournamentState,
  ctx: TournamentContext,
  leader: string | null,
): void {
  const picker = document.querySelector("#opponent-deck-picker");
  const view = picker?.querySelector<HTMLElement>("#opponent-deck-builds");
  const shelves = picker?.querySelector<HTMLElement>(".deck-picker-shelves");
  if (!picker || !view || !shelves) return;
  picker
    .querySelector(".deck-picker")
    ?.classList.toggle("showing-builds", leader !== null);
  if (leader === null) {
    view.hidden = true;
    view.innerHTML = "";
    shelves.hidden = false;
    return;
  }
  const index = state.editingOpponentIndex;
  const currentDeck =
    index !== null ? (state.opponents[index]?.deckId ?? "") : "";
  view.innerHTML = renderDeckBuilds(leader, currentDeck);
  view.dataset.from = leader;
  view.hidden = false;
  shelves.hidden = true;
  hydrateIcons();
  bindDeckBuilds(view, leader, {
    play(buildId) {
      applyOpponentDeck(state, ctx, buildId);
      toggleAppDialog("opponent-deck-picker", false);
      showOpponentBuilds(state, ctx, null);
    },
    edit(buildId) {
      if (state.editingOpponentIndex !== null) {
        toggleAppDialog("opponent-deck-picker", false);
        ctx.editDeck(
          { kind: "opponent", index: state.editingOpponentIndex },
          buildId,
        );
      }
    },
    back() {
      showOpponentBuilds(state, ctx, null);
    },
  });
}

function applyOpponentDeck(
  state: TournamentState,
  ctx: TournamentContext,
  deckId: string,
): void {
  const index = state.editingOpponentIndex;
  if (index === null) return;
  const opponent = state.opponents[index];
  const manifest = deckManifestFor(deckId, ctx.savedDecks);
  if (!opponent || !manifest) return;
  state.opponents[index] = {
    ...opponent,
    leader: manifest.leader,
    deckId,
    metaShare: META_LEADER_SHARES[manifest.leader] ?? 0,
    source: "edited",
  };
  state.editingOpponentIndex = null;
  ctx.rerender();
}

function bindDeckStep(state: TournamentState, ctx: TournamentContext): void {
  const picker = document.querySelector("#tournament-self-picker");
  if (picker) bindDeckPickerFilter(picker);

  document.querySelector("#tournament-resume")?.addEventListener("click", () => {
    const saved = loadTournament(ctx.storage, ctx.savedDecks);
    if (!saved) {
      state.resumableDismissed = true;
      ctx.rerender();
      return;
    }
    state.event = saved;
    state.playingTable = null;
    state.message = "";
    state.stage = "active";
    if (!tournamentComplete(saved) && !saved.pendingLossDecision) {
      playAiTables(state, ctx);
    }
    ctx.applyTheme();
    ctx.rerender();
  });

  document.querySelector("#tournament-discard")?.addEventListener("click", () => {
    clearTournament(ctx.storage);
    state.resumableDismissed = true;
    ctx.rerender();
  });

  document
    .querySelectorAll<HTMLElement>("[data-pick-self-deck]")
    .forEach((tile) => {
      tile.addEventListener("click", () => {
        const deckId = tile.dataset.pickSelfDeck;
        if (!deckId) return;
        state.yourDeckId = deckId;
        ctx.persistYourDeck(deckId);
        ctx.applyTheme();
        ctx.rerender();
      });
    });

  document
    .querySelectorAll<HTMLElement>("[data-self-builds]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const leader = button.dataset.selfBuilds;
        if (leader) openSelfBuildsDialog(state, ctx, leader);
      });
    });

  document
    .querySelectorAll<HTMLElement>("[data-edit-self-deck]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const basedOn = button.dataset.editSelfDeck || undefined;
        ctx.editDeck({ kind: "self" }, basedOn);
      });
    });

  document
    .querySelectorAll<HTMLElement>("[data-delete-self-deck]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const deckId = button.dataset.deleteSelfDeck;
        if (!deckId) return;
        const label = ctx.savedDecks[deckId]?.name ?? deckId;
        if (!window.confirm(`Delete "${label}"? This cannot be undone.`)) return;
        ctx.deleteDeck(deckId);
        ctx.applyTheme();
        ctx.rerender();
      });
    });

  document
    .querySelector("#tournament-next-size")
    ?.addEventListener("click", () => {
      state.stage = "size";
      ctx.rerender();
    });
}

function bindSizeStep(state: TournamentState, ctx: TournamentContext): void {
  document
    .querySelector("#tournament-back-deck")
    ?.addEventListener("click", () => {
      state.stage = "deck";
      ctx.rerender();
    });

  document
    .querySelectorAll<HTMLElement>("[data-opponent-count]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const raw = Number(button.dataset.opponentCount);
        const count = TOURNAMENT_OPPONENT_COUNTS.find((value) => value === raw);
        if (count === undefined) return;
        generateField(state, ctx, count);
        state.stage = "opponents";
        ctx.rerender();
      });
    });
}

function bindOpponentsStep(
  state: TournamentState,
  ctx: TournamentContext,
): void {
  document
    .querySelector("#tournament-back-size")
    ?.addEventListener("click", () => {
      state.stage = "size";
      ctx.rerender();
    });

  document.querySelector("#tournament-reroll")?.addEventListener("click", () => {
    generateField(state, ctx, state.opponentCount);
    ctx.rerender();
  });

  document.querySelector("#tournament-start")?.addEventListener("click", () => {
    startTournament(state, ctx);
  });

  document
    .querySelectorAll<HTMLElement>("[data-edit-opponent]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const index = Number(button.dataset.editOpponent);
        if (!Number.isInteger(index) || !state.opponents[index]) return;
        state.editingOpponentIndex = index;
        ctx.rerender();
        showOpponentBuilds(state, ctx, null);
        toggleAppDialog("opponent-deck-picker", true);
      });
    });

  const picker = document.querySelector("#opponent-deck-picker");
  if (!picker) return;
  bindDeckPickerFilter(picker);
  picker.querySelectorAll<HTMLElement>("[data-pick-deck]").forEach((tile) => {
    tile.addEventListener("click", () => {
      const deckId = tile.dataset.deckId;
      if (!deckId) return;
      toggleAppDialog("opponent-deck-picker", false);
      applyOpponentDeck(state, ctx, deckId);
    });
  });
  picker.querySelectorAll<HTMLElement>("[data-builds-deck]").forEach((pill) => {
    pill.addEventListener("click", () => {
      showOpponentBuilds(state, ctx, pill.dataset.leader ?? null);
    });
  });
  picker.querySelectorAll<HTMLElement>("[data-edit-deck]").forEach((tile) => {
    tile.addEventListener("click", () => {
      const index = state.editingOpponentIndex;
      if (index === null) return;
      toggleAppDialog("opponent-deck-picker", false);
      ctx.editDeck({ kind: "opponent", index }, tile.dataset.deckId);
    });
  });
  picker.querySelectorAll<HTMLElement>("[data-delete-deck]").forEach((bin) => {
    bin.addEventListener("click", () => {
      const deckId = bin.dataset.deleteDeck;
      if (!deckId) return;
      const label = ctx.savedDecks[deckId]?.name ?? deckId;
      if (!window.confirm(`Delete "${label}"? This cannot be undone.`)) return;
      ctx.deleteDeck(deckId);
      ctx.rerender();
    });
  });
}

function bindActiveStep(state: TournamentState, ctx: TournamentContext): void {
  document
    .querySelector("#tournament-play-round")
    ?.addEventListener("click", () => {
      playRound(state, ctx);
    });

  document
    .querySelector("#tournament-continue-loss")
    ?.addEventListener("click", () => {
      if (!state.event) return;
      const pairedNext = continueAfterLoss(state.event);
      saveTournament(ctx.storage, state.event);
      if (pairedNext) playAiTables(state, ctx);
      ctx.rerender();
    });

  document
    .querySelector("#tournament-abandon-loss")
    ?.addEventListener("click", () => {
      if (!state.event) return;
      abandonTournament(state.event);
      saveTournament(ctx.storage, state.event);
      ctx.rerender();
    });

  document.querySelector("#tournament-new")?.addEventListener("click", () => {
    resetToSetup(state, ctx, "deck");
  });

  document
    .querySelector("#tournament-same-deck")
    ?.addEventListener("click", () => {
      resetToSetup(state, ctx, "size");
    });

  document.querySelector("#tournament-leave")?.addEventListener("click", () => {
    const event = state.event;
    if (
      event &&
      !tournamentComplete(event) &&
      !window.confirm(
        "Leave this tournament? Your current progress will be discarded.",
      )
    ) {
      return;
    }
    resetToSetup(state, ctx, "deck");
  });
}

export function bind(state: TournamentState, ctx: TournamentContext): void {
  footer.bind();
  bindAppDialogDismissal();
  bindBoardSkinPicker((skin) => {
    ctx.setBoardSkin(skin);
  });
  switch (state.stage) {
    case "deck":
      bindDeckStep(state, ctx);
      break;
    case "size":
      bindSizeStep(state, ctx);
      break;
    case "opponents":
      bindOpponentsStep(state, ctx);
      break;
    case "active":
      bindActiveStep(state, ctx);
      break;
  }
}
