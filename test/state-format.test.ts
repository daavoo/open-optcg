import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyAction,
  checkConformanceCase,
  conforms,
  createConformanceCase,
  createGame,
  exportGameRecord,
  exportPosition,
  findLegalAction,
  getLegalActions,
  importPosition,
  observe,
  portableLegalActions,
  PositionHistory,
  replayGameRecord,
  resumePosition,
  toGameAction,
  toPortableAction,
  type GameState,
} from "@one-piece-sim/engine-core";
import { cardRegistry } from "@one-piece-sim/cards";
import {
  ALL_DECK_IDS,
  defaultDeckId,
  resolveDeck,
  type DeckManifest,
} from "@one-piece-sim/decks";
import { nextInt, seedRng } from "@one-piece-sim/protocol";
import {
  GenericRulesAgent,
  SeededRandomAgent,
} from "@one-piece-sim/agents/local";
import {
  CARD_NUMBER_PATTERN,
  canonicalJson,
  diffActionSets,
  parseConformanceCase,
  parseGameRecord,
  parsePosition,
  redactPosition,
  samePosition,
  StateFormatError,
  validatePosition,
  type GameRecord,
  type Position,
} from "@one-piece-sim/state-format";
import { formatDeckManifests } from "../packages/decks/src/generated.js";
import { character, Game, instance, scenario } from "./support/index.js";
import parityFixture from "../fixtures/replay/browser-parity-v1.json" with { type: "json" };

const STARTERS = new Map<string, DeckManifest>(
  formatDeckManifests.map((manifest) => [
    manifest.id,
    manifest as unknown as DeckManifest,
  ]),
);
const starter = (id: string) => resolveDeck(id, STARTERS.get(id));
const deckOf = (id: string) =>
  STARTERS.has(id) ? starter(id) : resolveDeck(id);

function handBuilt(): Position {
  const player = (seat: "p1" | "p2", leader: string) => ({
    leader: { card: leader, rested: false, don: 1 },
    characters: [{ id: `${seat}-c1`, card: "FIX-001", rested: false, don: 0 }],
    stage: null,
    hand: [{ id: `${seat}-h1`, card: "FIX-002" }],
    deck: [
      { id: `${seat}-d1`, card: "FIX-001" },
      { id: `${seat}-d2`, card: "FIX-002" },
    ],
    life: [{ id: `${seat}-l1`, card: "FIX-001" }],
    trash: [],
    don: { deck: 6, active: 2, rested: 1 },
  });
  return {
    format: "optcg-position",
    version: "0.1",
    turn: 3,
    turnPlayer: "p1",
    step: "main",
    decider: "p1",
    players: {
      p1: player("p1", "FIX-LEADER-R"),
      p2: player("p2", "FIX-LEADER-B"),
    },
    battle: null,
    trigger: null,
    effects: [],
    usedAbilities: [],
    turnFacts: {},
  };
}

function issuesOf(position: unknown): string[] {
  return validatePosition(position).map(
    (issue) => `${issue.path}: ${issue.message}`,
  );
}

