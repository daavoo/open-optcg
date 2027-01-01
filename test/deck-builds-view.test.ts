import { describe, expect, it } from "vitest";
import { requireKnownCard } from "@one-piece-sim/cards";
import {
  SELECTABLE_DECK_IDS,
  deckManifests,
  defaultDeckId,
  findDeckManifest,
  leaderDeckIds,
} from "@one-piece-sim/decks";
import {
  BUILDS_PER_LEADER,
  buildCardRows,
  buildSummary,
  defaultDeckFor,
  leaderBuildOptions,
  renderDeckBuilds,
} from "../packages/web/src/deck-builds-view.js";
import {
  parseDeckStandings,
  type DeckStandings,
} from "../packages/web/src/deck-standings.js";
import { mergeBuildRates, readBuildRates } from "../tools/merge-build-rates.js";
import { escapeHtml } from "../packages/web/src/card-text.js";

const SPANDAM = "OP18-079";
const defaultSpandam = defaultDeckId(SPANDAM);
const spandamBuilds = leaderDeckIds(SPANDAM);

describe("buildCardRows", () => {
  const cost = (cardNumber: string): number =>
    requireKnownCard(cardNumber).cost ?? Number.POSITIVE_INFINITY;

  it("puts the cards a build plays differently first, then the shared core, each by cost", () => {
    const reference = deckManifests[defaultSpandam]!.cards;
    const otherId = spandamBuilds.find((id) => {
      const cards = deckManifests[id]!.cards;
      return Object.keys(reference).some(
        (card) => (cards[card] ?? 0) !== reference[card],
      );
    })!;
    const otherCards = deckManifests[otherId]!.cards;
    const rows = buildCardRows(otherCards, reference);
    const firstShared = rows.findIndex((row) => !row.differs);
    expect(firstShared).toBeGreaterThan(0);
    expect(rows.slice(firstShared).every((row) => !row.differs)).toBe(true);
    for (const group of [rows.slice(0, firstShared), rows.slice(firstShared)]) {
      const costs = group.map((row) => cost(row.cardNumber));
      expect(costs).toEqual([...costs].sort((a, b) => a - b));
    }
    for (const row of rows) {
      expect(row.count).toBe(otherCards[row.cardNumber] ?? 0);
      expect(row.reference).toBe(reference[row.cardNumber] ?? 0);
      expect(row.differs).toBe(row.count !== row.reference);
    }
  });

  it("keeps a dropped card, at 0, with the differences", () => {
    const rows = buildCardRows(
      { "OP18-100": 4, "OP18-103": 2 },
      { "OP18-100": 4, "OP18-105": 4, "OP18-103": 4 },
    );
    expect(
      rows.map((row) => [
        row.cardNumber,
        row.count,
        row.reference,
        row.differs,
      ]),
    ).toEqual([
      ...[
        ["OP18-103", 2, 4, true],
        ["OP18-105", 0, 4, true],
      ].sort(
        (left, right) =>
          cost(left[0] as string) - cost(right[0] as string) ||
          (left[0] as string).localeCompare(right[0] as string),
      ),
      ["OP18-100", 4, 4, false],
    ]);
  });

  it("finds nothing different between a list and itself", () => {
    const cards = deckManifests[defaultSpandam]!.cards;
    expect(buildCardRows(cards, cards).some((row) => row.differs)).toBe(false);
  });
});

describe("leaderBuildOptions", () => {
  const cardSet = (id: string): string =>
    Object.keys(findDeckManifest(id)!.cards).sort().join();

  it("lists the default build first without rates", () => {
    const ids = leaderBuildOptions(SPANDAM, null).map((option) => option.id);
    expect(ids[0]).toBe(defaultSpandam);
    expect(defaultDeckFor(SPANDAM, null)).toBe(defaultSpandam);
  });

  it("keeps one list per set of cards", () => {
    for (const leader of [SPANDAM, "OP13-004", "ST21-001"]) {
      const options = leaderBuildOptions(leader, null);
      const sets = options.map((option) => cardSet(option.id));
      expect(new Set(sets).size).toBe(sets.length);
    }
  });

  it("puts the rated lists first, best first", () => {
    const distinct = leaderBuildOptions(SPANDAM, null)
      .map((option) => option.id)
      .filter((id) => id !== defaultSpandam);
    const [a, b, c] = distinct;
    const standings: DeckStandings = {
      model: "test",
      decks: {},
      builds: {
        [b!]: { winRate: 0.61, games: 200 },
        [defaultSpandam]: { winRate: 0.55, games: 200 },
        [c!]: { winRate: 0.7, games: 200 },
      },
    };
    const ids = leaderBuildOptions(SPANDAM, standings).map(
      (option) => option.id,
    );
    expect(ids.slice(0, 3)).toEqual([c, b, defaultSpandam]);
    expect(ids.slice(0, 3)).not.toContain(a);
    expect(defaultDeckFor(SPANDAM, standings)).toBe(c);
  });

  it("offers no more than the first five lists", () => {
    expect(spandamBuilds.length).toBeGreaterThan(BUILDS_PER_LEADER);
    const ids = leaderBuildOptions(SPANDAM, null).map((option) => option.id);
    expect(ids).toHaveLength(BUILDS_PER_LEADER);
    const cut = spandamBuilds.at(-1)!;
    const ranked = leaderBuildOptions(SPANDAM, {
      model: "test",
      decks: {},
      builds: { [cut]: { winRate: 0.9, games: 100 } },
    }).map((option) => option.id);
    expect(ids).not.toContain(cut);
    expect(ranked[0]).toBe(cut);
    expect(ranked).toHaveLength(BUILDS_PER_LEADER);
  });

  it("offers a Leader with only one list that list", () => {
    const lonely = SELECTABLE_DECK_IDS.find(
      (id) => leaderDeckIds(deckManifests[id]!.leader).length === 1,
    )!;
    const leader = deckManifests[lonely]!.leader;
    expect(leaderBuildOptions(leader, null).map((o) => o.id)).toEqual([lonely]);
  });

  it("defaults a Leader to the list defaults.json names", () => {
    expect(defaultDeckFor("ST38-001", null)).toBe(defaultDeckId("ST38-001"));
    expect(leaderBuildOptions("ST38-001", null)[0]?.id).toBe(
      defaultDeckId("ST38-001"),
    );
  });
});

