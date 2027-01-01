import { requireKnownCard, type DeckFormat } from "@one-piece-sim/cards";
import type { RecordedShuffles, ResolvedDeck } from "@one-piece-sim/protocol";
import { validateDeck } from "./legality.js";
import {
  DEFAULT_DECK_INDEX,
  LEADER_DECKS,
  LEADER_IDS,
} from "./leaders/index.js";

export { DEFAULT_DECK_INDEX, LEADER_DECKS, LEADER_IDS };

export type { DeckFormat } from "@one-piece-sim/cards";
export {
  copyLimit,
  isEventRestricted,
  validateDeck,
  type DeckValidation,
  type EditableDeck,
} from "./legality.js";
export { exportDeckList, parseDeckList } from "./decklist.js";

export {
  deckCardRows,
  validateDeckCardRows,
  SECONDARY_SOURCE_ONLY,
  deckFormatReport,
  type DeckFormatReport,
  type DeckCardRow,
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

export interface DeckManifest {
  id: string;
  leader: string;
  cards: Record<string, number>;
  deckSize?: number;
  format?: DeckFormat;
}

export type SelectableDeckId = string;

export function deckFormat(manifest: DeckManifest): DeckFormat {
  return manifest.format ?? "standard";
}

export function deckIdOf(leader: string, index: number): string {
  return `${leader}#${String(index)}`;
}

export function parseDeckId(
  deckId: string,
): { leader: string; index: number } | undefined {
  const hash = deckId.indexOf("#");
  if (hash <= 0 || hash === deckId.length - 1) return undefined;
  const leader = deckId.slice(0, hash);
  const rawIndex = deckId.slice(hash + 1);
  if (!/^\d+$/.test(rawIndex)) return undefined;
  const decks = LEADER_DECKS[leader];
  if (!decks) return undefined;
  const index = Number(rawIndex);
  if (index < 0 || index >= decks.length) return undefined;
  return { leader, index };
}

export function defaultDeckId(leader: string): string {
  const decks = LEADER_DECKS[leader];
  if (!decks || decks.length === 0) {
    throw new Error(`UNKNOWN_LEADER: ${leader}`);
  }
  const index = DEFAULT_DECK_INDEX[leader] ?? 0;
  return deckIdOf(leader, index >= 0 && index < decks.length ? index : 0);
}

const LEADER_DECK_IDS: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    LEADER_IDS.map((leader) => [
      leader,
      (LEADER_DECKS[leader] ?? []).map((_, index) => deckIdOf(leader, index)),
    ]),
  );

export function leaderDeckIds(leader: string): readonly string[] {
  return LEADER_DECK_IDS[leader] ?? [];
}

export const SELECTABLE_DECK_IDS: readonly string[] = LEADER_IDS.map((leader) =>
  defaultDeckId(leader),
);

export const ALL_DECK_IDS: readonly string[] = LEADER_IDS.flatMap(
  (leader) => LEADER_DECK_IDS[leader] ?? [],
);

export function deckFingerprint(
  leader: string,
  cards: Readonly<Record<string, number>>,
): string {
  const body = Object.entries(cards)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([card, count]) => `${card}:${String(count)}`)
    .join(",");
  return `${leader}|${body}`;
}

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

function buildManifest(
  leader: string,
  index: number,
  rawCards: Readonly<Record<string, number>>,
): DeckManifest {
  const id = deckIdOf(leader, index);
  const cards = { ...rawCards };
  const format: DeckFormat =
    validateDeck({ leader, cards, format: "standard" }).errors.length === 0
      ? "standard"
      : "extra";
  return { id, leader, cards, format };
}

export const deckManifests: Record<string, DeckManifest> = Object.fromEntries([
  ...Object.values(fixtureDecks).map((deck): [string, DeckManifest] => [
    deck.id,
    deck,
  ]),
  ...LEADER_IDS.flatMap((leader) =>
    (LEADER_DECKS[leader] ?? []).map((cards, index): [string, DeckManifest] => [
      deckIdOf(leader, index),
      buildManifest(leader, index, cards),
    ]),
  ),
]);

function leaderTitle(leaderNumber: string): string {
  const leader = requireKnownCard(leaderNumber);
  return `${leader.name} (${leader.colors?.join("/") ?? "No colour"})`;
}

const TITLE_COUNTS: ReadonlyMap<string, number> = (() => {
  const counts = new Map<string, number>();
  for (const leader of LEADER_IDS) {
    const title = leaderTitle(leader);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  return counts;
})();

export function leaderDisplayName(leader: string): string {
  const title = leaderTitle(leader);
  return (TITLE_COUNTS.get(title) ?? 0) > 1 ? `${title} [${leader}]` : title;
}

export function deckDisplayName(deckId: string): string {
  const parsed = parseDeckId(deckId);
  if (!parsed) return deckId;
  const title = leaderDisplayName(parsed.leader);
  return deckId === defaultDeckId(parsed.leader)
    ? title
    : `${title} #${String(parsed.index)}`;
}

export function findDeckManifest(deckId: string): DeckManifest | undefined {
  return deckManifests[deckId];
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
      requireKnownCard(cardNumber);
      return Array.from({ length: quantity }, () => cardNumber);
    },
  );
  const expected = manifest.deckSize ?? 50;
  if (cards.length !== expected) {
    throw new Error(
      `INVALID_DECK_SIZE: ${manifest.id} contains ${String(cards.length)} cards, expected ${String(expected)}`,
    );
  }
  return cards;
}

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
