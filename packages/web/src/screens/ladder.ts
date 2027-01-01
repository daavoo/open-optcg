/**
 * The hosted landing page: play the learned model, casual or ranked.
 *
 * One deck -- the player's -- and one button. The opponent is dealt, never
 * picked: in casual by this page, in ranked by the ladder's Worker. Ranked
 * adds a name, the consent that publishes the games, and the table.
 *
 * Only a `--ladder` build routes here (see ../ladder.ts); the state lives in
 * the root store so a trip to the deck editor and back keeps the tab, the
 * name being typed and the table already fetched.
 */
import type { LadderConfig, LadderView } from "@one-piece-sim/ladder";
import { LISTED_AFTER_GAMES } from "@one-piece-sim/ladder";
import { deckDisplayName, findDeckManifest } from "@one-piece-sim/decks";
import { requireKnownCard } from "@one-piece-sim/cards";
import { escapeHtml } from "../card-text.js";
import { deckLeaderName, type SavedDeck } from "../deck-labels.js";
import {
  bindDeckPickerFilter,
  deckPickerDialog,
  renderDeckLeaderPreview,
} from "../deck-select.js";
import { bindAppDialogDismissal, toggleAppDialog } from "../dialogs.js";
import { icon } from "../icons.js";
import * as footer from "./footer.js";

export type LadderMode = "casual" | "ranked";

export interface LadderScreenState {
  mode: LadderMode;
  /** The table, once fetched; null until the Ranked tab is first opened. */
  view: LadderView | null;
  /** What to tell the player: a failed request, a game's result. */
  message: string;
  nameDraft: string;
  editingName: boolean;
  busy: boolean;
}

export function initialLadderState(): LadderScreenState {
  return {
    mode: "casual",
    view: null,
    message: "",
    nameDraft: "",
    editingName: false,
    busy: false,
  };
}

export interface LadderContext {
  config: LadderConfig;
  savedDecks: Record<string, SavedDeck>;
  deck(): string;
  setDeck(deckId: string): void;
  deleteDeck(deckId: string): void;
  editDeck(basedOn?: string): void;
  /** Whether ranked play has been agreed to in this browser. */
  consented(): boolean;
  setConsent(agreed: boolean): void;
  /** Whether the page can reach the learned model; without it there is no bot. */
  modelAvailable(): boolean;
  switchMode(mode: LadderMode): void;
  play(): void;
  saveName(): void;
  forget(): void;
  rerender(): void;
  applyTheme(): void;
}

function leaderName(deckId: string): string {
  const manifest = findDeckManifest(deckId);
  return manifest
    ? requireKnownCard(manifest.leader).name
    : deckDisplayName(deckId);
}

function renderModes(state: LadderScreenState): string {
  const option = (mode: LadderMode, title: string, meta: string) => {
    const picked = state.mode === mode;
    return `<button class="tournament-size-option${picked ? " picked" : ""}" type="button" data-ladder-mode="${mode}" aria-pressed="${picked}">
      <strong class="tournament-size-option-num">${title}</strong>
      <span class="tournament-size-option-meta">${meta}</span>
    </button>`;
  };
  return `<div class="tournament-size-bar ladder-modes" role="group" aria-label="How to play">
    ${option("casual", "Casual", "Nothing leaves this browser")}
    ${option("ranked", "Ranked", "Rated on a public ladder")}
  </div>`;
}

function renderOpponents(config: LadderConfig): string {
  const names = config.opponents.map((entry) =>
    escapeHtml(leaderName(entry.deck)),
  );
  return `<p class="ladder-note">Your opponent is the learned model on one of ${String(config.opponents.length)} decks, dealt at random: ${names.join(", ")}.</p>`;
}

function renderIdentity(state: LadderScreenState): string {
  const you = state.view?.you ?? null;
  if (you && !state.editingName) {
    return `<p class="ladder-identity">Playing as <strong>${escapeHtml(you.name)}<span class="ladder-tag">#${String(you.tag)}</span></strong> · ${String(you.rating)} · ${String(you.wins)}–${String(you.games - you.wins)}
      <button class="text-button" type="button" data-ladder-rename>Change name</button></p>`;
  }
  return `<label class="ladder-name">
      <span>Your name on the ladder</span>
      <input id="ladder-name" type="text" maxlength="20" autocomplete="nickname" spellcheck="false" value="${escapeHtml(state.nameDraft || you?.name || "")}" placeholder="3 to 20 characters" />
    </label>
    ${you ? `<button class="secondary" type="button" data-ladder-save-name>Save name</button>` : ""}`;
}

