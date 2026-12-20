import { requireKnownCard } from "@one-piece-sim/cards";
import {
  deckDisplayName,
  findDeckManifest,
  isDeckBuildId,
  SELECTABLE_DECK_IDS,
} from "@one-piece-sim/decks";
import { assetUrl } from "./assets.js";
import { defaultDeckFor } from "./deck-builds-view.js";
import {
  builtInDeckStandings,
  orderByWinRate,
  type DeckStandings,
} from "./deck-standings.js";
import { escapeHtml } from "./card-text.js";
import { icon } from "./icons.js";
import { deckManifestFor, type SavedDeck } from "./deck-labels.js";

/**
 * The deck a seat plays: the button that shows it, and the picker it opens.
 */

export function renderDeckLeaderPreview(
  savedDecks: Record<string, SavedDeck>,
  deck: string,
): string {
  const manifest = deckManifestFor(deck, savedDecks);
  if (!manifest) return `<div class="deck-select-preview empty"></div>`;
  const leader = requireKnownCard(manifest.leader);
  const art = assetUrl(leader.cardNumber);
  const color = leader.colors?.[0]?.toLowerCase() ?? "neutral";
  return `<div class="deck-select-preview" title="${escapeHtml(leader.name)}"><div class="game-card deck-select-leader-card ${art ? "has-art" : ""}" style="--card-color:var(--${color})${art ? `;--card-art:url('${art}')` : ""}" role="img" aria-label="${escapeHtml(leader.name)} leader card"><span class="card-top"><b>L</b><small>${leader.cardNumber}</small></span><strong>${escapeHtml(leader.name)}</strong></div></div>`;
}

/** Names compared without the punctuation they disagree about: a name a
    player gave a deck may write "Eustass Kid" for a Leader printed
    `Eustass"Captain"Kid`, or "Monkey.D.Luffy" for "Monkey.D. Luffy". */
