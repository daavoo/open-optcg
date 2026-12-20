import {
  blockIconLegality,
  cardBlockIcons,
  requireKnownCard,
  type BlockIcon,
  type DeckFormat,
} from "@one-piece-sim/cards";
import { formatDeckManifests } from "./generated.js";
import {
  COMMUNITY_DECK_IDS,
  communityDeckManifests,
  type CommunityDeckId,
} from "./community-manifests.js";
import { deckFormat, type DeckManifest } from "./index.js";
export { COMMUNITY_DECK_IDS, type CommunityDeckId };

/**
 * Where every shipped deck's printed text came from, one row per identity.
 *
 * This used to be a "certification matrix": alongside the provenance stamp it
 * carried `implementationIds`, `positiveTestIds` and `negativeTestIds` derived
 * from the deck id and the card number, so `test/st35.test.ts:OP13-004:positive`
 * was a string no file had to honour. That is claimed evidence, not evidence.
 * The real gates are elsewhere and they execute:
 *
 *  - `test/card-support.test.ts` fails a registry card whose printed clause has
 *    no registered handler, with `UNIMPLEMENTED_CLAUSES` the only declared
 *    escape hatch and a ratchet on its size;
 *  - `pnpm coverage:clauses --check` derives the required clauses from the
 *    printed text and fails one that no test claims with `covers()`.
 *
 * What is left here is the part that cannot be derived from the repo: which
 * source a card's text was read from, and whether the deck it sits in is a
 * legal 50. `pnpm coverage:clauses` also reads these rows to know which
 * identities a shipped deck actually contains.
 */
export interface DeckCardRow {
  deckId: string;
  cardNumber: string;
  role: "leader" | "deck-card";
  quantity: number;
  /** sha256 of the printed effect and trigger, stamped by `reference:audit`. */
  officialTextHash: string;
  /** Whether Bandai's own cardlist carries this text, not just a secondary. */
  sourceMatch: boolean;
  /** The format the deck this row belongs to declares it is built for. */
  format: DeckFormat;
  /**
   * Every block icon this identity is printed with, stamped by
   * `reference:audit` from Bandai's own cardlist.
   *
   * Denormalised onto the row for the same reason `officialTextHash` is: the
   * row is the unit a caller validates, and a caller holding hand-built rows
   * should not have to reach back into the card registry to be checked.
   */
  blocks: readonly BlockIcon[];
}

/**
 * Identities with no record on Bandai's English cardlist, whose text is stamped
 * from the secondary source alone.
 *
 * Every other row must match the primary source. Keep this as short as the
 * facts allow: an entry stops being true the moment Bandai publishes the card,
 * and `pnpm reference:audit` throws when that happens rather than leaving a
 * stale exemption in place. Empty at present: no shipped deck plays a card
 * Bandai's English cardlist lacks.
 */
export const SECONDARY_SOURCE_ONLY: readonly string[] = [];

/**
 * Decks whose card pool did not come from one of Bandai's own structure
 * decks -- a meta list transcribed from a secondary source -- so they cannot
 * be folded into {@link formatDeckCardRows}, which is generated directly from
 * Bandai's per-deck cardlist pages. Each identity is instead validated on its
 * own against the same primary/secondary sources by `pnpm reference:audit`;
 * see `op16-nami.ts`.
 */

function rowsFor(deckId: string, deck: DeckManifest): DeckCardRow[] {
  return [
    [deck.leader, "leader", 1] as const,
    ...Object.entries(deck.cards).map(
      ([cardNumber, quantity]) => [cardNumber, "deck-card", quantity] as const,
    ),
  ].map(([cardNumber, role, quantity]) => {
    const card = requireKnownCard(cardNumber);
    return {
      deckId,
      cardNumber,
      role,
      quantity,
      officialTextHash: card.officialTextHash ?? "",
      sourceMatch: card.sourceMatch ?? false,
      format: deckFormat(deck),
      blocks: cardBlockIcons(cardNumber),
    };
  });
}

export const formatDeckCardRows: readonly DeckCardRow[] =
  formatDeckManifests.flatMap((deck) => rowsFor(deck.id, deck as DeckManifest));

export const communityDeckCardRows: readonly DeckCardRow[] =
  COMMUNITY_DECK_IDS.flatMap((deckId) =>
    rowsFor(deckId, communityDeckManifests[deckId]),
  );

