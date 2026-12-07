import { requireKnownCard } from "@one-piece-sim/cards";
import {
  SELECTABLE_DECK_IDS,
  deckBuildsFor,
  deckDisplayName,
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
import { hydrateIcons, icon } from "./icons.js";

/**
 * A Leader's builds in the deck picker: every list the app knows under that
 * Leader -- its shipped lists and the builds in `@one-piece-sim/decks`
 * (`DECK_BUILDS`) -- with how the learned model does with each, and the cards
 * that set the chosen one apart from the list the app recommends.
 */

/** One row of a Leader's build list. */
export interface BuildOption {
  /** A shipped deck id or a build id: either deals as the seat's deck. */
  id: string;
  /** The event, placing or builder the list is known by. */
  title: string;
  /** Where the list came from, for a build. */
  source?: string;
  /** The first web address in {@link source}, linked from the detail. */
  sourceUrl?: string;
  shipped: boolean;
  /** The list the app hands a player for this Leader, which the others are
      compared against. */
  recommended: boolean;
  rate?: DeckStanding;
}

/** Where a shipped list came from, read off the end of its id. */
function shippedOrigin(deckId: string): string {
  const at = deckId.lastIndexOf(" - ");
  return at < 0 ? deckId : deckId.slice(at + 3);
}

/** The list a Leader's builds are compared against: its recommended shipped
    list, else the deck the player opened them from. */
export function referenceDeckFor(deckId: string): string {
  const leader = findDeckManifest(deckId)?.leader;
  return (leader && recommendedDeckFor(leader)) ?? deckId;
}

/** How many lists the builds view offers under this deck's Leader, the deck
    itself among them: zero for a Leader with no builds beyond its shipped
    lists, which gets no builds view. */
export function buildCountFor(deckId: string): number {
  const leader = findDeckManifest(deckId)?.leader;
  if (!leader) return 0;
  const builds = deckBuildsFor(leader).length;
  return builds === 0
    ? 0
    : builds +
        SELECTABLE_DECK_IDS.filter(
          (id) => findDeckManifest(id)?.leader === leader,
        ).length;
}

/**
 * Every list under the Leader of `deckId`, best model win rate first
 * ({@link DeckStandings.builds}). Lists without a rate follow in the order
 * they would otherwise read: the recommended list, the other shipped lists,
 * then the builds in their data order -- so no rates at all leaves exactly
 * that order.
 */
export function leaderBuildOptions(
  deckId: string,
  standings: DeckStandings | null = builtInDeckStandings(),
): BuildOption[] {
  const leader = findDeckManifest(deckId)?.leader;
  if (!leader) return [];
  const recommended = referenceDeckFor(deckId);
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
    options.set(id, {
      id,
      title: shippedOrigin(id),
      shipped: true,
      recommended: id === recommended,
      ...(rate ? { rate } : {}),
    });
  }
  for (const build of deckBuildsFor(leader)) {
    const rate = rateOf(build.id);
    const url = /https?:\/\/[^\s)]+/.exec(build.source)?.[0];
    options.set(build.id, {
      id: build.id,
      title: build.label,
      source: build.source,
      ...(url ? { sourceUrl: url } : {}),
      shipped: false,
      recommended: false,
      ...(rate ? { rate } : {}),
    });
  }
  return orderByWinRate([...options.keys()], {
    model: standings?.model ?? "",
    decks: rates,
  }).map((id) => options.get(id)!);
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

function percent(rate: DeckStanding): string {
  return `${Math.round(rate.winRate * 100)}%`;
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
  const label = `${card.name}, ${card.cardNumber}: ${row.count} ${row.count === 1 ? "copy" : "copies"}${compared && row.differs ? `, the recommended list plays ${row.reference}` : ""}`;
  return `<li class="deck-build-card ${kind}" title="${escapeHtml(label)}">
      <span class="game-card deck-build-card-face ${art ? "has-art" : ""}" style="--card-color:var(--${color})${art ? `;--card-art:url('${art}')` : ""}" role="img" aria-label="${escapeHtml(label)}"><span class="card-top"><b>${card.cost ?? "–"}</b><small>${card.cardNumber}</small></span><strong>${escapeHtml(card.name)}</strong></span>
      <span class="deck-build-card-count"><b>×${row.count}</b>${delta}</span>
    </li>`;
}

