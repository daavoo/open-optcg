import { describe, expect, it } from "vitest";
import { deckManifests } from "@one-piece-sim/decks";
import {
  deckAccent,
  deckChip,
  deckLabel,
  deckShortName,
  deckLeaderLine,
  deckLeaderName,
  deckManifestFor,
  leaderColors,
  type SavedDeck,
} from "../packages/web/src/deck-labels.js";

const savedDecks: Record<string, SavedDeck> = {
  "CUSTOM-1": {
    name: "My Zoro deck",
    deck: deckManifests["ST21-001#20"]!,
  },
};

describe("deck labels", () => {
  it("resolves a saved deck's manifest before falling back to the format list", () => {
    expect(deckManifestFor("CUSTOM-1", savedDecks)).toBe(
      deckManifests["ST21-001#20"],
    );
    expect(deckManifestFor("ST21-001#20", {})).toBe(
      deckManifests["ST21-001#20"],
    );
    expect(deckManifestFor("CUSTOM-unknown", {})).toBeUndefined();
  });

  it("labels a saved deck by its name, a format deck by its Leader", () => {
    expect(deckLabel("CUSTOM-1", savedDecks)).toBe("My Zoro deck");
    expect(deckLabel("ST21-001#20", {})).toBe(
      "Monkey.D.Luffy (Red) #20",
    );
  });

  it("falls back to the leader's name, or 'Custom deck', for an unnamed custom deck", () => {
    expect(deckLabel("CUSTOM-unknown", {})).toBe("Custom deck");
  });

  it("reads the leader's name and card line from the resolved manifest", () => {
    const leader =
      deckManifests["ST21-001#20"]!.leader;
    expect(deckLeaderName("CUSTOM-1", savedDecks)).not.toBe("—");
    expect(deckLeaderLine("CUSTOM-1", savedDecks)).toContain(leader);
    expect(deckLeaderLine("CUSTOM-unknown", {})).toBe("No deck");
  });

  it("says which constructed format a shipped list is built for", () => {
    expect(
      deckLeaderLine(
        "OP13-004#7",
        {},
      ),
    ).toContain("Standard");
    expect(
      deckLeaderLine("CUSTOM-extra", {
        "CUSTOM-extra": {
          name: "Extra brew",
          deck: {
            id: "CUSTOM-extra",
            leader: "OP14-020",
            cards: { "OP01-055": 4 },
            format: "extra",
          },
        },
      }),
    ).toContain("Extra");
  });

  it("accents an unresolvable deck as neutral", () => {
    expect(deckAccent("CUSTOM-unknown", {})).toBe("neutral");
    expect(deckAccent("ST21-001#20", {})).not.toBe(
      "neutral",
    );
  });

  it("renders a chip with the escaped label as its title", () => {
    const chip = deckChip("CUSTOM-1", savedDecks);
    expect(chip).toContain("My Zoro deck");
    expect(chip).toContain('<span class="deck-chip"');
  });

  it("shortens a deck to its starter number or its Leader, for a chip", () => {
    expect(deckShortName("ST21-001#20", {})).toBe(
      "Monkey.D.Luffy",
    );
    expect(deckShortName("OP15-058#25", {})).toBe(
      "Enel",
    );
    expect(deckShortName("CUSTOM-1", savedDecks)).toBe("My Zoro deck");
    const chip = deckChip("OP15-058#25", {});
    expect(chip).toContain('title="Enel (Purple) #25">Enel<');
  });

  it("names the deck by its own colours, red as the shared fallback", () => {
    expect(
      leaderColors(deckManifests["ST21-001#20"]!)[0],
    ).not.toBe("");
    const [primary, secondary] = leaderColors(
      deckManifests["ST21-001#20"]!,
    );
    expect(primary).toBeTruthy();
    expect(secondary).toBeTruthy();
  });
});
