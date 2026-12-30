import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  LEADER_IDS,
  SELECTABLE_DECK_IDS,
  deckFingerprint,
  validateDeck,
} from "@one-piece-sim/decks";
import {
  TRAINING_DECK_IDS,
  TRAINING_DECK_VARIANTS,
  trainingManifest,
} from "../ml/bridge/decks.js";

describe("training lists", () => {
  const ids = [
    ...TRAINING_DECK_IDS,
    ...Object.values(TRAINING_DECK_VARIANTS).flat(),
  ];

  it("matches one default deck per Leader", () => {
    expect(TRAINING_DECK_IDS).toEqual(SELECTABLE_DECK_IDS);
    expect(TRAINING_DECK_IDS).toHaveLength(LEADER_IDS.length);
  });

  it("are all Standard-legal fifties", () => {
    const invalid = ids.flatMap((id) => {
      const manifest = trainingManifest(id);
      if (!manifest) return [`${id}: unresolved`];
      const { errors } = validateDeck(manifest);
      return errors.map((error) => `${id}: ${error}`);
    });
    expect(ids.length).toBeGreaterThan(0);
    expect(invalid).toEqual([]);
  });

  it("has no exact 50-card duplicates within any Leader", () => {
    const dups: string[] = [];
    for (const [base, variants] of Object.entries(TRAINING_DECK_VARIANTS)) {
      const seen = new Set<string>();
      const baseManifest = trainingManifest(base)!;
      seen.add(deckFingerprint(baseManifest.leader, baseManifest.cards));
      for (const id of variants) {
        const m = trainingManifest(id)!;
        const fp = deckFingerprint(m.leader, m.cards);
        if (seen.has(fp)) dups.push(`${base}: ${id}`);
        else seen.add(fp);
      }
    }
    expect(dups).toEqual([]);
  });

  it("keeps every ranked-meta-decks.txt entry playable", () => {
    const rankedPath = path.resolve(
      import.meta.dirname,
      "../ml/ranked-meta-decks.txt",
    );
    if (!existsSync(rankedPath)) return;
    const playable = new Set(ids);
    const missing = readFileSync(rankedPath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .filter((id) => !playable.has(id));
    expect(missing).toEqual([]);
  });
});
