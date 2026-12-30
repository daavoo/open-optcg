import {
  blockIconLegality,
  cardBlockIcons,
  requireKnownCard,
  type BlockIcon,
  type DeckFormat,
} from "@one-piece-sim/cards";
import { validateDeck } from "./legality.js";
import {
  DEFAULT_DECK_INDEX,
  LEADER_DECKS,
  LEADER_IDS,
} from "./leaders/index.js";

export interface DeckCardRow {
  deckId: string;
  cardNumber: string;
  role: "leader" | "deck-card";
  quantity: number;
  officialTextHash: string;
  sourceMatch: boolean;
  format: DeckFormat;
  blocks: readonly BlockIcon[];
}

export const SECONDARY_SOURCE_ONLY: readonly string[] = ["P-163", "P-149"];

interface DefaultDeck {
  deckId: string;
  leader: string;
  cards: Readonly<Record<string, number>>;
  format: DeckFormat;
}

const defaultDecks: readonly DefaultDeck[] = LEADER_IDS.map((leader) => {
  const decks = LEADER_DECKS[leader] ?? [];
  const rawIdx = DEFAULT_DECK_INDEX[leader] ?? 0;
  const idx = rawIdx >= 0 && rawIdx < decks.length ? rawIdx : 0;
  const cards = decks[idx] ?? {};
  const format: DeckFormat =
    validateDeck({ leader, cards: { ...cards }, format: "standard" }).errors
      .length === 0
      ? "standard"
      : "extra";
  return {
    deckId: `${leader}#${String(idx)}`,
    leader,
    cards,
    format,
  };
});

const defaultDeckById = new Map(defaultDecks.map((d) => [d.deckId, d]));

function rowsFor(deck: DefaultDeck): DeckCardRow[] {
  return [
    [deck.leader, "leader", 1] as const,
    ...Object.entries(deck.cards).map(
      ([cardNumber, quantity]) => [cardNumber, "deck-card", quantity] as const,
    ),
  ].map(([cardNumber, role, quantity]) => {
    const card = requireKnownCard(cardNumber);
    return {
      deckId: deck.deckId,
      cardNumber,
      role,
      quantity,
      officialTextHash: card.officialTextHash ?? "",
      sourceMatch: card.sourceMatch ?? false,
      format: deck.format,
      blocks: cardBlockIcons(cardNumber),
    };
  });
}

export const deckCardRows: readonly DeckCardRow[] =
  defaultDecks.flatMap(rowsFor);

export function validateDeckCardRows(
  rows: readonly DeckCardRow[] = deckCardRows,
): string[] {
  const errors: string[] = [];
  const rowKeys = new Set<string>();

  for (const deckId of new Set(rows.map((row) => row.deckId))) {
    const deck = defaultDeckById.get(deckId);
    const deckRows = rows.filter((row) => row.deckId === deckId);
    const leaders = deckRows.filter((row) => row.role === "leader");
    const deckSize = deckRows
      .filter((row) => row.role === "deck-card")
      .reduce((total, row) => total + row.quantity, 0);
    if (leaders.length !== 1 || leaders[0]?.cardNumber !== deck?.leader) {
      errors.push(`${deckId}: expected leader ${deck?.leader ?? "(unknown)"}`);
    }
    if (deckSize !== 50)
      errors.push(`${deckId}: expected 50 cards, got ${String(deckSize)}`);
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
  blocks: readonly BlockIcon[];
  illegal: ReadonlyArray<{ cardNumber: string; reason: string }>;
}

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