describe("position validity", () => {
  it("accepts a well-formed position", () => {
    expect(issuesOf(handBuilt())).toEqual([]);
  });

  it("names every card the catalog ships", () => {
    const bad = [...cardRegistry.keys()].filter(
      (number) => !CARD_NUMBER_PATTERN.test(number),
    );
    expect(bad).toEqual([]);
  });

  it("rejects unknown fields and other versions", () => {
    expect(issuesOf({ ...handBuilt(), extra: 1 }).join()).toMatch(/extra/);
    expect(issuesOf({ ...handBuilt(), version: "0.2" }).join()).toMatch(
      /version/,
    );
  });

  it("rejects a reused instance id", () => {
    const position = handBuilt();
    position.players.p2.hand[0]!.id = "p1-h1";
    expect(issuesOf(position).join()).toMatch(/p1-h1 is used twice/);
  });

  it("rejects a hidden card in a full view", () => {
    const position = handBuilt();
    position.players.p2.hand[0]!.card = null;
    expect(issuesOf(position).join()).toMatch(/hidden in a full view/);
  });

  it("ties the step to the battle and the Trigger", () => {
    const blocking = {
      ...handBuilt(),
      step: "block" as const,
      decider: "p2" as const,
    };
    expect(issuesOf(blocking).join()).toMatch(/battle: required/);
    const triggering = { ...handBuilt(), step: "trigger" as const };
    expect(issuesOf(triggering).join()).toMatch(/trigger: required/);
    const over = { ...handBuilt(), step: "game-over" as const };
    expect(issuesOf(over).join()).toMatch(/decider/);
  });

  it("checks what an attack and an effect point at", () => {
    const position = handBuilt();
    position.step = "block";
    position.decider = "p2";
    position.battle = { attacker: "p2-c1", target: "p1-leader" };
    position.effects = [
      { type: "power", card: "p1-h1", amount: 1000, until: 3 },
      { type: "keyword", card: "p1-c1", keyword: "Rush", until: 2 },
    ];
    const issues = issuesOf(position).join("\n");
    expect(issues).toMatch(/battle.attacker/);
    expect(issues).toMatch(/battle.target/);
    expect(issues).toMatch(/effects.0.card: must be a Leader or Character/);
    expect(issues).toMatch(/effects.1.until: expired/);
  });

  it("parses extension effects but this engine refuses ones it does not know", () => {
    const position = handBuilt();
    position.effects = [
      { type: "acme:frozen", card: "p1-c1", until: 3, turns: 2 },
    ];
    expect(issuesOf(position)).toEqual([]);
    expect(() => importPosition(position, { exactDonCount: false })).toThrow(
      /unknown effect acme:frozen/,
    );
  });

  it("throws the issues from parsePosition", () => {
    const position = handBuilt();
    position.turn = 0;
    expect(() => parsePosition(position)).toThrow(StateFormatError);
  });
});

describe("the spec's examples", () => {
  it("parse", () => {
    const readme = readFileSync(
      new URL("../packages/state-format/README.md", import.meta.url),
      "utf8",
    );
    const blocks = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map(
      (match) => JSON.parse(match[1]!) as { format: string },
    );
    expect(blocks.map((block) => block.format)).toEqual([
      "optcg-position",
      "optcg-game",
    ]);
    expect(() => parsePosition(blocks[0])).not.toThrow();
    expect(() => parseGameRecord(blocks[1])).not.toThrow();
  });
});

describe("redaction", () => {
  it("hides what the viewer cannot see, ids included", () => {
    const position = handBuilt();
    position.players.p2.life = [
      { id: "p2-l1", card: "FIX-001", faceUp: true },
      { id: "p2-l2", card: "FIX-002" },
    ];
    position.players.p1.deck[0]!.revealedTo = ["p1"];
    const view = redactPosition(position, "p1");
    expect(view.view).toBe("p1");
    expect(view.players.p1.hand).toEqual(position.players.p1.hand);
    expect(view.players.p2.hand).toEqual([
      { id: "hidden-p2-hand-1", card: null },
    ]);
    expect(view.players.p1.deck[0]).toEqual(position.players.p1.deck[0]);
    expect(view.players.p1.deck[1]).toEqual({
      id: "hidden-p1-deck-2",
      card: null,
    });
    expect(view.players.p2.life[0]!.card).toBe("FIX-001");
    expect(view.players.p2.life[1]!.card).toBeNull();
    expect(issuesOf(view)).toEqual([]);
    expect(() => importPosition(view)).toThrow(/redacted/);
  });
});

describe("hand-built positions in this engine", () => {
  it("imports and exports back unchanged", () => {
    const position = handBuilt();
    position.effects = [
      { type: "power", card: "p1-c1", amount: 2000, until: 3 },
      { type: "keyword", card: "p1-leader", keyword: "Blocker", until: 4 },
      {
        type: "cannot-attack",
        card: "p2-c1",
        until: 4,
        source: { card: "FIX-001" },
      },
      { type: "cannot-play-characters", player: "p2", until: 4, minCost: 5 },
    ];
    position.usedAbilities = [
      { player: "p1", card: "p1-c1", ability: "activate-main" },
    ];
    position.turnFacts = { p2: { characterKoed: true, maxEventCost: 2 } };
    const state = importPosition(position, { exactDonCount: false });
    const back = exportPosition(state);
    expect(back.ok && samePosition(back.position, position)).toBe(true);
  });

  it("requires the Leader's DON!! count unless told otherwise", () => {
    const short = handBuilt();
    short.players.p2.don.deck = 3;
    expect(() => importPosition(handBuilt())).not.toThrow();
    expect(() => importPosition(short)).toThrow(/DON!!/);
    expect(() => importPosition(short, { exactDonCount: false })).not.toThrow();
  });
});