/** The chosen list's cards and the button that plays it. */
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
  // The source's prose, with its web addresses taken out and the first one
  // offered as a link: a button opened in script, as the footer's is, since
  // the artifact holds no external `href` (`tools/build-web.ts`).
  const prose = option.source
    ?.replace(/https?:\/\/[^\s)]+/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[\s;,:]+$/g, "")
    .trim();
  const link = option.sourceUrl
    ? ` <button class="text-button deck-build-source" type="button" data-open-source="${escapeHtml(option.sourceUrl)}" title="${escapeHtml(option.sourceUrl)}">${escapeHtml(new URL(option.sourceUrl).hostname.replace(/^www\./, ""))}</button>`
    : "";
  const source = option.source
    ? `<span>${escapeHtml(prose ?? "")}</span>${link}`
    : `<span>${option.recommended ? "The app's recommended list" : "Shipped with the app"}</span>`;
  const groups = compared
    ? `<section class="deck-build-group differs"><h4>Differs from the recommended list <span>${differing.length}</span></h4><ul class="deck-build-strip">${differing.map((row) => cardTile(row, true)).join("")}</ul></section>
       <section class="deck-build-group shared"><h4>Shared core <span>${shared.length}</span></h4><ul class="deck-build-strip">${shared.map((row) => cardTile(row, true)).join("")}</ul></section>`
    : `<section class="deck-build-group"><h4>${option.recommended ? "The recommended list" : "This list"} <span>${rows.length}</span></h4><ul class="deck-build-strip">${rows.map((row) => cardTile(row, false)).join("")}</ul></section>`;
  return `<div class="deck-build-detail-head">
      <div class="deck-build-detail-title">
        <strong>${escapeHtml(option.title)}</strong>
        <small>${source}${option.rate ? ` · model win rate ${percent(option.rate)} over ${option.rate.games} games` : ""}</small>
      </div>
      <button class="primary" type="button" data-play-build="${escapeHtml(option.id)}">${icon("play", "Play")}Play this build</button>
    </div>
    <div class="deck-build-cards">${groups}</div>`;
}

/**
 * The builds view for the Leader of `deckId`, with `selectedId` (a list of
 * that Leader) shown in the detail. The list is buttons, one pressed; the
 * detail is re-rendered in place when another is pressed.
 */
export function renderDeckBuilds(
  deckId: string,
  selectedId: string,
  standings: DeckStandings | null = builtInDeckStandings(),
): string {
  const options = leaderBuildOptions(deckId, standings);
  const manifest = findDeckManifest(deckId);
  if (!manifest || options.length === 0) return "";
  const referenceId = referenceDeckFor(deckId);
  const selected =
    options.find((option) => option.id === selectedId) ?? options[0]!;
  const leader = requireKnownCard(manifest.leader);
  const leaderTitle = deckDisplayName(referenceId);
  const anyRate = options.some((option) => option.rate);
  const field = standings?.buildField?.length;
  const rateNote = anyRate
    ? `Win rate: the learned model piloting each list against ${field ? `a field of ${field} meta decks` : "a fixed field of meta decks"}, not the shelf's standings, which play every shipped deck.`
    : "No model win rates for these lists in this build.";
  const list = options
    .map(
      (
        option,
      ) => `<button class="deck-build-option" type="button" data-build-option="${escapeHtml(option.id)}" aria-pressed="${option.id === selected.id}"${option.source ? ` title="${escapeHtml(option.source)}"` : ""}>
        <span class="deck-build-option-name">${escapeHtml(option.title)}</span>
        <span class="deck-build-option-tags">${option.recommended ? `<span class="deck-build-tag recommended">Recommended</span>` : option.shipped ? `<span class="deck-build-tag">Shipped</span>` : ""}</span>
        <span class="deck-build-option-rate" aria-label="${option.rate ? `model win rate ${percent(option.rate)} over ${option.rate.games} games` : "no win rate"}">${option.rate ? percent(option.rate) : "–"}</span>
      </button>`,
    )
    .join("");
  return `<div class="deck-builds-head">
      <button class="text-button" type="button" data-builds-back>${icon("arrow-left", "Back")}All decks</button>
      <div class="deck-builds-title">
        <h3>${escapeHtml(leader.name)} builds <span>${options.length}</span></h3>
        <p class="muted small">${escapeHtml(rateNote)}</p>
      </div>
    </div>
    <div class="deck-builds-body">
      <div class="deck-builds-list" role="group" aria-label="${escapeHtml(`Builds of ${leaderTitle}`)}">
        <div class="deck-builds-list-head" aria-hidden="true"><span>Build</span><span>Win rate</span></div>
        ${list}
      </div>
      <div class="deck-build-detail" data-build-detail data-reference="${escapeHtml(referenceId)}" aria-live="polite">${renderBuildDetail(selected, referenceId)}</div>
    </div>`;
}

/**
 * Wire a rendered builds view: a pressed build fills the detail, the arrow
 * keys walk the list, and the two exits are handed back to the caller.
 */
export function bindDeckBuilds(
  view: HTMLElement,
  deckId: string,
  handlers: { play(buildId: string): void; back(): void },
  standings: DeckStandings | null = builtInDeckStandings(),
): void {
  const options = leaderBuildOptions(deckId, standings);
  const buttons = [
    ...view.querySelectorAll<HTMLButtonElement>("[data-build-option]"),
  ];
  const detail = view.querySelector<HTMLElement>("[data-build-detail]");
  const referenceId = detail?.dataset.reference ?? deckId;
  const bindPlay = (): void => {
    view
      .querySelector<HTMLButtonElement>("[data-play-build]")
      ?.addEventListener("click", (event) => {
        const id = (event.currentTarget as HTMLElement).dataset.playBuild;
        if (id) handlers.play(id);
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
    bindPlay();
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
  bindPlay();
}
