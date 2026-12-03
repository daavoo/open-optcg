import { describe, expect, it } from "vitest";
import {
  autoBuildSealedDeckBest,
  validateSealedDeck,
  DEFAULT_SEALED_EXPANSION,
  SEALED_CARD_VALUES,
  playablePoolCards,
  SEALED_EXPANSIONS,
  requireSealedExpansion,
} from "@one-piece-sim/decks";
import { escapeHtml } from "../packages/web/src/card-text.js";
import { openSealedPool } from "../packages/web/src/sealed-mode.js";
import {
  autoBuildDeck,
  beginRun,
  emptyState,
  normalizeOpponentController,
  renderBuilder,
  renderLobby,
  type SealedContext,
  type SealedState,
} from "../packages/web/src/screens/sealed.js";

function stubContext(overrides: Partial<SealedContext> = {}): SealedContext {
  return {
    renderCardDetailDialog: () => "",
    bindCardDetailDialog: () => {},
    renderImportDialog: () => "",
    bindImportDialog: () => {},
    openImportDialog: () => {},
    applyTheme: () => {},
    beginMatch: () => {},
    randomSeed: () => "match-test",
    scorerAvailable: () => false,
    rerender: () => {},
    goHome: () => {},
    playTables: (tables) => Promise.resolve(tables.map(() => "first" as const)),
    ...overrides,
  };
}

function runningState(
  expansion: string = DEFAULT_SEALED_EXPANSION,
): SealedState {
  const state = emptyState();
  state.expansion = expansion;
  const { pool, packsOpened } = openSealedPool("sealed-test-seed", expansion);
  const { pool: opponentPool, packsOpened: opponentPacksOpened } =
    openSealedPool("sealed-test-opponent-seed", expansion);
  state.run = {
    seed: pool.seed,
    pool,
    packsOpened,
    opponentSeed: "sealed-test-opponent-seed",
    opponentPool,
    opponentPacksOpened,
    deck: {},
    opponentController: "rules",
  };
  return state;
}

describe("the pre-release page's lobby", () => {
  it("opens the locked set's packs and offers no other", () => {
    const state = emptyState();
    state.expansion = "OP15";
    const html = renderLobby(state, stubContext({ lockedExpansion: "OP18" }));
    expect(state.expansion).toBe("OP18");
    expect(html).toContain("<h1>OP-18 pre-release</h1>");
    expect(html).not.toContain(requireSealedExpansion("OP18").title);
    expect(html).not.toContain("data-pick-expansion");
    expect(html).not.toContain("data-open-booster-picker");
  });

  it("offers a Swiss against 1, 3 or 5 AI players and nothing else", () => {
    const html = renderLobby(
      emptyState(),
      stubContext({ lockedExpansion: "OP18" }),
    );
    const bots = [...html.matchAll(/data-swiss-bots="(\d+)"/g)].map((match) =>
      Number(match[1]),
    );
    expect(bots).toEqual([1, 3, 5]);
    expect(html).toContain("Play Swiss format against AI opponents.");
    expect(html).not.toContain('id="sealed-form"');
    expect(html).not.toContain('id="sealed-import"');
    expect(html).not.toContain("sealed-format");
  });

  it("prints the match a reload interrupted, since the lobby is the only screen it has", () => {
    const html = renderLobby(
      emptyState(),
      stubContext({
        lockedExpansion: "OP18",
        resumeOffer: {
          render: () =>
            '<div class="app-dialog-backdrop" id="resume-dialog"></div>',
          bind: () => {},
        },
      }),
    );
    expect(html).toContain('id="resume-dialog"');
  });

  it("leaves the ordinary sealed lobby to the 1v1 lobby's own offer", () => {
    const html = renderLobby(
      emptyState(),
      stubContext({
        resumeOffer: {
          render: () =>
            '<div class="app-dialog-backdrop" id="resume-dialog"></div>',
          bind: () => {},
        },
      }),
    );
    expect(html).not.toContain('id="resume-dialog"');
  });
});

describe("the pre-release lobby before the cards are in", () => {
  it("disables the play buttons and prints the steps to get the cards", () => {
    const html = renderLobby(
      emptyState(),
      stubContext({
        lockedExpansion: "OP18",
        cardsReady: () => false,
        renderGetCards: () => '<section id="asset-gate-steps"></section>',
      }),
    );
    expect(html).toContain('id="asset-gate-steps"');
    expect(html).toMatch(/data-swiss-bots="3" disabled/);
  });

  it("enables them once the cards are in", () => {
    const html = renderLobby(
      emptyState(),
      stubContext({
        lockedExpansion: "OP18",
        cardsReady: () => true,
        renderGetCards: () => "",
      }),
    );
    expect(html).not.toContain("disabled");
  });
});

describe("the sealed builder's pool", () => {
  it("keeps a card in the pool after a copy goes into the deck", () => {
    const state = runningState("OP18");
    const [cardNumber] = [...playablePoolCards(state.run!.pool).keys()];
    state.run!.deck = { [cardNumber!]: 1 };
    const html = renderBuilder(state, stubContext());
    const pool = html.slice(html.indexOf('class="pool-card-section"'));
    const deck = html.slice(
      html.indexOf('class="deck-card-section"'),
      html.indexOf('class="pool-card-section"'),
    );
    expect(deck).toContain(`data-sealed-increase="${cardNumber}"`);
    expect(pool).toContain(`data-sealed-increase="${cardNumber}"`);
  });
});

