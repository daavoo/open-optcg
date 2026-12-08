import { requireKnownCard } from "@one-piece-sim/cards";
import {
  SELECTABLE_DECK_IDS,
  deckBuildsFor,
  findDeckManifest,
  recommendedDeckFor,
} from "@one-piece-sim/decks";
import { assetUrl } from "./assets.js";
import { escapeHtml } from "./card-text.js";
import {
  builtInDeckStandings,
  orderByWinRate,
  type DeckStanding,
  type DeckStandings,
} from "./deck-standings.js";
import { renderCardDetailDialog } from "./dialogs.js";
import { hydrateIcons, icon } from "./icons.js";

/**
 * A Leader's builds in the deck picker: every list the app knows under that
 * Leader -- its shipped lists and the builds in `@one-piece-sim/decks`
 * (`DECK_BUILDS`) -- best first, and the cards that set the chosen one apart
 * from the best.
 *
 * The player sees the order, not the figures behind it. The rates are the
 * learned model's against one fixed field, which is a fair way to rank one
 * Leader's lists against each other and a misleading number to read as how
 * good a deck is.
 */

/** One row of a Leader's build list. */
export interface BuildOption {
  /** A shipped deck id or a build id: either deals as the seat's deck. */
  id: string;
  /** Where the list came from, for a build. */
  source?: string;
  /** The first web address in {@link source}, linked from the detail. */
  sourceUrl?: string;
  /** What the list is ranked by; never shown. */
  rate?: DeckStanding;
}

/** How many lists a Leader offers: a short choice between its best builds,
    not every list anyone has played with it. A list past the cut still
    deals from a saved selection, a trace or a replay; it is only not
    offered. */
export const BUILDS_PER_LEADER = 5;

/** A list's cards, ignoring how many of each: two lists with the same key are
    the same build at different counts. */
function cardSetKey(id: string): string {
  return Object.keys(findDeckManifest(id)?.cards ?? {})
    .sort()
    .join(",");
}

/**
 * Every list under `leader`, best model win rate first
 * ({@link DeckStandings.builds}), keeping only the first of the lists that
 * play the same cards: a list that differs from a better one only in its
 * counts is not a different build to a player choosing between them. Only
 * the first {@link BUILDS_PER_LEADER} are offered. Lists
 * without a rate follow in the order they would otherwise read: the
 * recommended list, the other shipped lists, then the builds in their data
 * order -- so no rates at all leaves exactly that order.
 */
export function leaderBuildOptions(
  leader: string,
  standings: DeckStandings | null = builtInDeckStandings(),
): BuildOption[] {
  const recommended = recommendedDeckFor(leader);
  const rates = standings?.builds ?? {};
  const rateOf = (id: string): DeckStanding | undefined =>
    Object.hasOwn(rates, id) ? rates[id] : undefined;
  const shipped = SELECTABLE_DECK_IDS.filter(
    (id) => findDeckManifest(id)?.leader === leader,
  ).sort(
    (left, right) =>
      Number(right === recommended) - Number(left === recommended),
  );
  const options = new Map<string, BuildOption>();
  for (const id of shipped) {
    const rate = rateOf(id);
    options.set(id, { id, ...(rate ? { rate } : {}) });
  }
  for (const build of deckBuildsFor(leader)) {
    const rate = rateOf(build.id);
    const url = /https?:\/\/[^\s)]+/.exec(build.source)?.[0];
    options.set(build.id, {
      id: build.id,
      source: build.source,
      ...(url ? { sourceUrl: url } : {}),
      ...(rate ? { rate } : {}),
    });
  }
  const seen = new Set<string>();
  return orderByWinRate([...options.keys()], {
    model: standings?.model ?? "",
    decks: rates,
  })
    .flatMap((id) => {
      const key = cardSetKey(id);
      if (seen.has(key)) return [];
      seen.add(key);
      return [options.get(id)!];
    })
    .slice(0, BUILDS_PER_LEADER);
}

