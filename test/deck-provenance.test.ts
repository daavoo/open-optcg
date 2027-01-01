import { describe, expect, it } from "vitest";
import { cardBlockIcons } from "@one-piece-sim/cards";
import {
  LEADER_IDS,
  SELECTABLE_DECK_IDS,
  deckCardRows,
  deckFormatReport,
  requireSupportedDeck,
  validateDeckCardRows,
  type DeckCardRow,
} from "@one-piece-sim/decks";

describe("deck provenance rows", () => {
  it("covers every Leader's default deck", () => {
    expect(new Set(deckCardRows.map((row) => row.deckId))).toEqual(
      new Set(SELECTABLE_DECK_IDS),
    );
    expect(SELECTABLE_DECK_IDS).toHaveLength(LEADER_IDS.length);
  });

  it("holds every default deck to a 50-card list and a matched source", () => {
    expect(validateDeckCardRows()).toEqual([]);
  });

  it("builds a legal 50-card manifest behind every row's deck", () => {
    for (const deckId of new Set(deckCardRows.map((row) => row.deckId))) {
      expect(
        Object.values(requireSupportedDeck(deckId).cards).reduce(
          (total, quantity) => total + quantity,
          0,
        ),
        deckId,
      ).toBe(50);
    }
  });

  it("rejects a short deck, a bad hash and an unmatched source", () => {
    const sampleId = SELECTABLE_DECK_IDS[0]!;
    const sampleLeader = requireSupportedDeck(sampleId).leader;
    const row: DeckCardRow = {
      deckId: sampleId,
      cardNumber: sampleLeader,
      role: "leader",
      quantity: 1,
      officialTextHash: "a".repeat(64),
      sourceMatch: true,
      format: "standard",
      blocks: ["3"],
    };
    expect(validateDeckCardRows([row])).toContain(
      `${sampleId}: expected 50 cards, got 0`,
    );
    expect(validateDeckCardRows([{ ...row, officialTextHash: "" }])).toContain(
      `${sampleId}:${sampleLeader}: missing or invalid official text hash`,
    );
    expect(validateDeckCardRows([{ ...row, sourceMatch: false }])).toContain(
      `${sampleId}:${sampleLeader}: official source text is not matched`,
    );
  });

  it("rejects a rotated-out printing only in the format that rotates", () => {
    const sampleId = SELECTABLE_DECK_IDS[0]!;
    const sampleLeader = requireSupportedDeck(sampleId).leader;
    const row: DeckCardRow = {
      deckId: sampleId,
      cardNumber: sampleLeader,
      role: "leader",
      quantity: 1,
      officialTextHash: "a".repeat(64),
      sourceMatch: true,
      format: "standard",
      blocks: ["1"],
    };
    expect(validateDeckCardRows([row])).toContain(
      `${sampleId}:${sampleLeader}: block 1 rotated out of Standard on 2026-04-01 (en floor is block 2)`,
    );
    expect(validateDeckCardRows([{ ...row, blocks: ["1", "4"] }])).toEqual([
      `${sampleId}: expected 50 cards, got 0`,
    ]);
    expect(validateDeckCardRows([{ ...row, format: "extra" }])).toEqual([
      `${sampleId}: expected 50 cards, got 0`,
    ]);
  });

  it("declares a format for every default deck and holds it to that format", () => {
    const reports = deckFormatReport();
    expect(reports).toHaveLength(LEADER_IDS.length);
    for (const report of reports) {
      expect(report.illegal, report.deckId).toEqual([]);
      expect(report.blocks.length, report.deckId).toBeGreaterThan(0);
    }
  });

  it("would fail a deck that named a rotated-out printing", () => {
    const row = deckCardRows.find(
      (candidate) => candidate.format === "standard",
    )!;
    const rotated: DeckCardRow = {
      ...row,
      cardNumber: "OP01-025",
      blocks: cardBlockIcons("OP01-025"),
    };
    expect(
      deckFormatReport([rotated]).flatMap((report) =>
        report.illegal.map((card) => card.cardNumber),
      ),
    ).toEqual(["OP01-025"]);
  });
});
