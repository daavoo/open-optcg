import { describe, expect, it } from "vitest";
import {
  DEFAULT_DECK_INDEX,
  LEADER_DECKS,
  LEADER_IDS,
  SELECTABLE_DECK_IDS,
  deckManifests,
  defaultDeckId,
  loadDeck,
  validateDeck,
} from "@one-piece-sim/decks";

describe("default deck selections", () => {
  it("selects one valid Standard-legal 50-card default per Leader", () => {
    expect(SELECTABLE_DECK_IDS).toHaveLength(LEADER_IDS.length);
    for (const leader of LEADER_IDS) {
      const idx = DEFAULT_DECK_INDEX[leader];
      expect(idx, leader).toBeGreaterThanOrEqual(0);
      expect(idx, leader).toBeLessThan(LEADER_DECKS[leader]!.length);
      const id = defaultDeckId(leader);
      const manifest = deckManifests[id]!;
      expect(manifest.leader).toBe(leader);
      expect(loadDeck(id)).toHaveLength(50);
      expect(validateDeck(manifest)).toEqual({
        cardCount: 50,
        format: "standard",
        errors: [],
      });
    }
  });
});