/** The list a Leader's tile deals: the first of {@link leaderBuildOptions}. */
export function defaultDeckFor(
  leader: string,
  standings: DeckStandings | null = builtInDeckStandings(),
): string | undefined {
  return leaderBuildOptions(leader, standings)[0]?.id;
}

/** One card of a build, as the detail draws it beside the reference list. */
export interface BuildCardRow {
  cardNumber: string;
  /** Copies in the build; 0 for a card only the reference list plays. */
  count: number;
  /** Copies in the reference list. */
  reference: number;
  /** Whether the build plays it differently from the reference list:
      a card it adds, plays more or fewer of, or drops. */
  differs: boolean;
}

/** Cost, then card number: the order the deck editor's catalog reads in. */
function byCost(left: string, right: string): number {
  const cost = (cardNumber: string): number =>
    requireKnownCard(cardNumber).cost ?? Number.POSITIVE_INFINITY;
  return cost(left) - cost(right) || left.localeCompare(right);
}

/**
 * A build's cards against a reference list: the cards it plays differently
 * first -- added, changed count, and dropped (count 0) -- then the cards both
 * play the same, each group by cost.
 */
export function buildCardRows(
  cards: Readonly<Record<string, number>>,
  reference: Readonly<Record<string, number>>,
): BuildCardRow[] {
  const numbers = [
    ...new Set([...Object.keys(cards), ...Object.keys(reference)]),
  ];
  const rows = numbers.map((cardNumber) => {
    const count = cards[cardNumber] ?? 0;
    const inReference = reference[cardNumber] ?? 0;
    return {
      cardNumber,
      count,
      reference: inReference,
      differs: count !== inReference,
    };
  });
  const group = (differs: boolean): BuildCardRow[] =>
    rows
      .filter((row) => row.differs === differs)
      .sort((left, right) => byCost(left.cardNumber, right.cardNumber));
  return [...group(true), ...group(false)];
}

/**
 * What a row in the list says about its build, in place of a title: the cards
 * it plays that the first build does not, and the ones it leaves out. Every
 * build after the first has at least one of either, since
 * {@link leaderBuildOptions} keeps one list per set of cards.
 */
export function buildSummary(
  cards: Readonly<Record<string, number>>,
  reference: Readonly<Record<string, number>>,
): string {
  const rows = buildCardRows(cards, reference);
  const names = (keep: (row: BuildCardRow) => boolean): string =>
    rows
      .filter(keep)
      .map((row) => requireKnownCard(row.cardNumber).name)
      .join(", ");
  const added = names((row) => row.reference === 0);
  const dropped = names((row) => row.count === 0);
  return [added && `+ ${added}`, dropped && `− ${dropped}`]
    .filter(Boolean)
    .join(" · ");
}

function cardTile(row: BuildCardRow, compared: boolean): string {
  const card = requireKnownCard(row.cardNumber);
  const art = assetUrl(card.cardNumber);
  const color = card.colors?.[0]?.toLowerCase() ?? "neutral";
  const dropped = row.count === 0;
  const kind = !compared
    ? ""
    : dropped
      ? "dropped"
      : row.differs
        ? "differs"
        : "shared";
  const delta =
    compared && row.differs
      ? `<span class="deck-build-card-was">${row.reference > 0 ? `was ${row.reference}` : "new"}</span>`
      : "";
  const label = `${card.name}, ${card.cardNumber}: ${row.count} ${row.count === 1 ? "copy" : "copies"}${compared && row.differs ? `, the first build plays ${row.reference}` : ""}`;
  return `<li class="deck-build-card ${kind}" title="${escapeHtml(label)}">
      <button class="game-card deck-build-card-face ${art ? "has-art" : ""}" type="button" style="--card-color:var(--${color})${art ? `;--card-art:url('${art}')` : ""}" data-inspect-card="${card.cardNumber}" aria-label="${escapeHtml(`View ${label}`)}"><span class="card-top"><b>${card.cost ?? "–"}</b><small>${card.cardNumber}</small></span><strong>${escapeHtml(card.name)}</strong></button>
      <span class="deck-build-card-count"><b>×${row.count}</b>${delta}</span>
    </li>`;
}

