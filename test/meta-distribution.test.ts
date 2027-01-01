import { describe, expect, it } from "vitest";
import { findDeckManifest } from "@one-piece-sim/decks";
import {
  DEFAULT_SURPRISE_RATE,
  META_LEADER_SHARES,
  META_SNAPSHOT,
  bestDeckForLeader,
  sampleTournamentOpponents,
  supportedLeadersList,
} from "../packages/web/src/meta-distribution.js";
import type { DeckStandings } from "../packages/web/src/deck-standings.js";

describe("meta distribution data and opponent sampler", () => {
  it("stores a valid meta snapshot covering supported leaders", () => {
    expect(META_SNAPSHOT.gamesAnalyzed).toBeGreaterThan(0);
    const values = Object.values(META_LEADER_SHARES);
    expect(values.length).toBeGreaterThan(50);
    for (const share of values) {
      expect(share).toBeGreaterThan(0);
      expect(share).toBeLessThan(1);
    }

    const supported = supportedLeadersList();
    const overlap = supported.filter(
      (leader) => (META_LEADER_SHARES[leader] ?? 0) > 0,
    );
    expect(overlap.length).toBeGreaterThan(40);
  });

  it("samples deterministically for a given seed and count", () => {
    const first = sampleTournamentOpponents(7, "seed-alpha", null);
    const second = sampleTournamentOpponents(7, "seed-alpha", null);
    expect(first).toEqual(second);
    expect(first).toHaveLength(7);
    expect(first.map((o) => o.name)).toEqual([
      "AI 1",
      "AI 2",
      "AI 3",
      "AI 4",
      "AI 5",
      "AI 6",
      "AI 7",
    ]);
    for (const opp of first) {
      expect(findDeckManifest(opp.deckId)?.leader).toBe(opp.leader);
      expect(["meta", "surprise"]).toContain(opp.source);
    }
  });

  it("uses the highest benchmarked build when standings are provided", () => {
    const leader = supportedLeadersList()[0]!;
    const defaultDeck = bestDeckForLeader(leader, null);
    const fakeStandings: DeckStandings = {
      model: "test-model",
      decks: {},
      builds: {
        [defaultDeck]: { winRate: 0.42, games: 100 },
      },
    };
    const opponents = sampleTournamentOpponents(
      3,
      "bench-seed",
      fakeStandings,
      0,
    );
    for (const opp of opponents) {
      expect(opp.source).toBe("meta");
      expect(opp.deckId).toBe(bestDeckForLeader(opp.leader, fakeStandings));
    }
  });

  it("respects surpriseRate = 0 (meta only) and surpriseRate = 1 (all surprises)", () => {
    const metaOnly = sampleTournamentOpponents(25, "no-surprises", null, 0);
    expect(metaOnly.every((o) => o.source === "meta")).toBe(true);
    expect(metaOnly.every((o) => o.metaShare > 0)).toBe(true);

    const allSurprises = sampleTournamentOpponents(
      25,
      "all-surprises",
      null,
      1,
    );
    expect(allSurprises.every((o) => o.source === "surprise")).toBe(true);
  });

  it("mixes meta-weighted leaders with surprises at the default rate", () => {
    const sample = sampleTournamentOpponents(
      300,
      "distribution-check",
      null,
      DEFAULT_SURPRISE_RATE,
    );
    const surprises = sample.filter((o) => o.source === "surprise").length;
    expect(surprises).toBeGreaterThan(20);
    expect(surprises).toBeLessThan(85);

    const topLeaderCount = sample.filter((o) => o.leader === "OP18-060").length;
    expect(topLeaderCount).toBeGreaterThan(5);
  });
});
