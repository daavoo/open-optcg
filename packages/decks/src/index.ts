import { requireKnownCard, type DeckFormat } from "@one-piece-sim/cards";
import type { RecordedShuffles, ResolvedDeck } from "@one-piece-sim/protocol";
import { formatDeckManifests } from "./generated.js";
import { deckBuild, deckBuildManifest } from "./deck-builds.js";
import {
  STARTER_DECK_IDS,
  TOURNAMENT_DECK_IDS,
  starterDecks,
  tournamentDecks,
  type StarterDeckId,
  type TournamentDeckId,
} from "./community-manifests.js";
export {
  STARTER_DECK_IDS,
  TOURNAMENT_DECK_IDS,
  type StarterDeckId,
  type TournamentDeckId,
};

export type { DeckFormat } from "@one-piece-sim/cards";
// Whether a deck may be played at all. Shared by the deck editor, sealed play
// and the deck tooling, which is why it is here rather than in any of them.
export {
  copyLimit,
  isEventRestricted,
  validateDeck,
  type DeckValidation,
  type EditableDeck,
} from "./legality.js";
export { exportDeckList, parseDeckList } from "./decklist.js";
export {
  CURATED_BUILDS,
  DECK_BUILDS,
  EVENT_BUILDS,
  SCANNED_BUILDS,
  deckBuild,
  deckBuildId,
  deckBuildManifest,
  deckBuildsFor,
  isDeckBuildId,
  type DeckBuild,
  type DeckBuildEntry,
} from "./deck-builds.js";

export {
  deckCardRows,
  formatDeckCardRows,
  communityDeckCardRows,
  validateDeckCardRows,
  COMMUNITY_DECK_IDS,
  SECONDARY_SOURCE_ONLY,
  deckFormatReport,
  type DeckFormatReport,
  type DeckCardRow,
  type CommunityDeckId,
} from "./deck-provenance.js";

export {
  autoBuildSealedDeck,
  autoBuildSealedDeckGrape,
  classifyGrape,
  GRAPE_FILL_ORDER,
  openPacks,
  playablePoolCards,
  poolCounts,
  rankSealedPoolCandidates,
  rankSealedPoolCandidatesGrape,
  requireSealedExpansion,
  SEALED_LEADER_IMAGE_URL,
  SEALED_LEADER_SOURCE_PAGE,
  sealedCardsByRarity,
  sealedDeckManifest,
  sealedExpansion,
  sealedPoolCoverage,
  sealedPoolIsBuildable,
  sealedSetPrefix,
  sealedSideboard,
  validateSealedDeck,
  BOOSTER_PACK,
  DEFAULT_SEALED_EXPANSION,
  SEALED_DECK_SIZE,
  SEALED_EXPANSIONS,
  SEALED_LEADER,
  SEALED_PACK_COUNT,
  type GrapeBucket,
  type PackSlot,
  type RankedSealedCandidate,
  type SealedDeck,
  type SealedExpansion,
  type SealedPool,
  type SealedPoolCoverage,
  type SealedValidation,
} from "./sealed.js";

export {
  autoBuildSealedDeckBest,
  hasSealedCardValues,
  rankSealedPoolCandidatesValue,
  SEALED_CARD_VALUES,
} from "./sealed-values.js";

export const FORMAT_DECK_IDS = [
  "(Red) Monkey.D.Luffy - Starter Deck 31",
  "(Green) Roronoa Zoro - Starter Deck 32",
  "(Blue) Kuzan - Starter Deck 33",
  "(Purple) Charlotte Katakuri - Starter Deck 34",
  "(Red/Black) Sabo - Starter Deck 35",
  "(Yellow) Eustass Kid - Starter Deck 36",
] as const;
export type FormatDeckId = (typeof FORMAT_DECK_IDS)[number];

/**
 * Decks assembled here rather than imported from a Bandai list: a Green/Blue
 * Luffy meta list.
 */
export const HAND_BUILT_DECK_IDS = [
  "(Green/Blue) Monkey.D.Luffy - Official Feature Deck",
] as const;
export type HandBuiltDeckId = (typeof HAND_BUILT_DECK_IDS)[number];