// Every decision point of a few games: each position this engine can export
// must import to a state that exports back identically, offers the same
// actions, and reaches the same next position.
describe("engine round trip", () => {
  const rules = new GenericRulesAgent();
  // The starters plus catalog matchups drawn from a fixed seed, so the test
  // survives decks coming and going.
  let rng = seedRng("state-format-decks");
  const drawDeck = () => {
    const next = nextInt(rng, ALL_DECK_IDS.length);
    rng = next.state;
    return ALL_DECK_IDS[next.value]!;
  };
  const GAMES: [string, string, "p1" | "p2" | null][] = [
    [
      "(Red) Monkey.D.Luffy - Starter Deck 31",
      "(Green) Roronoa Zoro - Starter Deck 32",
      "p1",
    ],
    [
      "(Green) Roronoa Zoro - Starter Deck 32",
      "(Red) Monkey.D.Luffy - Starter Deck 31",
      "p2",
    ],
    ...Array.from(
      { length: 6 },
      (_, i): [string, string, "p1" | "p2" | null] => [
        drawDeck(),
        drawDeck(),
        i % 3 === 0 ? "p1" : i % 3 === 1 ? "p2" : null,
      ],
    ),
  ];

  it.each(GAMES.map((game, index) => [index, ...game] as const))(
    "game %i: %s vs %s",
    async (index, p1Deck, p2Deck, randomSeat) => {
      let state = createGame({
        gameId: `sf${index}`,
        p1: deckOf(p1Deck),
        p2: deckOf(p2Deck),
        seed: `state-format-${index}`,
        recordedShuffles: { p1: [], p2: [] },
      });
      const random = new SeededRandomAgent(`state-format-${index}`);
      const history = new PositionHistory();
      let exported = 0;
      for (let step = 0; step < 400 && !state.winner; step++) {
        const seat = state.activePlayer;
        const legal = getLegalActions(state, seat);
        const portable = legal.map((action) => toPortableAction(action, state));
        expect(new Set(portable.map(canonicalJson)).size).toBe(portable.length);
        legal.forEach((action, i) => {
          expect(findLegalAction(portable[i]!, legal, state).actionId).toBe(
            action.actionId,
          );
        });
        const chosen = await (
          seat === randomSeat ? random : rules
        ).chooseAction(observe(state, seat, undefined, legal));
        const next = applyAction(
          state,
          toGameAction(chosen, state.revision),
        ).state;

        const result = history.export(state);
        history.record(state, chosen, next);
        if (result.ok) {
          exported++;
          const position = result.position;
          for (const viewer of ["p1", "p2"] as const) {
            expect(issuesOf(redactPosition(position, viewer))).toEqual([]);
          }
          const resumed = resumePosition(JSON.parse(JSON.stringify(position)));
          const imported = resumed.state;
          // A position carries no RNG state; share it so both sides draw alike.
          imported.rngState = state.rngState;
          const again = resumed.history.export(imported);
          expect(again.ok && samePosition(again.position, position)).toBe(true);
          const diff = diffActionSets(portable, portableLegalActions(imported));
          expect(diff).toEqual({ missing: [], unexpected: [] });
          const mirrored = findLegalAction(
            toPortableAction(chosen, state),
            getLegalActions(imported, seat),
            imported,
          );
          const importedNext = applyAction(
            imported,
            toGameAction(mirrored, imported.revision),
          ).state;
          resumed.history.record(imported, mirrored, importedNext);
          const after = resumed.history.export(importedNext);
          const expected = history.export(next);
          expect(after.ok).toBe(expected.ok);
          if (after.ok && expected.ok) {
            expect(samePosition(after.position, expected.position)).toBe(true);
          }
        }
        state = next;
        state.events = [];
        state.eventSequence = 0;
      }
      expect(exported).toBeGreaterThan(20);
    },
  );
});