function renderConsent(ctx: LadderContext): string {
  return `<label class="ladder-consent">
    <input type="checkbox" id="ladder-consent" ${ctx.consented() ? "checked" : ""} />
    <span>Rate my ranked games and publish them in an open dataset: my deck list and every move, with no name and no player id. An unusual deck list can still tie games to one person, and published games cannot be taken back.</span>
  </label>`;
}

function renderTable(state: LadderScreenState): string {
  const view = state.view;
  if (!view) return `<p class="ladder-note">Loading the ladder…</p>`;
  const players = view.players.length
    ? view.players
        .map(
          (
            row,
            index,
          ) => `<tr${view.you && row.name === view.you.name && row.tag === view.you.tag ? ' class="ladder-you"' : ""}>
            <td>${String(index + 1)}</td>
            <td>${escapeHtml(row.name)}<span class="ladder-tag">#${String(row.tag)}</span></td>
            <td>${String(row.rating)}</td>
            <td>${String(row.wins)}–${String(row.games - row.wins)}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="4" class="ladder-empty">Nobody has played ${String(LISTED_AFTER_GAMES)} ranked games yet.</td></tr>`;
  const bots = view.bots
    .map(
      (bot) => `<tr>
        <td>${escapeHtml(leaderName(bot.deck))}</td>
        <td>${String(bot.rating)}</td>
        <td>${String(bot.wins)}–${String(bot.games - bot.wins)}</td>
      </tr>`,
    )
    .join("");
  return `<div class="ladder-tables">
    <table class="ladder-table" aria-label="Players">
      <thead><tr><th>#</th><th>Player</th><th>Rating</th><th>W–L</th></tr></thead>
      <tbody>${players}</tbody>
    </table>
    ${
      bots
        ? `<table class="ladder-table" aria-label="Bots">
      <thead><tr><th>Bot</th><th>Rating</th><th>W–L</th></tr></thead>
      <tbody>${bots}</tbody>
    </table>`
        : ""
    }
  </div>`;
}

export function render(state: LadderScreenState, ctx: LadderContext): string {
  const deck = ctx.deck();
  const ranked = state.mode === "ranked";
  const blocked = !ctx.modelAvailable();
  return `<main class="setup-shell tournament-shell ladder-shell">
    <header class="setup-topbar tournament-topbar">
      <div class="tournament-topbar-left"></div>
      <div class="tournament-topbar-center"><span class="tournament-brand">
        <svg class="brand-mark small"><use href="#brand-hex" /></svg>
        <span class="setup-wordmark">Open OPTCG</span>
      </span></div>
      <nav class="tournament-topbar-right ladder-more" aria-label="Other ways to play">
        <button class="text-button" type="button" data-ladder-go="#1v1">1v1</button>
        <button class="text-button" type="button" data-ladder-go="#tournament">Tournament</button>
      </nav>
    </header>
    <div class="tournament-main ladder-main">
      ${renderModes(state)}
      ${state.message ? `<p class="editor-message tournament-message" role="status">${escapeHtml(state.message)}</p>` : ""}
      <div class="tournament-setup-grid ladder-grid">
        <section class="tournament-setup-self" aria-label="Your deck">
          <div class="tournament-pane-head"><h2 class="tournament-pane-title">Your deck</h2></div>
          <button class="tournament-leader-trigger" type="button" data-open-ladder-picker
            aria-label="${escapeHtml(`Change deck: ${deckLeaderName(deck, ctx.savedDecks)}`)}" title="Change deck">
            ${renderDeckLeaderPreview(ctx.savedDecks, deck)}
          </button>
        </section>
        <section class="ladder-panel" aria-label="${ranked ? "Ranked" : "Casual"}">
          ${renderOpponents(ctx.config)}
          ${
            ranked
              ? `${renderIdentity(state)}
                 ${renderConsent(ctx)}
                 <p class="ladder-note">Fifteen minutes on your clock for the whole game. Leaving a ranked game, or letting the clock run out, counts as a loss.</p>`
              : `<p class="ladder-note">No clock, no rating, and nothing is sent anywhere.</p>`
          }
          <div class="tournament-setup-actions">
            <button class="primary" type="button" id="ladder-play" ${state.busy || blocked ? "disabled" : ""}>${icon("swords", "Find an opponent")}${ranked ? "Play ranked" : "Play casual"}</button>
          </div>
          ${blocked ? `<p class="ladder-note">The learned model could not be loaded, so there is no opponent to play. Check your connection and reload.</p>` : ""}
        </section>
      </div>
      ${
        ranked
          ? `<section class="ladder-board" aria-label="Ladder">
          <h2 class="tournament-pane-title">Ladder</h2>
          ${renderTable(state)}
          ${state.view?.you ? `<button class="text-button ladder-forget" type="button" data-ladder-forget>Forget me: delete my name and my unpublished games</button>` : ""}
        </section>`
          : ""
      }
    </div>
    ${footer.render()}
    ${deckPickerDialog(ctx.savedDecks, "ladder", "Choose your deck", deck)}
  </main>`;
}

export function bind(state: LadderScreenState, ctx: LadderContext): void {
  footer.bind();
  // The rest of the app is still here, a hash away: the lobby only replaces
  // what the bare address opens on (see showHome in ../main.ts).
  document.querySelectorAll<HTMLElement>("[data-ladder-go]").forEach((link) => {
    link.addEventListener("click", () => {
      window.location.hash = link.dataset.ladderGo ?? "";
    });
  });
  bindAppDialogDismissal();
  document
    .querySelectorAll<HTMLElement>("[data-ladder-mode]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        ctx.switchMode(button.dataset.ladderMode as LadderMode);
      });
    });
  document
    .querySelector("[data-open-ladder-picker]")
    ?.addEventListener("click", () => {
      toggleAppDialog("ladder-deck-picker", true);
    });
  const picker = document.querySelector("#ladder-deck-picker");
  if (picker) {
    bindDeckPickerFilter(picker);
    picker.querySelectorAll<HTMLElement>("[data-pick-deck]").forEach((tile) => {
      tile.addEventListener("click", () => {
        toggleAppDialog("ladder-deck-picker", false);
        ctx.setDeck(tile.dataset.deckId ?? ctx.deck());
      });
    });
    picker.querySelectorAll<HTMLElement>("[data-edit-deck]").forEach((tile) => {
      tile.addEventListener("click", () => {
        ctx.editDeck(tile.dataset.deckId);
      });
    });
    picker
      .querySelectorAll<HTMLElement>("[data-delete-deck]")
      .forEach((bin) => {
        bin.addEventListener("click", () => {
          const deckId = bin.dataset.deleteDeck;
          if (!deckId) return;
          const label = ctx.savedDecks[deckId]?.name ?? deckId;
          if (!window.confirm(`Delete "${label}"? This cannot be undone.`))
            return;
          ctx.deleteDeck(deckId);
        });
      });
  }
  const name = document.querySelector<HTMLInputElement>("#ladder-name");
  name?.addEventListener("input", () => {
    state.nameDraft = name.value;
  });
  document
    .querySelector("[data-ladder-rename]")
    ?.addEventListener("click", () => {
      state.editingName = true;
      state.nameDraft = state.view?.you?.name ?? "";
      ctx.rerender();
    });
  document
    .querySelector("[data-ladder-save-name]")
    ?.addEventListener("click", () => {
      ctx.saveName();
    });
  document
    .querySelector<HTMLInputElement>("#ladder-consent")
    ?.addEventListener("change", (event) => {
      ctx.setConsent((event.target as HTMLInputElement).checked);
    });
  document.querySelector("#ladder-play")?.addEventListener("click", () => {
    ctx.play();
  });
  document
    .querySelector("[data-ladder-forget]")
    ?.addEventListener("click", () => {
      ctx.forget();
    });
  ctx.applyTheme();
}