describe("the sealed builder's auto-build", () => {
  it("is offered in the builder", () => {
    const html = renderBuilder(runningState("OP18"), stubContext());
    expect(html).toContain('id="sealed-auto-build"');
  });

  it("replaces the deck with the AI's build: OP-18's forty highest-valued copies", () => {
    const state = runningState("OP18");
    const [cardNumber] = [...playablePoolCards(state.run!.pool).keys()];
    state.run!.deck = { [cardNumber!]: 1 };
    autoBuildDeck(state);
    const deck = state.run!.deck;
    expect(deck).toEqual(autoBuildSealedDeckBest(state.run!.pool).cards);
    expect(validateSealedDeck({ cards: deck }, state.run!.pool).errors).toEqual(
      [],
    );
    // Every copy left in the sideboard is worth no more than the weakest kept.
    const value = (card: string) => SEALED_CARD_VALUES.OP18![card] ?? 0;
    const kept = Object.keys(deck).map(value);
    const left = [...playablePoolCards(state.run!.pool)]
      .filter(([card, count]) => (deck[card] ?? 0) < count)
      .map(([card]) => value(card));
    expect(Math.max(...left)).toBeLessThanOrEqual(Math.min(...kept));
    expect(state.message).toContain("rates highest");
  });

  it("builds by GRAPE on a set with no value table, as the AI does", () => {
    const state = runningState("OP15");
    autoBuildDeck(state);
    expect(state.run!.deck).toEqual(
      autoBuildSealedDeckBest(state.run!.pool).cards,
    );
    expect(
      validateSealedDeck({ cards: state.run!.deck }, state.run!.pool).errors,
    ).toEqual([]);
  });
});

describe("sealed screen render", () => {
  it("renders the pack-opening lobby on the newest expansion", () => {
    const state = emptyState();
    const html = renderLobby(state, stubContext());
    expect(html).toContain("sealed-shell");
    expect(html).toContain('id="sealed-form"');
    expect(html).toContain('id="sealed-import"');
    expect(state.expansion).toBe(DEFAULT_SEALED_EXPANSION);
    expect(html).toContain(
      escapeHtml(requireSealedExpansion(DEFAULT_SEALED_EXPANSION).title),
    );
  });

  it("offers every supported expansion in the picker, and marks the pick", () => {
    const state = emptyState();
    state.expansion = "OP15";
    const html = renderLobby(state, stubContext());
    for (const expansion of SEALED_EXPANSIONS) {
      expect(html).toContain(`data-pick-expansion="${expansion.code}"`);
    }
    expect(html).toContain(
      'data-pick-expansion="OP15"\n      aria-pressed="true"',
    );
    // The choice card shows the pick, not the default.
    expect(html).toContain(escapeHtml(requireSealedExpansion("OP15").title));
  });

  it("corrects a stored pick that names no expansion this build ships", () => {
    // OP09 rather than a set code that might later be imported whole: the
    // scenario is a stored pick from a build that offered something this one does
    // not, and OP09 is in the pool only as the identities a few community decks
    // play. It was OP13 here until OP13 became an expansion.
    const state = emptyState();
    state.expansion = "OP09";
    const html = renderLobby(state, stubContext());
    expect(state.expansion).toBe(DEFAULT_SEALED_EXPANSION);
    expect(html).not.toContain('data-pick-expansion="OP09"');
  });

  it("renders nothing for the builder when no run has started", () => {
    expect(renderBuilder(emptyState(), stubContext())).toBe("");
  });

  it("renders the builder with the opened pool once a run exists", () => {
    const html = renderBuilder(runningState(), stubContext());
    expect(html).toContain("deck-editor-shell");
    expect(html).toContain('id="sealed-start"');
    expect(html).not.toContain("Heuristics");
    expect(html).not.toContain('id="p2-controller"');
  });

  it("names the run's own expansion in the builder, not the newest", () => {
    const state = runningState("OP14");
    const html = renderBuilder(state, stubContext());
    const expansion = requireSealedExpansion("OP14");
    expect(html).toContain(expansion.productCode);
    expect(html).toContain(escapeHtml(expansion.title));
    expect(html).not.toContain(
      escapeHtml(requireSealedExpansion(DEFAULT_SEALED_EXPANSION).title),
    );
  });

  /**
   * The strongest pilot the build can actually offer, which is the reasoning
   * the 1v1 lobby's default follows.
   */
  describe("the opponent a fresh run defaults to", () => {
    const opened = (ctx: Partial<SealedContext>) => {
      const state = emptyState();
      const { pool, packsOpened } = openSealedPool("default-pilot-seed");
      beginRun(state, stubContext(ctx), pool, packsOpened, {});
      return state.run!.opponentController;
    };

    it("is the learned model where the build carries one", () => {
      expect(opened({ scorerAvailable: () => true })).toBe("scorer");
    });

    it("falls to the rules agent where this build ships no model", () => {
      expect(opened({ scorerAvailable: () => false })).toBe("rules");
    });
  });

  it("falls back to the rules agent when the learned model never arrives", () => {
    // The hosted page fetches the model after it draws, so a run can begin on
    // the learned model and then lose it.
    const state = runningState();
    state.run!.opponentController = "scorer";
    normalizeOpponentController(
      state,
      stubContext({ scorerAvailable: () => false }),
    );
    expect(state.run!.opponentController).toBe("rules");
  });

  it("shows an inline message when one is set", () => {
    const state = runningState();
    state.message = "Deck list imported.";
    const html = renderBuilder(state, stubContext());
    expect(html).toContain("Deck list imported.");
  });
});