describe("game records", () => {
  const zones = (state: GameState) =>
    (["p1", "p2"] as const).map((seat) => {
      const player = state.players[seat];
      return [
        player.hand,
        player.deck,
        player.life,
        player.trash,
        player.board,
      ].map((zone) => zone.map((card) => card.cardNumber));
    });

  it("records the browser parity game and replays it to the same end", () => {
    const game = {
      p1: starter(parityFixture.decks.p1),
      p2: starter(parityFixture.decks.p2),
      seed: parityFixture.seed,
      actionIds: parityFixture.actions,
    };
    const { record, state, unrecordedRandomness } = exportGameRecord(game);
    expect(unrecordedRandomness).toEqual([]);
    expect(record.result).toEqual({
      winner: parityFixture.final.winner,
      reason: parityFixture.final.resultReason,
    });
    const json = JSON.parse(JSON.stringify(record)) as GameRecord;
    expect(parseGameRecord(json)).toEqual(record);
    // The format alone, without this engine's seed, is enough.
    delete json.extensions;
    const replay = replayGameRecord(json);
    expect(zones(replay.state)).toEqual(zones(state));
    expect(replay.state.turn).toBe(state.turn);
    expect(replay.state.winner).toBe(state.winner);
  });

  it("replays a Leader that starts with a Stage in play", async () => {
    const rules = new GenericRulesAgent();
    const p1 = resolveDeck(defaultDeckId("OP13-079"));
    const p2 = starter(parityFixture.decks.p2);
    let state = createGame({ gameId: "stage", p1, p2, seed: "opening-stage" });
    const actionIds: string[] = [];
    while (!state.winner && actionIds.length < 400) {
      const legal = getLegalActions(state, state.activePlayer);
      const chosen = await rules.chooseAction(
        observe(state, state.activePlayer, undefined, legal),
      );
      actionIds.push(chosen.actionId);
      state = applyAction(state, toGameAction(chosen, state.revision)).state;
    }
    const { record } = exportGameRecord({
      p1,
      p2,
      seed: "opening-stage",
      actionIds,
    });
    expect(record.shuffles.p1[0]).toHaveLength(49);
    const replay = replayGameRecord(record);
    expect(zones(replay.state)).toEqual(zones(state));
  });

  it("refuses a mulligan shuffle that is not the hand and deck", () => {
    const actionIds = ["r0:mulligan:mulligan", "r1:mulligan:keep"];
    const { record } = exportGameRecord({
      p1: starter(parityFixture.decks.p1),
      p2: starter(parityFixture.decks.p2),
      seed: parityFixture.seed,
      actionIds,
    });
    const broken = structuredClone(record);
    broken.shuffles.p1[1] = broken.shuffles.p1[1]!.slice(1);
    expect(() => replayGameRecord(broken)).toThrow(/SHUFFLE_MISMATCH/);
  });

  it("refuses a record whose shuffle names cards the deck lacks", () => {
    const { record } = exportGameRecord({
      p1: starter(parityFixture.decks.p1),
      p2: starter(parityFixture.decks.p2),
      seed: parityFixture.seed,
      actionIds: parityFixture.actions.slice(0, 4),
    });
    const broken = structuredClone(record);
    broken.shuffles.p1[0]![0] = "p2-card-1";
    expect(() => parseGameRecord(broken)).toThrow(/not one of p1's deck cards/);
  });
});

describe("conformance cases", () => {
  it("a case made from this engine passes against it and catches a change", () => {
    let state = createGame({
      gameId: "case",
      p1: starter(parityFixture.decks.p1),
      p2: starter(parityFixture.decks.p2),
      seed: parityFixture.seed,
    });
    for (const actionId of parityFixture.actions.slice(0, 12)) {
      const offered = getLegalActions(state, state.activePlayer).find(
        (action) => action.actionId === actionId,
      )!;
      state = applyAction(state, toGameAction(offered, state.revision)).state;
    }
    expect(exportPosition(state).ok).toBe(true);
    const action = portableLegalActions(state)[0]!;
    const testCase = createConformanceCase("parity/after-12", state, {
      action,
    });
    expect(
      conforms(checkConformanceCase(JSON.parse(JSON.stringify(testCase)))),
    ).toBe(true);

    const fewer = parseConformanceCase({
      ...testCase,
      legalActions: testCase.legalActions!.slice(1),
    });
    const result = checkConformanceCase(fewer);
    expect(result.legalActions!.unexpected).toEqual([
      testCase.legalActions![0],
    ]);
    expect(conforms(result)).toBe(false);
  });
});

describe("pending positions", () => {
  // Buster Call asks one choice after another, each mid-effect.
  function busterCall(): Game {
    const built = scenario()
      .decks("ST21-001#20", "OP12-020#11")
      .seed("state-format-pending")
      .atTurn(11, { active: "p1" })
      .bareTable()
      .withLeader("p1", "OP18-079")
      .withHand("p1", [instance("buster", "OP18-117")])
      .withLife("p1", [
        instance("life-0", "OP08-099"),
        instance("life-1", "OP08-099"),
      ])
      .withBoard("p1", [character("mine", "OP18-102")])
      .withDeckTop("p1", [
        instance("onigumo", "OP18-098"),
        instance("strawberry", "OP18-104"),
        instance("filler", "OP08-099"),
      ])
      .withTrash("p1", [instance("momonga", "OP18-111")])
      .withBoard("p2", [character("theirs", "OP18-113")])
      .build();
    return new Game({
      ...built.state,
      recordedShuffles: {
        orders: { p1: [], p2: [] },
        dealt: { p1: [], p2: [] },
      },
    });
  }

  function follow(game: Game, history: PositionHistory, actionId: string) {
    const before = game.state;
    const action = game
      .legalActions()
      .find((offered) => offered.actionId.endsWith(actionId))!;
    game.submit(action);
    history.record(before, action, game.state);
  }

  function midEffect() {
    const game = busterCall();
    const history = new PositionHistory();
    const start = exportPosition(game.state);
    follow(game, history, ":mechanic-event:buster");
    follow(game, history, ":effect:apply");
    follow(game, history, ":effect:onigumo");
    return { game, history, start };
  }

  it("exports as the settled position and the actions since", () => {
    const { game, history, start } = midEffect();
    expect(exportPosition(game.state).ok).toBe(false);
    const result = history.export(game.state);
    if (!result.ok || !start.ok) throw new Error("not exported");
    const pending = result.position.pending!;
    expect(samePosition(pending.from!, start.position)).toBe(true);
    expect(pending.actions).toEqual([
      { player: "p1", action: { type: "activate", card: "buster" } },
      {
        player: "p1",
        action: {
          type: "choose",
          option: { kind: "confirm", choice: "apply" },
        },
      },
      {
        player: "p1",
        action: { type: "choose", option: { kind: "card", card: "onigumo" } },
      },
    ]);
    expect(pending.shuffles).toBeUndefined();
    // The board shows the cost paid and Onigumo already chosen.
    expect(result.position.players.p1.life).toEqual([]);
    expect(issuesOf(result.position)).toEqual([]);
  });

  it("resumes to the same choices and carries on through the rest of the effect", () => {
    const { game, history } = midEffect();
    const result = history.export(game.state);
    if (!result.ok) throw new Error(result.reasons.join(", "));
    const resumed = resumePosition(JSON.parse(JSON.stringify(result.position)));
    expect(
      diffActionSets(
        portableLegalActions(game.state),
        portableLegalActions(resumed.state),
      ),
    ).toEqual({ missing: [], unexpected: [] });

    const testCase = createConformanceCase("pending/buster-call", game.state, {
      history,
      action: {
        type: "choose",
        option: { kind: "card", card: "strawberry" },
      },
    });
    expect(testCase.after!.position.pending!.actions).toHaveLength(4);
    expect(
      conforms(checkConformanceCase(JSON.parse(JSON.stringify(testCase)))),
    ).toBe(true);
  });

  it("keeps the replay out of a redacted view", () => {
    const { game, history } = midEffect();
    const result = history.export(game.state);
    if (!result.ok) throw new Error(result.reasons.join(", "));
    const view = redactPosition(result.position, "p2");
    expect(view.pending).toEqual({});
    expect(issuesOf(view)).toEqual([]);
    expect(() => importPosition(view)).toThrow(/redacted/);
    expect(
      issuesOf({
        ...result.position,
        pending: { from: result.position.pending!.from },
      }),
    ).toContain("pending: a full view needs from and actions");
  });

  it("refuses a board its replay does not reach", () => {
    const { game, history } = midEffect();
    const result = history.export(game.state);
    if (!result.ok) throw new Error(result.reasons.join(", "));
    const pending = result.position.pending!;
    const p1 = result.position.players.p1;
    expect(() =>
      importPosition({
        ...result.position,
        players: {
          ...result.position.players,
          p1: {
            ...p1,
            trash: p1.trash.slice(1),
            hand: [...p1.hand, p1.trash[0]!],
          },
        },
      }),
    ).toThrow(/not the one its replay reaches/);
    // A shuffle the replay never makes.
    const deck = result.position.players.p1.deck.map((card) => card.id);
    expect(() =>
      importPosition({
        ...result.position,
        pending: { ...pending, shuffles: { p1: [deck], p2: [] } },
      }),
    ).toThrow(/not the one its replay reaches/);
  });

  it("exports mid-effect only the state the history last recorded", () => {
    const { game, history } = midEffect();
    const copy = structuredClone(game.state);
    const result = history.export(copy);
    expect(result.ok).toBe(false);
  });
});
