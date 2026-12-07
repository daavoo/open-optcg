import { describe, expect, it } from "vitest";
import { requireKnownCard } from "@one-piece-sim/cards";
import {
  SELECTABLE_DECK_IDS,
  deckBuildsFor,
  deckManifests,
  recommendedDeckFor,
} from "@one-piece-sim/decks";
import {
  buildCardRows,
  buildCountFor,
  leaderBuildOptions,
  referenceDeckFor,
  renderDeckBuilds,
} from "../packages/web/src/deck-builds-view.js";
import { deckPickerDialog } from "../packages/web/src/deck-select.js";
import {
  parseDeckStandings,
  type DeckStandings,
} from "../packages/web/src/deck-standings.js";
import { mergeBuildRates, readBuildRates } from "../tools/merge-build-rates.js";
import { escapeHtml } from "../packages/web/src/card-text.js";

const SPANDAM = "OP18-079";
const shippedSpandam = recommendedDeckFor(SPANDAM)!;
const spandamBuilds = deckBuildsFor(SPANDAM);

describe("buildCardRows", () => {
  const cost = (cardNumber: string): number =>
    requireKnownCard(cardNumber).cost ?? Number.POSITIVE_INFINITY;

  it("puts the cards a build plays differently first, then the shared core, each by cost", () => {
    const reference = deckManifests[shippedSpandam]!.cards;
    const build = spandamBuilds.find((candidate) =>
      Object.keys(reference).some(
        (card) => (candidate.cards[card] ?? 0) !== reference[card],
      ),
    )!;
    const rows = buildCardRows(build.cards, reference);
    const firstShared = rows.findIndex((row) => !row.differs);
    expect(firstShared).toBeGreaterThan(0);
    expect(rows.slice(firstShared).every((row) => !row.differs)).toBe(true);
    for (const group of [rows.slice(0, firstShared), rows.slice(firstShared)]) {
      const costs = group.map((row) => cost(row.cardNumber));
      expect(costs).toEqual([...costs].sort((a, b) => a - b));
    }
    for (const row of rows) {
      expect(row.count).toBe(build.cards[row.cardNumber] ?? 0);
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
    const cards = deckManifests[shippedSpandam]!.cards;
    expect(buildCardRows(cards, cards).some((row) => row.differs)).toBe(false);
  });
});

describe("leaderBuildOptions", () => {
  it("lists the recommended list, the other shipped lists, then the builds, without rates", () => {
    const options = leaderBuildOptions(shippedSpandam, null);
    const shipped = SELECTABLE_DECK_IDS.filter(
      (id) => deckManifests[id]!.leader === SPANDAM,
    );
    expect(options[0]).toMatchObject({
      id: shippedSpandam,
      recommended: true,
      shipped: true,
    });
    expect(options.map((option) => option.id)).toEqual([
      shippedSpandam,
      ...shipped.filter((id) => id !== shippedSpandam),
      ...spandamBuilds.map((build) => build.id),
    ]);
    expect(options.every((option) => option.rate === undefined)).toBe(true);
    expect(buildCountFor(shippedSpandam)).toBe(options.length);
    expect(referenceDeckFor(spandamBuilds[0]!.id)).toBe(shippedSpandam);
  });

  it("puts the rated lists first, best first, and the rest in their order", () => {
    const [a, b, c] = spandamBuilds;
    const standings: DeckStandings = {
      model: "test",
      decks: {},
      builds: {
        [b!.id]: { winRate: 0.61, games: 200 },
        [shippedSpandam]: { winRate: 0.55, games: 200 },
        [c!.id]: { winRate: 0.7, games: 200 },
      },
    };
    const ids = leaderBuildOptions(a!.id, standings).map((option) => option.id);
    expect(ids.slice(0, 3)).toEqual([c!.id, b!.id, shippedSpandam]);
    expect(ids.indexOf(a!.id)).toBeGreaterThan(2);
  });

  it("is empty for a Leader with no builds, and the tile offers none", () => {
    const lonely = SELECTABLE_DECK_IDS.find(
      (id) => deckBuildsFor(deckManifests[id]!.leader).length === 0,
    )!;
    expect(buildCountFor(lonely)).toBe(0);
    const html = deckPickerDialog({}, "p1", "Your deck", lonely, {
      offerBuilder: true,
    });
    expect(html).not.toContain(
      `data-builds-deck="p1" data-deck-id="${escapeHtml(lonely)}"`,
    );
    expect(html).toContain(
      `data-builds-deck="p1" data-deck-id="${escapeHtml(shippedSpandam)}"`,
    );
  });
});

describe("renderDeckBuilds", () => {
  it("marks the chosen build and offers to play it, without printed text", () => {
    const build = spandamBuilds[0]!;
    const html = renderDeckBuilds(shippedSpandam, build.id, null);
    expect(html).toContain(
      `data-build-option="${escapeHtml(build.id)}" aria-pressed="true"`,
    );
    expect(html).toContain(`data-play-build="${escapeHtml(build.id)}"`);
    expect(html).toContain("Differs from the recommended list");
    expect(html).toContain("No model win rates");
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