describe("buildSummary", () => {
  it("names the cards added and dropped, not the count changes", () => {
    const summary = buildSummary(
      { "OP18-100": 3, "OP18-103": 2 },
      { "OP18-100": 4, "OP18-105": 4 },
    );
    expect(summary).toBe(
      `+ ${requireKnownCard("OP18-103").name} · − ${requireKnownCard("OP18-105").name}`,
    );
  });
});

describe("renderDeckBuilds", () => {
  it("marks the chosen build and offers to play it or edit a copy, with no rate", () => {
    const options = leaderBuildOptions(SPANDAM, null);
    const chosen = options[1]!;
    const html = renderDeckBuilds(SPANDAM, chosen.id, {
      model: "test",
      decks: {},
      builds: {
        [defaultSpandam]: { winRate: 0.5, games: 100 },
        [chosen.id]: { winRate: 0.42, games: 100 },
      },
    });
    expect(html).toContain(
      `data-build-option="${escapeHtml(chosen.id)}" aria-pressed="true"`,
    );
    expect(html).toContain(`data-play-build="${escapeHtml(chosen.id)}"`);
    expect(html).toContain(`data-edit-build="${escapeHtml(chosen.id)}"`);
    expect(html).toContain("Differs from the first build");
    for (const cardNumber of Object.keys(findDeckManifest(chosen.id)!.cards)) {
      expect(html).toContain(`data-inspect-card="${cardNumber}"`);
    }
    expect(html).not.toContain("42%");
    expect(html).not.toContain("Recommended");
  });

  it("opens on the first build when the seat plays another Leader", () => {
    const html = renderDeckBuilds(SPANDAM, "ST21-001#0", null);
    expect(html).toContain(
      `data-build-option="${escapeHtml(defaultSpandam)}" aria-pressed="true"`,
    );
  });
});

describe("build rates in deck-standings.json", () => {
  const bestVariants = {
    field: ["deck a", "deck b"],
    decks: [
      {
        base: "shipped",
        builds: [
          { build: "shipped ~ one", shipped: false, win_rate: 0.6, games: 220 },
          { build: "shipped", shipped: true, win_rate: 0.5, games: 220 },
          { build: "shipped ~ broken", win_rate: 1.5, games: 220 },
        ],
      },
    ],
  };
  const piloting = {
    candidate: "checkpoints/x/final",
    decks: [
      { deck: "shipped ~ one", games: 200, candidate: 0.66, baseline: 0.6 },
    ],
  };

  it("reads best_variants' report and a piloting comparison", () => {
    expect(readBuildRates(bestVariants)).toEqual({
      rates: {
        "shipped ~ one": { winRate: 0.6, games: 220 },
        shipped: { winRate: 0.5, games: 220 },
      },
      field: ["deck a", "deck b"],
    });
    expect(readBuildRates(piloting)).toEqual({
      rates: { "shipped ~ one": { winRate: 0.66, games: 200 } },
    });
  });

  it("merges them into the standings, the later report winning, and the app reads them", () => {
    const merged = mergeBuildRates(
      { model: "v1", decks: { shipped: { winRate: 0.4, games: 100 } } },
      [readBuildRates(bestVariants), readBuildRates(piloting)],
    );
    expect(merged).toEqual({
      model: "v1",
      decks: { shipped: { winRate: 0.4, games: 100 } },
      builds: {
        shipped: { winRate: 0.5, games: 220 },
        "shipped ~ one": { winRate: 0.66, games: 200 },
      },
      buildField: ["deck a", "deck b"],
    });
    expect(parseDeckStandings(JSON.stringify(merged))).toEqual(merged);
  });

  it("leaves a file without build rates as it was", () => {
    expect(
      parseDeckStandings(JSON.stringify({ model: "v1", decks: {} })),
    ).toEqual({ model: "v1", decks: {} });
  });
});