/** The chosen list's cards and the buttons that play it or open a copy of it
    in the deck editor. */
export function renderBuildDetail(
  option: BuildOption,
  referenceId: string,
): string {
  const manifest = findDeckManifest(option.id);
  const reference = findDeckManifest(referenceId);
  if (!manifest) return "";
  const compared = option.id !== referenceId && Boolean(reference);
  const rows = buildCardRows(
    manifest.cards,
    reference?.cards ?? manifest.cards,
  );
  const differing = rows.filter((row) => row.differs);
  const shared = rows.filter((row) => !row.differs);
  // Where the list was read from, as a link and nothing more: a button opened
  // in script, as the footer's is, since the artifact holds no external
  // `href` (`tools/build-web.ts`).
  const source = option.sourceUrl
    ? `<small>From <button class="text-button deck-build-source" type="button" data-open-source="${escapeHtml(option.sourceUrl)}" title="${escapeHtml(option.sourceUrl)}">${escapeHtml(new URL(option.sourceUrl).hostname.replace(/^www\./, ""))}</button></small>`
    : "";
  const groups = compared
    ? `<section class="deck-build-group differs"><h4>Differs from the first build <span>${differing.length}</span></h4><ul class="deck-build-strip">${differing.map((row) => cardTile(row, true)).join("")}</ul></section>
       <section class="deck-build-group shared"><h4>Shared core <span>${shared.length}</span></h4><ul class="deck-build-strip">${shared.map((row) => cardTile(row, true)).join("")}</ul></section>`
    : `<section class="deck-build-group"><h4>Cards <span>${rows.length}</span></h4><ul class="deck-build-strip">${rows.map((row) => cardTile(row, false)).join("")}</ul></section>`;
  return `<div class="deck-build-detail-head">
      <div class="deck-build-detail-title">${source}</div>
      <div class="deck-build-detail-actions">
        <button class="text-button" type="button" data-edit-build="${escapeHtml(option.id)}">${icon("copy", "Edit a copy")}Edit a copy</button>
        <button class="primary" type="button" data-play-build="${escapeHtml(option.id)}">${icon("play", "Play")}Play this build</button>
      </div>
    </div>
    <div class="deck-build-cards">${groups}</div>`;
}

/**
 * The builds view for `leader`, with `selectedId` (a list of that Leader)
 * shown in the detail, or the first build when it is not one of them. The
 * list is buttons, one pressed; the detail is re-rendered in place when
 * another is pressed.
 */
export function renderDeckBuilds(
  leader: string,
  selectedId: string,
  standings: DeckStandings | null = builtInDeckStandings(),
): string {
  const options = leaderBuildOptions(leader, standings);
  if (options.length === 0) return "";
  const referenceId = options[0]!.id;
  const reference = findDeckManifest(referenceId)!.cards;
  const selected =
    options.find((option) => option.id === selectedId) ?? options[0]!;
  const card = requireKnownCard(leader);
  const list = options
    .map((option, index) => {
      const summary =
        index === 0
          ? "Default"
          : buildSummary(findDeckManifest(option.id)!.cards, reference);
      return `<button class="deck-build-option" type="button" data-build-option="${escapeHtml(option.id)}" aria-pressed="${option.id === selected.id}" title="${escapeHtml(summary)}">
        <span class="deck-build-option-rank">${index + 1}</span>
        <span class="deck-build-option-name">${escapeHtml(summary)}</span>
      </button>`;
    })
    .join("");
  return `<div class="deck-builds-head">
      <button class="text-button" type="button" data-builds-back>${icon("arrow-left", "Back")}All decks</button>
      <div class="deck-builds-title">
        <h3>${escapeHtml(card.name)} builds</h3>
        <p class="muted small">Best first, by how the learned model plays each.</p>
      </div>
    </div>
    <div class="deck-builds-body">
      <div class="deck-builds-list" role="group" aria-label="${escapeHtml(`Builds of ${card.name}`)}">${list}</div>
      <div class="deck-build-detail" data-build-detail data-reference="${escapeHtml(referenceId)}" aria-live="polite">${renderBuildDetail(selected, referenceId)}</div>
    </div>`;
}