/**
 * Bandai's own starter decks from outside the ST31-36 format.
 *
 * Separate from {@link FORMAT_DECK_IDS}, which `generated.ts` builds from
 * Bandai's per-deck pages for the six decks the format is defined as, and from
 * the meta lists below, which are somebody's build rather than a product. A
 * deck here is a product Bandai publishes a card list for -- the precon exactly
 * as sold (ST-26), or the "recommended deck" Bandai itself prints for one
 * (ST-27, the starter plus two PRB-02 singles and an EB-01 reprint). Either
 * way no slot in it is a judgement call of ours, and that is the point of
 * having them in the catalog.
 */

/**
 * Which shelf of the catalog a shipped deck sits on, read off its id.
 *
 * Every shipped id ends in where the list came from -- "- Starter Deck 34",
 * "- Official Feature Deck", "- 1st Place EU Championship 26-27 S1" -- and
 * that suffix is the distinction a player is making when they browse decks: a
 * Bandai product, a list Bandai itself features, or a list read from a
 * tournament. Those three are the whole catalog: every list that is not a
 * Bandai product or a Bandai feature deck was transcribed from an event's
 * results, whether its id carries the placing or, as the OP-17 Elbaph Sabo
 * list does, only the archetype. Derived rather than enumerated so a deck
 * added to one of the id tuples above is shelved by the name it is already
 * given, and so no second list can drift out of step with them.
 */
export type DeckShelf = "starter" | "official" | "tournament";

const STARTER_DECK_SUFFIX = / - Starter Deck (\d+)$/;

export function deckShelf(deckId: string): DeckShelf {
  if (STARTER_DECK_SUFFIX.test(deckId)) return "starter";
  if (deckId.endsWith(" - Official Feature Deck")) return "official";
  return "tournament";
}

/**
 * Which half of the field a deck is measured in.
 *
 * The learned model's evaluation (`ml/sys1/evaluate.py`) can restrict its
 * games to pairings within one division and reports each apart, because
 * an all-vs-all field has a mean of exactly 50% by construction: a rate in it is
 * a statement about the field it was measured in, so mixing Bandai's precons
 * with built lists makes every rate a statement about that mixture. OP13-004
 * shows it plainly by fronting a deck on each shelf, ST-35 and the OP-17 Elbaph
 * list, whose rates in a mixed field sat at opposite ends of it. Read against
 * its own shelf, a precon's rate says whether its policy is piloting the product
 * it came in, and a built list's says whether it beats the lists people bring.
 *
 * Two divisions rather than three: `official` and `tournament` are the same
 * question -- somebody's fifty-card build -- and differ only in who published
 * it, while the three legacy starters would be a division of three decks and
 * six matchups, which is not a measurement.
 *
 * Derived from {@link deckShelf}, so a deck added to any of the id tuples above
 * is placed by the name it already has, and no list can drift out of step.
 */
export type DeckDivision = "featured" | "starter";

export function deckDivision(deckId: string): DeckDivision {
  return deckShelf(deckId) === "starter" ? "starter" : "featured";
}

/** A starter deck's product number, for ordering the shelf by it: ST-26 before
    ST-31, which reading them as strings would get right only by accident. */
export function starterDeckNumber(deckId: string): number | undefined {
  const match = STARTER_DECK_SUFFIX.exec(deckId);
  return match ? Number(match[1]) : undefined;
}

/**
 * Bandai's own entry for a list on https://en.onepiece-cardgame.com/feature/deck/.
 *
 * Carried by the manifest that was transcribed from that entry, because the
 * page is where the list came from and the shelf it sits on is named after it.
 * A deck on the official shelf that was read from somewhere else -- a
 * tournament list, a published Champion decklist, a build of our own -- leaves
 * it undefined rather than borrowing the page's entry for the same Leader,
 * which is a different fifty cards.
 */
export interface FeaturePageEntry {
  /** The `deck_NNN.php` page the list is printed on. */
  page: number;
  /** The date that page was posted to the feature-deck index, ISO. */
  posted: string;
}

/** The built lists: Bandai's feature decks and the tournament lists, one per
    Leader worth playing, plus the lists that share a Leader with a feature or
    starter deck. */

