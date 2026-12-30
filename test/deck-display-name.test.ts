import { describe, expect, it } from "vitest";
import {
  deckDisplayName,
  defaultDeckId,
  leaderDeckIds,
  SELECTABLE_DECK_IDS,
} from "@one-piece-sim/decks";

describe("deckDisplayName", () => {
  it("names a Leader's default deck by Leader name and colours", () => {
    expect(deckDisplayName(defaultDeckId("OP14-041"))).toBe(
      "Boa Hancock (Blue/Yellow)",
    );
    expect(deckDisplayName(defaultDeckId("OP05-098"))).toBe("Enel (Yellow)");
    expect(deckDisplayName(defaultDeckId("OP13-004"))).toBe("Sabo (Red/Black)");
  });

  it("appends #<index> for non-default variants", () => {
    const variants = leaderDeckIds("OP14-041").filter(
      (id) => id !== defaultDeckId("OP14-041"),
    );
    expect(variants.length).toBeGreaterThan(0);
    const id = variants[0]!;
    const index = id.split("#")[1]!;
    expect(deckDisplayName(id)).toBe(`Boa Hancock (Blue/Yellow) #${index}`);
  });

  it("never gives two default decks the same display name", () => {
    const seen = new Set<string>();
    for (const deckId of SELECTABLE_DECK_IDS) {
      const name = deckDisplayName(deckId);
      expect(seen.has(name), name).toBe(false);
      seen.add(name);
    }
  });

  it("falls back to the id for a deck that is not in the registry", () => {
    expect(deckDisplayName("CUSTOM-1")).toBe("CUSTOM-1");
    expect(deckDisplayName("FIXTURE-RED")).toBe("FIXTURE-RED");
  });
});
