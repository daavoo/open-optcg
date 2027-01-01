import { describe, expect, it } from "vitest";
import {
  assertGameStateInvariants,
  createGame,
  GameInvariantError,
  hashState,
  seedRng,
  sha256Hex,
} from "@one-piece-sim/engine-core";
import { walkLegalActions } from "./support/index.js";

import { resolveDeck } from "@one-piece-sim/decks";

const formatDecks = [
  "ST21-001#20",
  "OP12-020#11",
  "OP12-040#9",
  "OP11-062#10",
  "OP13-004#34",
  "OP10-099#12",
] as const;

describe("Milestone 1 core hardening", () => {
  it("preserves browser-safe SHA-256 and RNG compatibility vectors", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(seedRng("walk-seed")).toEqual({ value: 2780893740 });
  });

  it("rejects duplicate card identities and invalid DON!! conservation", () => {
    const state = createGame({
      gameId: "invalid-invariant",
      p1: resolveDeck("ST21-001#20"),
      p2: resolveDeck("OP12-020#11"),
      seed: "invalid-invariant",
    });
    state.players.p1.hand.push(state.players.p1.hand[0]!);
    expect(() => {
      assertGameStateInvariants(state);
    }).toThrow(GameInvariantError);

    state.players.p1.hand.pop();
    state.players.p1.donDeck.pop();
    expect(() => {
      assertGameStateInvariants(state);
    }).toThrow(GameInvariantError);
  });

  it("replays a seeded legal-action walk deterministically", () => {
    for (const deckId of formatDecks) {
      const input = {
        gameId: `deterministic-walk-${deckId}`,
        p1: resolveDeck(deckId),
        p2: resolveDeck(deckId),
        seed: `deterministic-walk-${deckId}-game`,
      };
      const left = walkLegalActions(createGame(input), "walk-seed", 100);
      const right = walkLegalActions(createGame(input), "walk-seed", 100);

      expect(left.actions, deckId).toEqual(right.actions);
      expect(hashState(left.state), deckId).toBe(hashState(right.state));
    }
  });

  it("walks every format-deck unordered pairing without stalling", () => {
    for (let left = 0; left < formatDecks.length; left += 1) {
      for (let right = left; right < formatDecks.length; right += 1) {
        const p1Deck = formatDecks[left]!;
        const p2Deck = formatDecks[right]!;
        const seed = `milestone-one-${p1Deck}-${p2Deck}`;
        const result = walkLegalActions(
          createGame({
            gameId: seed,
            p1: resolveDeck(p1Deck),
            p2: resolveDeck(p2Deck),
            seed,
          }),
          `${seed}-actions`,
          100,
        );
        assertGameStateInvariants(result.state);
        expect(result.actions.length).toBeGreaterThan(0);
      }
    }
  });
});