export interface DeckManifest {
  id: string;
  leader: string;
  cards: Record<string, number>;
  /**
   * Required deck size. Defaults to the constructed format's 50.
   *
   * Sealed decks are 40, and this was the only thing in the whole engine that
   * assumed otherwise -- the size check in `loadDeckManifest` below. Nothing in
   * the rules engine itself cares how many cards a deck has.
   */
  deckSize?: number;
  /**
   * Bandai's feature-deck page entry this list was transcribed from, if it was.
   *
   * See {@link FeaturePageEntry}: it is what orders the official shelf, which
   * is browsed the way Bandai's own index is read -- newest posting first.
   */
  featuredOn?: FeaturePageEntry;
  /**
   * The constructed format this list is built for, defaulting to Standard.
   *
   * Standard is the strict one, so silence has to mean Standard: a list added
   * without thinking about rotation is then held to the format its author
   * almost certainly meant, and `validateDeckCardRows` fails it if it names a
   * printing that has rotated out. Declaring `extra` is the deliberate way to
   * ship a list that is no longer Standard-legal -- an Extra Regulation deck is
   * a real deck, and the point of the field is that the list says so.
   */
  format?: DeckFormat;
  /**
   * This is the list the app hands a player for its Leader: the one the deck
   * picker puts first and marks, when several shipped lists share a Leader.
   *
   * A Leader's lists are rarely equal -- Bandai's feature deck is a showcase,
   * and a list the field has tuned since usually plays the Leader better -- so
   * the picker should not leave the choice to whichever tuple a list happens
   * to be listed in. At most one shipped list per Leader carries it
   * (`test/deck-provenance.test.ts` holds that), and a Leader with one list
   * needs none: {@link recommendedDeckFor} falls back to it.
   */
  recommended?: true;
}

/** The format a manifest declares, with Standard as the default. */
export function deckFormat(manifest: DeckManifest): DeckFormat {
  return manifest.format ?? "standard";
}

const handBuiltDecks: Record<HandBuiltDeckId, DeckManifest> = {
  "(Green/Blue) Monkey.D.Luffy - Official Feature Deck": {
    id: "(Green/Blue) Monkey.D.Luffy - Official Feature Deck",
    // As assembled this ran 1x OP02-068 Gum-Gum Rain, which is block 1 on both
    // of its printings and so left Standard on 1 April 2026. Its slot is now
    // OP12-057 Ice Block Pheasant Peck -- the same job in the legal pool, a
    // one-of Blue [Counter] that trades a card from hand for power, and
    // already in the shipped pool as an ST-33 identity.
    format: "standard",
    leader: "OP16-022",
    cards: {
      "OP16-034": 4,
      "OP16-054": 4,
      "OP16-055": 4,
      "ST30-014": 2,
      "OP16-027": 1,
      "OP16-045": 4,
      "OP16-056": 4,
      "OP16-026": 3,
      "OP16-048": 4,
      "OP16-042": 8,
      "OP15-032": 1,
      "OP16-032": 3,
      "OP12-057": 1,
      "OP16-038": 2,
      "OP12-037": 1,
      "OP13-040": 1,
      "OP11-061": 1,
      "OP06-058": 2,
    },
  },
};

/**
 * The OP-16 format profiles: hand-authored meta lists rather than one of
 * Bandai's own structure decks. Two Leaders, both at the top of the OP-16
 * metagame -- Blue/Yellow Nami's Thriller Bark recursion and Purple Enel's
 * six-card DON!! deck -- so a format game has an opponent worth playing
 * against and the LLM seat has a dossier for either side.
 */

const fixtureDecks: Record<string, DeckManifest> = {
  "FIXTURE-RED": {
    id: "FIXTURE-RED",
    leader: "FIX-LEADER-R",
    cards: { "FIX-001": 30, "FIX-002": 20 },
  },
  "FIXTURE-BLUE": {
    id: "FIXTURE-BLUE",
    leader: "FIX-LEADER-B",
    cards: { "FIX-001": 20, "FIX-002": 30 },
  },
};