function compact(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Whether a deck's own name already says who its Leader is.
 *
 * A shipped deck's always does, since it is the Leader's name; the nickname
 * inside a Leader's printed name is often left out of a name a player typed,
 * so the quoted part is dropped before comparing.
 */
function namesLeader(name: string, leaderName: string): boolean {
  const haystack = compact(name);
  const withoutNickname = leaderName.replace(/["'“”][^"'“”]*["'“”]/g, "");
  return (
    haystack.includes(compact(leaderName)) ||
    haystack.includes(compact(withoutNickname))
  );
}

/**
 * One deck's label, as both the picker's tiles and the select's options print
 * it: a shipped deck by its Leader and colours ({@link deckDisplayName}), a
 * saved deck by the name it was given.
 *
 * A build of a Leader (`@one-piece-sim/decks`'s `DECK_BUILDS`) is named by
 * its Leader alone, as the picker's Leader tile is: which build the seat
 * plays is read in the builds view, not off a name.
 *
 * The Leader is appended only when the name does not already carry it, which
 * a shipped deck's always does; a deck the player named themselves ("MyST31")
 * usually does not, and that is the case the suffix is for.
 */
export function pickerDeckLabel(
  savedDecks: Record<string, SavedDeck>,
  deckId: string,
): string {
  const saved = savedDecks[deckId];
  if (!saved && isDeckBuildId(deckId)) {
    return leaderTitle(findDeckManifest(deckId)!.leader);
  }
  const name = saved ? saved.name : deckDisplayName(deckId);
  const manifest = deckManifestFor(deckId, savedDecks);
  if (!manifest) return name;
  const leaderName = requireKnownCard(manifest.leader).name;
  return namesLeader(name, leaderName) ? name : `${name} · ${leaderName}`;
}

/**
 * The deck a seat is set to, as a button that opens the picker.
 *
 * A dropdown of ids was the wrong control for this choice: what tells two
 * decks apart is the Leader on the front of them, and a `<select>` can only
 * print its name. So the closed state shows the Leader card the deck is built
 * around, and choosing happens in a grid of those cards (see
 * {@link deckPickerDialog}). The value itself lives in a hidden field beside
 * this button, which is what the form reads on submit.
 *
 * Nothing is printed under the card. The Leader is the deck at a glance, and
 * its name and colours are one click away in the picker, where every deck is read side by side. The name is still
 * carried twice for the readers a card face does not serve: as the button's
 * `title`, for a pointer that hovers rather than clicks, and as screen-reader
 * text, which is the only identification of the chosen deck a screen reader
 * gets. "Change deck" is layered over the card, arriving on hover and on
 * keyboard focus, where it answers the question the pointer just asked.
 */
export function deckChoiceButton(
  savedDecks: Record<string, SavedDeck>,
  seat: string,
  selected: string,
): string {
  return `<div class="deck-choice">
    <input type="hidden" id="${seat}-deck" value="${escapeHtml(selected)}" />
    <button class="deck-choice-button" type="button" data-open-picker="${seat}" title="${escapeHtml(pickerDeckLabel(savedDecks, selected))}">
      <span class="deck-choice-card">
        ${renderDeckLeaderPreview(savedDecks, selected)}
        <span class="deck-choice-change">Change deck</span>
      </span>
      <strong id="${seat}-deck-label" class="sr-only">${escapeHtml(pickerDeckLabel(savedDecks, selected))}</strong>
    </button>
  </div>`;
}

/** A Leader as its tile names it: "Boa Hancock (Blue/Yellow)". */
export function leaderTitle(leader: string): string {
  const card = requireKnownCard(leader);
  return `${card.name} (${card.colors?.join("/") ?? "No colour"})`;
}

/**
 * The decks on offer, in the two sections the picker shows.
 *
 * Decks of the player's own come first and are always their own section, even
 * when it is empty and holds only the builder slot: they are the few decks in
 * the list whose names mean something to the person reading.
 *
 * The rest is one tile per Leader, not one per list. Where a list came from --
 * a product, Bandai's feature page, an event -- says little about which to
 * play, and a Leader's lists are mostly the same fifty cards; the builds view
 * (`deck-builds-view.ts`) is where they are told apart. A Leader's entry is
 * the list its tile deals, its best build ({@link defaultDeckFor}), and the
 * Leaders are ordered by that list's model win rate, best first, the Leaders
 * without one after them in the order the shipped lists come in.
 */
export interface DeckGroup {
  key: "saved" | "leaders";
  label: string;
  deckIds: string[];
}

/** Exported for its tests, which pass `standings` rather than building a
    page with them inlined. */
export function deckGroups(
  saved: readonly string[],
  standings: DeckStandings | null = builtInDeckStandings(),
): DeckGroup[] {
  const leaders = [
    ...new Set(
      SELECTABLE_DECK_IDS.map((deckId) => findDeckManifest(deckId)!.leader),
    ),
  ];
  const defaults = leaders.map(
    (leader) => defaultDeckFor(leader, standings) ?? leader,
  );
  return [
    { key: "saved", label: "Your decks", deckIds: [...saved] },
    {
      key: "leaders",
      label: "Leaders",
      deckIds: orderByWinRate(defaults, {
        model: standings?.model ?? "",
        decks: standings?.builds ?? {},
      }),
    },
  ];
}

/** What a tile's filter matches against: the label the tile prints, plus the
    Leader's name, number and colours, which a label may not carry -- a saved
    deck's name says nothing about its colour. Lower-cased once here so the
    filter compares without re-reading any card. */
function deckFilterText(label: string, leader: string | undefined): string {
  const card = leader ? requireKnownCard(leader) : undefined;
  return [
    label,
    card?.name ?? "",
    card?.cardNumber ?? "",
    ...(card?.colors ?? []),
  ]
    .join(" ")
    .toLowerCase();
}

/**
 * Whether the tile for `leader` stands for the seat's deck: any list of that
 * Leader the app knows, shipped or a build, but not a deck of the player's
 * own, which has its own tile.
 */
export function playsLeader(selected: string, leader: string): boolean {
  return findDeckManifest(selected)?.leader === leader;
}

/**
 * The grid the deck is picked from: the player's own decks, then every Leader
 * as its card.
 *
 * A Leader's tile deals its best build in one click; the icon on its corner
 * opens the builds view, where the other lists are, each one playable and
 * each one openable as a copy in the deck editor. A deck of the player's own
 * keeps the gear that opens it in the editor, and the bin that deletes it.
 */
export function deckPickerDialog(
  savedDecks: Record<string, SavedDeck>,
  seat: string,
  title: string,
  selected: string,
): string {
  const [own, leaders] = deckGroups(Object.keys(savedDecks));
  const savedTile = (deckId: string): string => {
    const label = pickerDeckLabel(savedDecks, deckId);
    return `<div class="deck-tile-wrap" data-deck-filter="${escapeHtml(deckFilterText(label, deckManifestFor(deckId, savedDecks)?.leader))}">
        <button class="deck-tile ${deckId === selected ? "picked" : ""}" type="button" data-pick-deck="${seat}" data-deck-id="${escapeHtml(deckId)}" aria-pressed="${deckId === selected}">
          ${renderDeckLeaderPreview(savedDecks, deckId)}
          <span class="deck-tile-name">${escapeHtml(label)}</span>
        </button>
        <button class="deck-tile-edit" type="button" data-edit-deck="${seat}" data-deck-id="${escapeHtml(deckId)}" title="Open ${escapeHtml(label)} in the deck editor">${icon("settings", `Open ${label} in the deck editor`)}</button>
        <button class="deck-tile-delete" type="button" data-delete-deck="${escapeHtml(deckId)}" title="Delete ${escapeHtml(label)}">${icon("trash-2", `Delete ${label}`)}</button>
      </div>`;
  };
  const leaderTile = (deckId: string): string => {
    const leader = findDeckManifest(deckId)!.leader;
    const label = leaderTitle(leader);
    const picked = playsLeader(selected, leader);
    return `<div class="deck-tile-wrap" data-deck-filter="${escapeHtml(deckFilterText(label, leader))}">
        <button class="deck-tile ${picked ? "picked" : ""}" type="button" data-pick-deck="${seat}" data-deck-id="${escapeHtml(deckId)}" data-leader="${escapeHtml(leader)}" aria-pressed="${picked}">
          ${renderDeckLeaderPreview(savedDecks, deckId)}
          <span class="deck-tile-name">${escapeHtml(label)}</span>
        </button>
        <button class="deck-tile-builds" type="button" data-builds-deck="${seat}" data-leader="${escapeHtml(leader)}" title="${escapeHtml(`Builds of ${label}`)}">${icon("layers", `Builds of ${label}`)}</button>
      </div>`;
  };
  // First position, before every finished deck: the empty slot is how a player
  // learns the builder exists at the moment they are looking at decks.
  const builder = `<button class="deck-tile deck-tile-builder" type="button" data-edit-deck="${seat}">
        <span class="deck-tile-slot" aria-hidden="true">+</span>
        <span class="deck-tile-name">Build and save your own deck</span>
      </button>`;
  const ownShelf = `<section class="deck-picker-group"><h3>${escapeHtml(own!.label)}</h3><div class="deck-picker-grid">${builder}${own!.deckIds.map(savedTile).join("")}</div></section>`;
  const leaderShelf = `<section class="deck-picker-group">
      <div class="deck-picker-group-head"><h3>${escapeHtml(leaders!.label)}</h3><label class="deck-picker-filter"><span class="sr-only">Filter Leaders</span><input type="search" data-deck-filter-input placeholder="Filter by name, number or colour" autocomplete="off" /></label></div>
      <div class="deck-picker-grid">${leaders!.deckIds.map(leaderTile).join("")}</div>
      <p class="deck-picker-empty muted small" hidden>No Leader matches.</p>
    </section>`;
  return `<div class="app-dialog-backdrop" id="${seat}-deck-picker" hidden>
    <div class="app-dialog deck-picker" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="app-dialog-head">
        <h2>${escapeHtml(title)}</h2>
        <button class="text-button" type="button" data-close-dialog="${seat}-deck-picker">${icon("x", "Close")}Close</button>
      </div>
      <div class="deck-picker-shelves">${ownShelf}${leaderShelf}</div>
      <div class="deck-builds" id="${seat}-deck-builds" hidden></div>
    </div>
  </div>`;
}

/**
 * Wire a picker's filter. It hides tiles in place rather than re-rendering, so
 * the tiles' own click bindings survive it.
 */
export function bindDeckPickerFilter(picker: Element): void {
  picker
    .querySelectorAll<HTMLInputElement>("[data-deck-filter-input]")
    .forEach((input) => {
      const panel = input.closest(".deck-picker-group");
      if (!panel) return;
      input.addEventListener("input", () => {
        const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
        let shown = 0;
        panel
          .querySelectorAll<HTMLElement>(".deck-tile-wrap")
          .forEach((wrap) => {
            const text = wrap.dataset.deckFilter ?? "";
            const match = terms.every((term) => text.includes(term));
            wrap.hidden = !match;
            if (match) shown += 1;
          });
        panel
          .querySelector(".deck-picker-empty")
          ?.toggleAttribute("hidden", shown > 0);
      });
    });
}