/**
 * Wire a rendered builds view: a pressed build fills the detail, the arrow
 * keys walk the list, and the exits are handed back to the caller.
 */
export function bindDeckBuilds(
  view: HTMLElement,
  leader: string,
  handlers: {
    play(buildId: string): void;
    edit(buildId: string): void;
    back(): void;
  },
  standings: DeckStandings | null = builtInDeckStandings(),
): void {
  const options = leaderBuildOptions(leader, standings);
  const buttons = [
    ...view.querySelectorAll<HTMLButtonElement>("[data-build-option]"),
  ];
  const detail = view.querySelector<HTMLElement>("[data-build-detail]");
  const referenceId = detail?.dataset.reference ?? options[0]?.id ?? "";
  const bindActions = (): void => {
    view
      .querySelector<HTMLButtonElement>("[data-play-build]")
      ?.addEventListener("click", (event) => {
        const id = (event.currentTarget as HTMLElement).dataset.playBuild;
        if (id) handlers.play(id);
      });
    view
      .querySelector<HTMLButtonElement>("[data-edit-build]")
      ?.addEventListener("click", (event) => {
        const id = (event.currentTarget as HTMLElement).dataset.editBuild;
        if (id) handlers.edit(id);
      });
    view
      .querySelectorAll<HTMLElement>("[data-inspect-card]")
      .forEach((card) => {
        card.addEventListener("click", () => {
          showCardDetail(card.dataset.inspectCard!, card);
        });
      });
    view
      .querySelector<HTMLButtonElement>("[data-open-source]")
      ?.addEventListener("click", (event) => {
        const url = (event.currentTarget as HTMLElement).dataset.openSource;
        if (url) window.open(url, "_blank", "noopener");
      });
  };
  const choose = (button: HTMLButtonElement): void => {
    const option = options.find(
      (candidate) => candidate.id === button.dataset.buildOption,
    );
    if (!option || !detail) return;
    for (const other of buttons) {
      other.setAttribute("aria-pressed", String(other === button));
    }
    detail.innerHTML = renderBuildDetail(option, referenceId);
    detail.scrollTop = 0;
    hydrateIcons();
    bindActions();
  };
  buttons.forEach((button, index) => {
    button.addEventListener("click", () => {
      choose(button);
    });
    button.addEventListener("keydown", (event) => {
      const step =
        event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = buttons[(index + step + buttons.length) % buttons.length]!;
      choose(next);
      next.focus();
    });
  });
  view.querySelector("[data-builds-back]")?.addEventListener("click", () => {
    handlers.back();
  });
  bindActions();
}

/**
 * The card-detail popup over the picker, for a card in a build. The setup
 * screen does not re-render to raise a popup the way the editor and the game
 * do, since that would close the picker it is raised from; this one is added
 * beside it and removed again, and focus goes back to the card it came from.
 */
function showCardDetail(cardNumber: string, from: HTMLElement): void {
  const host = document.createElement("div");
  host.className = "deck-build-card-detail";
  host.innerHTML = renderCardDetailDialog({
    cardDetailCard: cardNumber,
    cardDetailInstance: null,
  });
  const close = (): void => {
    host.remove();
    document.removeEventListener("keydown", onKey, true);
    from.focus({ preventScroll: true });
  };
  // Capture, so Escape closes the card and not the picker under it.
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  host
    .querySelectorAll<HTMLElement>("[data-close-card-detail]")
    .forEach((element) => {
      element.addEventListener("click", (event) => {
        if (
          element.classList.contains("card-detail-backdrop") &&
          event.target !== element
        )
          return;
        close();
      });
    });
  document.addEventListener("keydown", onKey, true);
  document.body.append(host);
  hydrateIcons();
  host
    .querySelector<HTMLElement>(".card-detail-close")
    ?.focus({ preventScroll: true });
}