/** Every shipped deck's rows, format and community alike. */
export const deckCardRows: readonly DeckCardRow[] = [
  ...formatDeckCardRows,
  ...communityDeckCardRows,
];

/**
 * Every shipped deck by id, as a Map rather than a lookup on the two records.
 *
 * `deckId` is a plain string here so a caller can validate hand-built rows, and
 * indexing a total `Record` with one would type the miss away.
 */
const shippedDecks = new Map<string, DeckManifest>([
  ...formatDeckManifests.map((deck): [string, DeckManifest] => [
    deck.id,
    deck as DeckManifest,
  ]),
  ...COMMUNITY_DECK_IDS.map((deckId): [string, DeckManifest] => [
    deckId,
    communityDeckManifests[deckId],
  ]),
]);

/**
 * What is wrong with a set of rows, as a list of human-readable errors.
 *
 * Four things are checked, and all four are facts about the data rather than
 * claims about the tests: the deck is a legal 50 behind one Leader, every
 * identity carries a text hash, every identity's text was read from Bandai's
 * own cardlist unless it is a declared {@link SECONDARY_SOURCE_ONLY} exception,
 * and every identity is legal in the format the deck declares.
 */
export function validateDeckCardRows(
  rows: readonly DeckCardRow[] = deckCardRows,
): string[] {
  const errors: string[] = [];
  const rowKeys = new Set<string>();

  for (const deckId of new Set(rows.map((row) => row.deckId))) {
    const deck = shippedDecks.get(deckId);
    const deckRows = rows.filter((row) => row.deckId === deckId);
    const leaders = deckRows.filter((row) => row.role === "leader");
    const deckSize = deckRows
      .filter((row) => row.role === "deck-card")
      .reduce((total, row) => total + row.quantity, 0);
    if (leaders.length !== 1 || leaders[0]?.cardNumber !== deck?.leader) {
      errors.push(`${deckId}: expected leader ${deck?.leader ?? "(unknown)"}`);
    }
    if (deckSize !== 50)
      errors.push(`${deckId}: expected 50 cards, got ${deckSize}`);
  }

  for (const row of rows) {
    const key = `${row.deckId}:${row.cardNumber}`;
    if (rowKeys.has(key)) errors.push(`${key}: duplicate row`);
    rowKeys.add(key);
    if (!/^[a-f0-9]{64}$/.test(row.officialTextHash)) {
      errors.push(`${key}: missing or invalid official text hash`);
    }
    if (!row.sourceMatch && !SECONDARY_SOURCE_ONLY.includes(row.cardNumber)) {
      errors.push(`${key}: official source text is not matched`);
    }
    const legality = blockIconLegality(row.cardNumber, row.blocks, row.format);
    if (!legality.legal) errors.push(`${key}: ${legality.reason}`);
  }

  return errors;
}

export interface DeckFormatReport {
  deckId: string;
  format: DeckFormat;
  /** Every block icon the deck's identities are printed with, sorted. */
  blocks: readonly BlockIcon[];
  /** Identities that are not legal in the declared format, with the reason. */
  illegal: ReadonlyArray<{ cardNumber: string; reason: string }>;
}

/**
 * What format each deck declares and whether its identities hold up in it.
 *
 * The errors are the same ones {@link validateDeckCardRows} raises -- this adds
 * no rule of its own -- but grouped per deck and paired with the block spread,
 * which is what makes the report readable as "this list is Standard, built out
 * of blocks 4 and 5" rather than as a list of failures.
 */
export function deckFormatReport(
  rows: readonly DeckCardRow[] = deckCardRows,
): DeckFormatReport[] {
  return [...new Set(rows.map((row) => row.deckId))].map((deckId) => {
    const deckRows = rows.filter((row) => row.deckId === deckId);
    const blocks = [...new Set(deckRows.flatMap((row) => row.blocks))].sort();
    return {
      deckId,
      format: deckRows[0]?.format ?? "standard",
      blocks,
      illegal: deckRows
        .map((row) => blockIconLegality(row.cardNumber, row.blocks, row.format))
        .filter((legality) => !legality.legal)
        .map((legality) => ({
          cardNumber: legality.cardNumber,
          reason: legality.reason ?? "",
        })),
    };
  });
}
