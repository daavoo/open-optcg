import { describe, expect, it } from "vitest";
import { findDeckManifest } from "@one-piece-sim/decks";
import { sampleTournamentOpponents } from "../packages/web/src/meta-distribution.js";
import type { StorageLike } from "../packages/web/src/match-resume.js";
import {
  BYE,
  OMW_FLOOR,
  WIN_POINTS,
  YOU,
  abandonTournament,
  champion,
  continueAfterLoss,
  createSwissTournament,
  loadTournament,
  losses,
  matchPoints,
  opponentMatchWinRate,
  opponentOpponentMatchWinRate,
  pendingAiTables,
  recordTournamentResult,
  saveTournament,
  standings,
  tournamentComplete,
  wins,
  yourTable,
  type SwissTournament,
} from "../packages/web/src/tournament.js";

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function buildTournament(count: 3 | 7 | 15, seed = "tourney-seed"): SwissTournament {
  const yourDeckId = "(Red) Monkey.D.Luffy - Starter Deck 31";
  const manifest = findDeckManifest(yourDeckId)!;
  const opponents = sampleTournamentOpponents(count, `${seed}:field`, null);
  return createSwissTournament(seed, { deckId: yourDeckId, manifest }, opponents, {});
}

describe("Bandai official Swiss tournament", () => {
  it.each([
    [3, 2],
    [7, 3],
    [15, 4],
  ] as const)(
    "runs %i AI opponents across %i rounds with no rematches and an undefeated champion",
    (aiCount, expectedRounds) => {
      const event = buildTournament(aiCount, `size-${aiCount}`);
      expect(event.players).toHaveLength(aiCount + 1);
      expect(event.roundCount).toBe(expectedRounds);

      for (let round = 0; round < expectedRounds; round += 1) {
        expect(tournamentComplete(event)).toBe(false);
        const current = [...event.rounds.at(-1)!];
        for (const table of current) {
          if (table.winner === null) {
            recordTournamentResult(event, table, Math.min(table.a, table.b));
          }
        }
      }

      expect(event.rounds).toHaveLength(expectedRounds);
      expect(tournamentComplete(event)).toBe(true);
      expect(champion(event)).toBe(YOU);
      expect(wins(event, YOU)).toBe(expectedRounds);
      expect(matchPoints(event, YOU)).toBe(expectedRounds * WIN_POINTS);

      const allTables = event.rounds.flat().filter((t) => t.b !== BYE);
      const pairings = allTables.map((t) => [t.a, t.b].sort((a, b) => a - b).join("-"));
      expect(new Set(pairings).size).toBe(pairings.length);
    },
  );

  it("ranks tied players by Match Points, OMW% (with 33% floor), OOMW%, and random tiebreak", () => {
    const yourDeckId = "(Red) Monkey.D.Luffy - Starter Deck 31";
    const manifest = findDeckManifest(yourDeckId)!;
    const opponents = sampleTournamentOpponents(3, "tb-field", null);
    const event = createSwissTournament(
      "tb-seed",
      { deckId: yourDeckId, manifest },
      opponents,
      {},
    );
    // Construct deterministic 2-round results:
    // Round 1: seat 0 beats seat 1, seat 2 beats seat 3.
    // Round 2: seat 2 beats seat 0, seat 1 beats seat 3.
    // Final records: seat 2 = 2-0 (6pt), seat 0 = 1-1 (3pt), seat 1 = 1-1 (3pt), seat 3 = 0-2 (0pt).
    // Seat 0 faced seat 1 (50%) and seat 2 (100%) => OMW = 0.75.
    // Seat 1 faced seat 0 (50%) and seat 3 (floor 1/3) => OMW = (0.5 + 1/3)/2 = 0.4167.
    const manualEvent: SwissTournament = {
      ...event,
      rounds: [
        [
          { a: 0, b: 1, winner: 0 },
          { a: 2, b: 3, winner: 2 },
        ],
        [
          { a: 0, b: 2, winner: 2 },
          { a: 1, b: 3, winner: 1 },
        ],
      ],
    };

    expect(matchPoints(manualEvent, 2)).toBe(6);
    expect(opponentMatchWinRate(manualEvent, 0)).toBeCloseTo(0.75, 5);
    expect(opponentMatchWinRate(manualEvent, 1)).toBeCloseTo(
      (0.5 + OMW_FLOOR) / 2,
      5,
    );
    expect(opponentOpponentMatchWinRate(manualEvent, 0)).toBeGreaterThan(0);
    expect(standings(manualEvent)).toEqual([2, 0, 1, 3]);
    expect(champion(manualEvent)).toBe(2);
  });

  it("prompts continue or abandon after a non-final loss and pauses round pairing", () => {
    const event = buildTournament(3, "loss-prompt-seed");
    for (const table of pendingAiTables(event)) {
      recordTournamentResult(event, table, table.a);
    }
    const mine = yourTable(event)!;
    const opp = mine.a === YOU ? mine.b : mine.a;
    const paired = recordTournamentResult(event, mine, opp);

    expect(paired).toBe(false);
    expect(event.rounds).toHaveLength(1);
    expect(losses(event, YOU)).toBe(1);
    expect(event.pendingLossDecision).toEqual({
      round: 1,
      opponentSeat: opp,
      wins: 0,
      losses: 1,
    });

    const continued = continueAfterLoss(event);
    expect(continued).toBe(true);
    expect(event.pendingLossDecision).toBeNull();
    expect(event.rounds).toHaveLength(2);
  });

  it("supports abandoning after a loss and marks the player dropped", () => {
    const event = buildTournament(3, "abandon-seed");
    const mine = yourTable(event)!;
    const opp = mine.a === YOU ? mine.b : mine.a;
    recordTournamentResult(event, mine, opp);

    expect(event.pendingLossDecision).not.toBeNull();
    abandonTournament(event);

    expect(event.pendingLossDecision).toBeNull();
    expect(event.abandoned).toBe(true);
    expect(event.players[YOU]!.dropped).toBe(true);
    expect(tournamentComplete(event)).toBe(true);
    expect(champion(event)).toBeNull();
  });

  it("does not prompt after losing the final round", () => {
    const event = buildTournament(3, "final-loss-seed");
    for (const table of event.rounds[0]!) {
      recordTournamentResult(event, table, table.a === YOU ? YOU : table.b);
    }
    expect(event.rounds).toHaveLength(2);
    for (const table of pendingAiTables(event)) {
      recordTournamentResult(event, table, table.a);
    }
    const finalMine = yourTable(event)!;
    const opp = finalMine.a === YOU ? finalMine.b : finalMine.a;
    recordTournamentResult(event, finalMine, opp);

    expect(event.pendingLossDecision).toBeNull();
    expect(tournamentComplete(event)).toBe(true);
  });

  it("round-trips tournament state through storage", () => {
    const storage = memoryStorage();
    const event = buildTournament(7, "persist-seed");
    const firstAi = pendingAiTables(event)[0]!;
    recordTournamentResult(event, firstAi, firstAi.a);
    saveTournament(storage, event);

    const restored = loadTournament(storage, {});
    expect(restored).not.toBeNull();
    expect(restored!.seed).toBe(event.seed);
    expect(restored!.players).toHaveLength(8);
    expect(restored!.rounds[0]![0]!.winner).toBe(event.rounds[0]![0]!.winner);
    expect(restored!.tiebreakOrder).toEqual(event.tiebreakOrder);
  });
});
