import { describe, expect, it } from "vitest";
import {
  deckDisplayName,
  deckManifests,
  loadDeck,
  SELECTABLE_DECK_IDS,
  validateDeck,
} from "@one-piece-sim/decks";
import { trainingManifest } from "../ml/bridge/decks.js";

const LIST =
  "OP13-001#0";
const REPLACED = "OP13-001#23";
const LEADER = "OP13-001";

describe("the Hiroshima CS S2 Red/Green Luffy list", () => {
  it("is a Standard-legal 50 under OP13-001 on the Community shelf", () => {
    const manifest = deckManifests[LIST]!;
    expect(loadDeck(LIST)).toHaveLength(50);
    expect(manifest.leader).toBe(LEADER);
    expect(validateDeck(manifest)).toEqual({
      cardCount: 50,
      format: "standard",
      errors: [],
    });
  });

  it("is the one list the app offers for the Leader", () => {
    expect(
      SELECTABLE_DECK_IDS.filter((id) => deckManifests[id]?.leader === LEADER),
    ).toEqual([LIST]);
  });

  it("is named by its Leader alone on the shelf", () => {
    expect(deckDisplayName(LIST)).toBe("Monkey.D.Luffy (Red/Green)");
  });

  it("leaves the older Open OPTCG list a training list under its id", () => {
    expect(SELECTABLE_DECK_IDS).not.toContain(REPLACED);
    expect(trainingManifest(REPLACED)?.leader).toBe(LEADER);
  });
});
