import { describe, expect, it } from "vitest";
import { deckManifests, loadDeck } from "@one-piece-sim/decks";

const LIST = "OP17-039#5";

describe("the TCG Match Making EB05 Xebec list", () => {
  it("is a legal 50 under the OP17-039 Leader, shelved under Community", () => {
    expect(loadDeck(LIST)).toHaveLength(50);
    expect(deckManifests[LIST]?.leader).toBe("OP17-039");
  });
});
