import { describe, expect, it } from "vitest";
import { findDeckManifest } from "@one-piece-sim/decks";
import { sampleTournamentOpponents } from "../packages/web/src/meta-distribution.js";
import {
  emptyState,
  render,
  type TournamentContext,
} from "../packages/web/src/screens/tournament.js";
import {
  createSwissTournament,
  saveTournament,
} from "../packages/web/src/tournament.js";

const DEFAULT_DECK = "(Red) Monkey.D.Luffy - Starter Deck 31";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

function stubContext(
  overrides: Partial<TournamentContext> = {},
): TournamentContext {
  let seedIndex = 0;
  return {
    savedDecks: {},
    persistYourDeck: () => {},
    scorerAvailable: () => false,
    randomSeed: () => `tournament-seed-${++seedIndex}`,
    applyTheme: () => {},
    beginMatch: () => {},
    editDeck: () => {},
    deleteDeck: () => {},
    rerender: () => {},
    playTables: async () => [],
    storage: memoryStorage(),
    ...overrides,
  };
}

describe("tournament setup screen render", () => {
  it("auto-populates 7 opponents on first render with self pane before opponents pane", () => {
    const state = emptyState(DEFAULT_DECK);
    const html = render(state, stubContext());

    expect(state.stage).toBe("setup");
    expect(state.opponents).toHaveLength(7);

    const selfIndex = html.indexOf('class="tournament-setup-self"');
    const opponentsIndex = html.indexOf('class="tournament-setup-opponents"');
    expect(selfIndex).toBeGreaterThan(-1);
    expect(opponentsIndex).toBeGreaterThan(selfIndex);

    const centerTopbarIndex = html.indexOf('class="tournament-topbar-center"');
    const brandIndex = html.indexOf('class="tournament-brand"');
    expect(centerTopbarIndex).toBeGreaterThan(-1);
    expect(brandIndex).toBeGreaterThan(centerTopbarIndex);
    expect(brandIndex).toBeLessThan(
      html.indexOf('class="tournament-topbar-right"'),
    );

    const viewportIndex = html.indexOf('class="tournament-opponent-viewport"');
    const gridIndex = html.indexOf('class="tournament-opponent-grid"');
    expect(viewportIndex).toBeGreaterThan(opponentsIndex);
    expect(gridIndex).toBeGreaterThan(viewportIndex);

    const actionsIndex = html.indexOf('class="tournament-setup-actions"');
    const startIndex = html.indexOf('id="tournament-start"');
    expect(actionsIndex).toBeGreaterThan(gridIndex);
    expect(startIndex).toBeGreaterThan(actionsIndex);

    expect(html).toContain('id="tournament-leader-button"');
    expect(html).not.toContain('id="tournament-hero-edit"');
    expect(html).toContain('data-opponent-count="1"');
    expect(html).toContain('data-opponent-count="7"');
    expect(html).toContain('data-opponent-count="31"');
    expect(html).toContain('id="tournament-reroll"');
    expect(html).toContain('id="self-deck-picker"');
    expect(html).toContain('id="opponent-deck-picker"');
    expect(html).not.toContain("tournament-stepper");
    expect(html).not.toContain('id="tournament-next-size"');
  });

  it("preserves already-rolled opponents when re-rendering with the same count", () => {
    const state = emptyState(DEFAULT_DECK);
    const ctx = stubContext();
    render(state, ctx);
    const firstBatch = [...state.opponents];

    render(state, ctx);
    expect(state.opponents).toEqual(firstBatch);
  });

  it("marks single and large opponent grids", () => {
    const singleState = emptyState(DEFAULT_DECK);
    singleState.opponentCount = 1;
    const singleHtml = render(singleState, stubContext());
    expect(singleState.opponents).toHaveLength(1);
    expect(singleHtml).toContain("tournament-opponent-grid is-single");
    expect(singleHtml).toContain("AI Opponent");
    expect(singleHtml).not.toContain("1 Swiss");

    const largeState = emptyState(DEFAULT_DECK);
    largeState.opponentCount = 31;
    const largeHtml = render(largeState, stubContext());
    expect(largeState.opponents).toHaveLength(31);
    expect(largeHtml).toContain("tournament-opponent-grid is-large");
    expect(largeHtml).toContain("5 Swiss Rounds");
  });

  it("shows the resume banner when an unfinished tournament is in storage", () => {
    const storage = memoryStorage();
    const manifest = findDeckManifest(DEFAULT_DECK)!;
    const opponents = sampleTournamentOpponents(7, "resume-test");
    const saved = createSwissTournament(
      "resume-test",
      { deckId: DEFAULT_DECK, manifest },
      opponents,
      {},
    );
    saveTournament(storage, saved);

    const html = render(emptyState(DEFAULT_DECK), stubContext({ storage }));
    expect(html).toContain('id="tournament-resume"');
    expect(html).toContain('id="tournament-discard"');
    expect(html).toContain("Tournament in progress");
  });
});