/**
 * Deck IDs worth surfacing as direct choices in the setup UI -- the field a 1v1
 * game can be set up from.
 *
 * Spelled out as a tuple of literals rather than derived from
 * `Object.values(...).map(...)`, because the derived version widened to
 * `readonly string[]` and every measurement tool downstream then had to keep its
 * own hand-written list of which decks it covered. Those lists drifted: a deck
 * added to the app was playable months before it was benchmarked. `Record<
 * HandBuiltDeckId, ...>` above makes the tuple and the manifests check each
 * other, so a deck cannot be selectable without being in this list, or listed
 * here without a manifest.
 */
export const SELECTABLE_DECK_IDS = [
  ...FORMAT_DECK_IDS,
  ...HAND_BUILT_DECK_IDS,
  ...TOURNAMENT_DECK_IDS,
  ...STARTER_DECK_IDS,
] as const;
export type SelectableDeckId = (typeof SELECTABLE_DECK_IDS)[number];

/**
 * A deck that is a variant of another shipped deck, mapped to the deck it
 * varies -- same Leader and so piloted by the same policy, which would make
 * the pairing a comparison of a deck with itself rather than a matchup.
 * Benchmarks skip such pairs.
 */
export const DECK_VARIANT_OF: Partial<
  Record<SelectableDeckId, SelectableDeckId>
> = {};

/** Whether two decks are the same deck, one of them a variant of the other. */
export function isDeckVariantPair(left: string, right: string): boolean {
  return (
    DECK_VARIANT_OF[left as SelectableDeckId] === right ||
    DECK_VARIANT_OF[right as SelectableDeckId] === left
  );
}

