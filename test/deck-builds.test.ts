import { describe, expect, it } from "vitest";
import { requireKnownCard } from "@one-piece-sim/cards";
import {
  ALL_DECK_IDS,
  DEFAULT_DECK_INDEX,
  LEADER_DECKS,
  LEADER_IDS,
  SELECTABLE_DECK_IDS,
  copyLimit,
  deckDisplayName,
  deckFingerprint,
  deckIdOf,
  deckManifests,
  defaultDeckId,
  findDeckManifest,
  leaderDeckIds,
  loadDeckManifest,
  parseDeckId,
  resolveDeck,
  validateDeck,
} from "@one-piece-sim/decks";

describe("leader deck registry", () => {
  it("contains valid 50-card deduplicated decks for every Leader", () => {
    const problems: string[] = [];
    for (const leader of LEADER_IDS) {
      const decks = LEADER_DECKS[leader] ?? [];
      if (decks.length === 0) {
        problems.push(`${leader}: no decks`);
        continue;
      }
      const seen = new Set<string>();
      for (let i = 0; i < decks.length; i += 1) {
        const id = deckIdOf(leader, i);
        const manifest = deckManifests[id]!;
        const fp = deckFingerprint(leader, manifest.cards);
        if (seen.has(fp)) problems.push(`${id}: duplicate 50-card list`);
        seen.add(fp);
        try {
          loadDeckManifest(manifest);
        } catch (error) {
          problems.push(`${id}: ${String(error)}`);
        }
        for (const [cardNumber, count] of Object.entries(manifest.cards)) {
          const limit = copyLimit(requireKnownCard(cardNumber));
          if (count > limit) {
            problems.push(`${id}: ${count}x ${cardNumber}, limit ${limit}`);
          }
        }
        for (const error of validateDeck(manifest).errors) {
          problems.push(`${id}: ${error}`);
        }
      }
    }
    expect(LEADER_IDS.length).toBe(88);
    expect(ALL_DECK_IDS.length).toBe(1322);
    expect(SELECTABLE_DECK_IDS.length).toBe(LEADER_IDS.length);
    expect(problems).toEqual([]);
  });

  it("points defaults.json to a valid index for every Leader", () => {
    for (const leader of LEADER_IDS) {
      const idx = DEFAULT_DECK_INDEX[leader];
      expect(typeof idx, leader).toBe("number");
      expect(idx, leader).toBeGreaterThanOrEqual(0);
      expect(idx, leader).toBeLessThan(LEADER_DECKS[leader]!.length);
      expect(defaultDeckId(leader)).toBe(deckIdOf(leader, idx!));
      expect(SELECTABLE_DECK_IDS).toContain(defaultDeckId(leader));
    }
  });

  it("parses and resolves <LEADER>#<index> deck IDs", () => {
    const spandam = leaderDeckIds("OP18-079");
    expect(spandam.length).toBeGreaterThanOrEqual(20);
    const id = spandam[0]!;
    expect(parseDeckId(id)).toEqual({ leader: "OP18-079", index: 0 });
    expect(parseDeckId("OP18-079#9999")).toBeUndefined();
    expect(parseDeckId("no-such-deck")).toBeUndefined();

    const dealt = resolveDeck(id);
    expect(dealt.leader).toBe("OP18-079");
    expect(dealt.cards).toHaveLength(50);
    expect(dealt.seedKey).toBe(id);

    const counts: Record<string, number> = {};
    for (const card of dealt.cards) counts[card] = (counts[card] ?? 0) + 1;
    expect(counts).toEqual(deckManifests[id]!.cards);

    expect(deckDisplayName(id)).toBe("Spandam (Black/Yellow)");
    expect(deckDisplayName(spandam[1]!)).toBe("Spandam (Black/Yellow) #1");
    expect(findDeckManifest("no such deck")).toBeUndefined();
    expect(() => resolveDeck("no such deck")).toThrow(/UNSUPPORTED_DECK/);
  });
});