export const deckManifests: Record<string, DeckManifest> = Object.fromEntries([
  ...Object.values(fixtureDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...Object.values(handBuiltDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...Object.values(tournamentDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...Object.values(starterDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...formatDeckManifests.map((deck): [string, DeckManifest] => [
    deck.id,
    {
      ...deck,
      cards: { ...deck.cards },
    },
  ]),
]);

/**
 * The shipped list the app offers for `leader`: the one marked
 * {@link DeckManifest.recommended}, else the only selectable list behind that
 * Leader, else undefined when several share it and none is marked.
 */
export function recommendedDeckFor(
  leader: string,
): SelectableDeckId | undefined {
  const lists = SELECTABLE_DECK_IDS.filter(
    (deckId) => deckManifests[deckId]?.leader === leader,
  );
  return (
    lists.find((deckId) => deckManifests[deckId]?.recommended) ??
    (lists.length === 1 ? lists[0] : undefined)
  );
}

/** Whether `deckId` is marked as its Leader's recommended list. Only a
    Leader with more than one list needs the mark, so it is also the case
    where showing it tells the player something. */
export function isRecommendedDeck(deckId: string): boolean {
  return deckManifests[deckId]?.recommended === true;
}

/**
 * A shipped deck's name as the app shows it: its Leader and the Leader's
 * colours, "Boa Hancock (Blue/Yellow)".
 *
 * The id says where a list came from -- a placing, an event, a product -- and
 * that is the wrong thing to put in front of a player once a Leader's
 * recommended list ({@link DeckManifest.recommended}) can be swapped for a
 * better one: the Leader stays, the origin would not. The id stays the key
 * for everything that stores or measures a deck; this is display only.
 *
 * A build ({@link deckBuild}) is its Leader's name and the build's label.
 * Any other id that is not a shipped list -- a saved deck, a sealed build, a
 * training list -- is returned as it is.
 */
export function deckDisplayName(deckId: string): string {
  const shipped = displayNames.get(deckId);
  if (shipped) return shipped;
  const build = deckBuild(deckId);
  return build ? `${leaderTitle(build.leader)} · ${build.label}` : deckId;
}

function leaderTitle(leaderNumber: string): string {
  const leader = requireKnownCard(leaderNumber);
  return `${leader.name} (${leader.colors?.join("/") ?? "No colour"})`;
}

/** One list for {@link nameDeckLists}: what its name is built from. */
export interface NamedDeckList {
  id: string;
  leader: string;
  shelf: DeckShelf;
  recommended?: boolean;
}

/**
 * The display names of a set of lists, keyed by id.
 *
 * Lists behind one Leader on different shelves share a name: the shelf tells
 * them apart. Two on the same shelf would be two
 * identical tiles side by side, so the second and later get a counter, "(2)",
 * in the order given with the recommended list first -- a counter rather than
 * the origin, which is the word that goes stale when the list is replaced.
 */
export function nameDeckLists(
  lists: readonly NamedDeckList[],
): Map<string, string> {
  const names = new Map<string, string>();
  const seen = new Map<string, number>();
  const ordered = [...lists].sort(
    (left, right) => Number(!!right.recommended) - Number(!!left.recommended),
  );
  for (const list of ordered) {
    const title = leaderTitle(list.leader);
    const key = `${list.shelf}|${title}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    names.set(list.id, count === 1 ? title : `${title} (${String(count)})`);
  }
  return names;
}

const displayNames: ReadonlyMap<string, string> = nameDeckLists(
  SELECTABLE_DECK_IDS.map((id) => ({
    id,
    leader: deckManifests[id]!.leader,
    shelf: deckShelf(id),
    recommended: isRecommendedDeck(id),
  })),
);

/**
 * A shipped deck's manifest, or a build's ({@link deckBuildManifest}): a
 * build id deals like a deck id, so a saved selection, trace or replay that
 * names one plays it again. Undefined for any other id.
 */
export function findDeckManifest(deckId: string): DeckManifest | undefined {
  return deckManifests[deckId] ?? deckBuildManifest(deckId);
}

export function requireSupportedDeck(deckId: string): DeckManifest {
  const manifest = findDeckManifest(deckId);
  if (!manifest) throw new Error(`UNSUPPORTED_DECK: ${deckId}`);
  return manifest;
}

export function loadDeck(deckId: string): string[] {
  const manifest = requireSupportedDeck(deckId);
  return loadDeckManifest(manifest);
}

export function loadDeckManifest(manifest: DeckManifest): string[] {
  const cards = Object.entries(manifest.cards).flatMap(
    ([cardNumber, quantity]) => {
      // Throws `UNKNOWN_CARD` for an identity the registry has never heard of,
      // which is the only way a manifest can name a card the engine cannot run.
      requireKnownCard(cardNumber);
      return Array.from({ length: quantity }, () => cardNumber);
    },
  );
  const expected = manifest.deckSize ?? 50;
  if (cards.length !== expected) {
    throw new Error(
      `INVALID_DECK_SIZE: ${manifest.id} contains ${cards.length} cards, expected ${expected}`,
    );
  }
  return cards;
}

/**
 * Turn a deck id into the shape the rules engine deals from.
 *
 * This is the seam between the catalog and the engine: `createGame` takes a
 * `ResolvedDeck`, so every caller that speaks in deck ids -- the JSONL server,
 * the web app, the CLI, the tools -- comes through here, and the engine never
 * has to know which decks the repository ships.
 *
 * `customDeck` is not an escape hatch any more, just the case where the caller
 * already holds the manifest (a saved deck, a sealed build) and the id is only
 * its handle: the manifest is used as given and the id becomes the seed key.
 */
export function resolveDeck(
  deckId: string,
  customDeck?: DeckManifest,
): ResolvedDeck {
  const manifest = customDeck ?? requireSupportedDeck(deckId);
  return {
    leader: manifest.leader,
    cards: loadDeckManifest(manifest),
    seedKey: deckId,
  };
}

/**
 * Both seats of a match at once, for the `{ p1Deck, p2Deck, p1CustomDeck? }`
 * shape that saved matches and trace configs are stored in.
 *
 * A match recorded from a game dealt somewhere else carries its shuffles
 * beside its decks (`RecordedShuffles`), and they are handed on with them:
 * every caller spreads this into `createGame`, so none of them can deal such
 * a match from its seed by leaving a field out.
 */
export function resolveMatchDecks(config: {
  p1Deck: string;
  p2Deck: string;
  p1CustomDeck?: DeckManifest;
  p2CustomDeck?: DeckManifest;
  recordedShuffles?: RecordedShuffles;
}): {
  p1: ResolvedDeck;
  p2: ResolvedDeck;
  recordedShuffles?: RecordedShuffles;
} {
  return {
    p1: resolveDeck(config.p1Deck, config.p1CustomDeck),
    p2: resolveDeck(config.p2Deck, config.p2CustomDeck),
    ...(config.recordedShuffles
      ? { recordedShuffles: config.recordedShuffles }
      : {}),
  };
}
