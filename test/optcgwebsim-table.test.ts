/**
 * Representation, codec, action-translation, and session tests for the
 * optcgwebsim.com adapter (`tools/optcgwebsim/`).
 *
 * Every representation invariant is asserted both on `tableSnapshot(...)` and
 * on the resulting `importPosition(snapshot).state` / `observe(state, seat)`.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  currentPower,
  donPowerApplies,
  effectiveCost,
  hasKeyword,
  observe,
} from "@one-piece-sim/engine-core";
import { deckManifests } from "@one-piece-sim/decks";
import { Decider } from "../tools/table-bridge/decide.js";
import type { Decision } from "../tools/table-bridge/decide-core.js";
import { importPosition } from "../tools/table-bridge/position.js";
import {
  decodeSocketIoMsg,
  emptyTurnHistory,
  encodeSocketIoMsg,
  openDecision,
  updateTurnHistory,
  type WebSimCardView,
  type WebSimMods,
  type WebSimPlayerView,
  type WebSimSeat,
  type WebSimStateMessage,
  type WebSimView,
} from "../tools/optcgwebsim/protocol.js";
import {
  cardCostLookup,
  fallbackAction,
  parseDeckText,
  tableSnapshot,
  webSimAction,
  type WebSimMatch,
} from "../tools/optcgwebsim/table.js";
import { WebSimSession } from "../tools/optcgwebsim/session.js";

const modelPath = join(process.cwd(), "packages/web/src/scorer-model.json");

const LUFFY = "(Red) Monkey.D.Luffy - Starter Deck 31";
const ZORO = "(Green) Roronoa Zoro - Starter Deck 32";

function deckList(deckId: string): string[] {
  return Object.entries(deckManifests[deckId]!.cards).flatMap(
    ([card, copies]) => Array<string>(copies).fill(card),
  );
}

function zeroMods(overrides: Partial<WebSimMods> = {}): WebSimMods {
  return {
    powerTurn: 0,
    powerBattle: 0,
    powerToOwnersStart: 0,
    powerToOwnersEnd: 0,
    powerToOppEnd: 0,
    basePower: 0,
    basePowerToStart: 0,
    basePowerToOppEnd: 0,
    cost: 0,
    costToOppEnd: 0,
    ...overrides,
  };
}

function cardView(
  uid: number,
  cardId: string | null,
  overrides: Partial<WebSimCardView> = {},
): WebSimCardView {
  return {
    uid,
    cardId,
    rested: false,
    faceUp: true,
    summonSick: false,
    attachedDon: 0,
    mods: zeroMods(),
    flags: {},
    granted: [],
    usedActions: [false],
    silenced: false,
    ...overrides,
  };
}

function playerView(
  name: string,
  leaderUid: number,
  leaderCode: string,
  overrides: Partial<WebSimPlayerView> = {},
): WebSimPlayerView {
  return {
    name,
    leader: cardView(leaderUid, leaderCode),
    characters: [],
    stage: null,
    life: [],
    deckCount: 40,
    trash: [],
    hand: [],
    handCount: 0,
    donDeck: 5,
    don: [],
    limboCount: 0,
    ...overrides,
  };
}

function makeView(overrides: Partial<WebSimView> = {}): WebSimView {
  const p0 = playerView("P1", 1, deckManifests[LUFFY]!.leader, {
    life: [
      cardView(101, null, { faceUp: false }),
      cardView(102, null, { faceUp: false }),
      cardView(103, null, { faceUp: false }),
    ],
    don: [
      { uid: 901, rested: false },
      { uid: 902, rested: false },
      { uid: 903, rested: false },
    ],
  });
  const p1 = playerView("P2", 2, deckManifests[ZORO]!.leader, {
    life: [
      cardView(201, null, { faceUp: false }),
      cardView(202, null, { faceUp: false }),
      cardView(203, null, { faceUp: false }),
    ],
    don: [
      { uid: 911, rested: false },
      { uid: 912, rested: false },
    ],
  });
  return {
    viewer: 0,
    players: [p0, p1],
    turn: {
      goesFirst: 0,
      player: 0,
      round: 2,
      playerTurn: 3,
      pipeline: null,
    },
    phase: "main",
    prompt: null,
    battle: null,
    view: null,
    pendingEffects: [],
    winner: null,
    ...overrides,
  };
}

function makeMatch(seat: WebSimSeat = 0): WebSimMatch {
  return {
    seat,
    deckLists: {
      0: deckList(LUFFY),
      1: deckList(ZORO),
    },
  };
}

function makeState(
  view: WebSimView,
  overrides: Partial<Omit<WebSimStateMessage, "t" | "view">> = {},
): WebSimStateMessage {
  return {
    t: "state",
    seq: 1,
    view,
    ...overrides,
  };
}

describe("Socket.IO v4 codec", () => {
  it("decodes msg event frames and ignores Engine.IO control packets", () => {
    const payload = { t: "gameOver", winner: 0 as const, reason: "concede" };
    const encoded = encodeSocketIoMsg(payload);
    expect(encoded).toBe(`42["msg",${JSON.stringify(payload)}]`);
    expect(decodeSocketIoMsg(encoded)).toEqual(payload);
    expect(decodeSocketIoMsg(`4212["msg",${JSON.stringify(payload)}]`)).toEqual(
      payload,
    );
    expect(
      decodeSocketIoMsg(`42/game,["msg",${JSON.stringify(payload)}]`),
    ).toEqual(payload);
    expect(decodeSocketIoMsg("2")).toBeUndefined();
    expect(decodeSocketIoMsg("3")).toBeUndefined();
    expect(decodeSocketIoMsg('0{"sid":"abc"}')).toBeUndefined();
    expect(decodeSocketIoMsg("40")).toBeUndefined();
    expect(decodeSocketIoMsg('42["other",{"t":"foo"}]')).toBeUndefined();
    expect(decodeSocketIoMsg('42["msg",{"noType":true}]')).toBeUndefined();
    expect(decodeSocketIoMsg("42[broken")).toBeUndefined();
  });
});

describe("turn and first-player mapping", () => {
  it("uses turn.playerTurn (not turn.round) and preserves goesFirst", () => {
    const view = makeView({
      turn: {
        goesFirst: 1,
        player: 1,
        round: 2,
        playerTurn: 3,
        pipeline: null,
      },
      viewer: 1,
    });
    const snap = tableSnapshot(makeState(view), makeMatch(1));
    expect(snap.turn).toBe(3);
    expect(snap.turnPlayer).toBe("p2");
    expect(snap.first).toBe("p2");

    const { state } = importPosition(snap);
    expect(state.turn).toBe(3);
    expect(state.turnPlayerId).toBe("p2");
  });

  it("prevents attacks on turn 1 and allows them on turn 3", () => {
    const t1View = makeView({
      turn: {
        goesFirst: 0,
        player: 0,
        round: 1,
        playerTurn: 1,
        pipeline: null,
      },
    });
    const t1State = importPosition(
      tableSnapshot(makeState(t1View), makeMatch()),
    ).state;
    expect(
      observe(t1State, "p1").legalActions.some((a) => a.type === "attack"),
    ).toBe(false);

    const t3View = makeView({
      turn: {
        goesFirst: 0,
        player: 0,
        round: 2,
        playerTurn: 3,
        pipeline: null,
      },
    });
    const t3State = importPosition(
      tableSnapshot(makeState(t3View), makeMatch()),
    ).state;
    expect(
      observe(t3State, "p1").legalActions.some((a) => a.type === "attack"),
    ).toBe(true);
  });
});

describe("DON!! accounting", () => {
  it("keeps active, rested, and attached DON!! distinct without double-counting", () => {
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          leader: cardView(1, deckManifests[LUFFY]!.leader, { attachedDon: 1 }),
          characters: [cardView(10, "ST31-003", { attachedDon: 2 })],
          don: [
            { uid: 901, rested: false },
            { uid: 902, rested: false },
            { uid: 903, rested: true },
          ],
          life: [cardView(101, null, { faceUp: false })],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          don: [
            { uid: 911, rested: false },
            { uid: 912, rested: true },
          ],
          life: [cardView(201, null, { faceUp: false })],
        }),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch());
    expect(snap.players.p1.don).toEqual({ active: 2, rested: 1 });
    expect(snap.players.p1.leader.don).toBe(1);
    expect(snap.players.p1.characters[0]?.don).toBe(2);
    expect(snap.players.p2.don).toEqual({ active: 1, rested: 1 });

    const { state } = importPosition(snap);
    expect(state.players.p1.activeDon).toHaveLength(2);
    expect(state.players.p1.restedDon).toHaveLength(1);
    expect(state.players.p1.leaderAttachedDon).toHaveLength(1);
    expect(state.players.p1.board[0]?.attachedDon).toHaveLength(2);
  });

  it("imports mulligan and turn 1 seat 2 DON!! without invariant errors", () => {
    const mullView = makeView({
      phase: "setup",
      prompt: { kind: "mulligan", player: 0 },
      turn: {
        goesFirst: 0,
        player: 0,
        round: 1,
        playerTurn: 1,
        pipeline: null,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          hand: [
            cardView(11, "ST31-003"),
            cardView(12, "ST31-002"),
            cardView(13, "OP01-016"),
            cardView(14, "OP11-003"),
            cardView(15, "P-101"),
          ],
          handCount: 5,
          life: [],
          don: [],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          handCount: 5,
          life: [],
          don: [],
        }),
      ],
    });
    const mullSnap = tableSnapshot(makeState(mullView), makeMatch());
    expect(mullSnap.step.kind).toBe("mulligan");
    expect(() => importPosition(mullSnap)).not.toThrow();

    const t1p2View = makeView({
      turn: {
        goesFirst: 0,
        player: 0,
        round: 1,
        playerTurn: 1,
        pipeline: null,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          don: [{ uid: 901, rested: false }],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          don: [],
        }),
      ],
    });
    expect(() =>
      importPosition(tableSnapshot(makeState(t1p2View), makeMatch())),
    ).not.toThrow();
  });
});

describe("life ordering and face-up Life", () => {
  it("converts bottom-first wire life to 0-based top-first faceUpLife", () => {
    // Wire life is bottom-first: index 0 = bottom, index 2 = top.
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          life: [
            cardView(101, "OP01-016", { faceUp: true }),
            cardView(102, null, { faceUp: false }),
            cardView(103, "ST31-003", { faceUp: true }),
          ],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch());
    expect(snap.players.p1.faceUpLife).toEqual([
      { index: 2, card: { id: "101", cardNumber: "OP01-016" } },
      { index: 0, card: { id: "103", cardNumber: "ST31-003" } },
    ]);

    const { state } = importPosition(snap);
    expect(state.players.p1.life[0]?.cardNumber).toBe("ST31-003");
    expect(state.players.p1.life[0]?.faceUp).toBe(true);
    expect(state.players.p1.life[2]?.cardNumber).toBe("OP01-016");
    expect(state.players.p1.life[2]?.faceUp).toBe(true);
  });
});

describe("trigger card deduplication", () => {
  it("moves lifeUid out of hand into step.card and avoids duplicate instances", () => {
    const view = makeView({
      viewer: 1,
      turn: {
        goesFirst: 0,
        player: 0,
        round: 2,
        playerTurn: 3,
        pipeline: null,
      },
      prompt: { kind: "trigger", player: 1, lifeUid: 55 },
      battle: {
        attacker: 1,
        defender: 2,
        attackingPlayer: 0,
        counterPower: 0,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          leader: cardView(1, deckManifests[LUFFY]!.leader, { rested: true }),
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          hand: [cardView(55, "OP13-021"), cardView(56, "ST32-001")],
          handCount: 2,
        }),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch(1));
    expect(snap.step.kind).toBe("trigger");
    if (snap.step.kind === "trigger") {
      expect(snap.step.card).toEqual({ id: "55", cardNumber: "OP13-021" });
    }
    expect(snap.players.p2.hand).toEqual([
      { id: "56", cardNumber: "ST32-001" },
    ]);

    const { state, simIds } = importPosition(snap);
    expect(state.phase).toBe("trigger");
    expect(state.pendingTrigger?.card.cardNumber).toBe("OP13-021");
    expect(state.players.p2.hand).toHaveLength(1);
    expect(state.players.p2.hand[0]?.cardNumber).toBe("ST32-001");
    const matchingSimIds = [...simIds.values()].filter((id) => id === "55");
    expect(matchingSimIds).toHaveLength(1);
  });
});

describe("power, base power deltas, modifier expiries, and server live power", () => {
  it("maps every modifier bucket to its exact expiresAtTurn", () => {
    const view = makeView({
      turn: {
        goesFirst: 0,
        player: 0,
        round: 2,
        playerTurn: 3,
        pipeline: null,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          characters: [
            cardView(10, "ST31-003", {
              mods: zeroMods({
                powerTurn: 1000,
                powerBattle: 2000,
                powerToOwnersEnd: 3000,
                powerToOppEnd: 4000,
                powerToOwnersStart: 5000,
              }),
            }),
          ],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          characters: [
            cardView(20, "ST32-001", {
              mods: zeroMods({
                powerToOwnersEnd: 1000,
                powerToOppEnd: 2000,
                powerToOwnersStart: 3000,
              }),
            }),
          ],
        }),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch());
    expect(snap.players.p1.characters[0]?.powerModifiers).toEqual([
      { amount: 1000, expiresAtTurn: 3 },
      { amount: 2000, expiresAtTurn: 3, battleScoped: true },
      { amount: 3000, expiresAtTurn: 3 },
      { amount: 4000, expiresAtTurn: 4 },
      { amount: 5000, expiresAtTurn: 4 },
    ]);
    // On p1's turn, p2's own end-of-turn is turn 4 while opp's end-of-turn is turn 3.
    expect(snap.players.p2.characters[0]?.powerModifiers).toEqual([
      { amount: 1000, expiresAtTurn: 4 },
      { amount: 2000, expiresAtTurn: 3 },
      { amount: 3000, expiresAtTurn: 3 },
    ]);
  });

  it("converts basePower deltas into absolute basePowerOverrides", () => {
    // ST31-002 has printed power 6000; delta -6000 -> override 0.
    // ST21-001 Leader has printed power 5000; delta -5000 -> override 0.
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          leader: cardView(1, deckManifests[LUFFY]!.leader, {
            attachedDon: 1,
            mods: zeroMods({ basePower: -5000 }),
          }),
          characters: [
            cardView(10, "ST31-002", {
              mods: zeroMods({
                basePowerToOppEnd: -6000,
                powerTurn: 2000,
              }),
            }),
          ],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch());
    expect(snap.players.p1.leader.basePowerOverrides).toEqual([
      { value: 0, expiresAtTurn: 3 },
    ]);
    expect(snap.players.p1.characters[0]?.basePowerOverrides).toEqual([
      { value: 0, expiresAtTurn: 4 },
    ]);

    const { state, simIds } = importPosition(snap);
    const leaderPower = currentPower(
      state,
      "p1",
      "p1-leader",
      donPowerApplies(state, "p1"),
    );
    expect(leaderPower).toBe(1000); // 0 base + 1 attached DON
    const charEngineId = [...simIds.entries()].find(([, s]) => s === "10")![0];
    expect(currentPower(state, "p1", charEngineId, true)).toBe(2000);
  });

  it("carries residual passive aura from server card.power without double-counting", () => {
    // ST31-003 printed power 3000 + 2 attached DON (2000) + powerTurn (1000) + aura (1000) = 7000
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          characters: [
            cardView(10, "ST31-003", {
              attachedDon: 2,
              mods: zeroMods({ powerTurn: 1000 }),
              power: 7000,
            }),
          ],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    const { state, simIds } = importPosition(
      tableSnapshot(makeState(view), makeMatch()),
    );
    const charEngineId = [...simIds.entries()].find(([, s]) => s === "10")![0];
    expect(currentPower(state, "p1", charEngineId, true)).toBe(7000);
  });
});

describe("cost modifiers and live cost", () => {
  it("applies cost modifiers and server live cost in effectiveCost", () => {
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          characters: [
            cardView(10, "ST31-002", {
              // printed cost 5, mods.cost = -2 -> 3
              mods: zeroMods({ cost: -2 }),
            }),
            cardView(11, "ST31-004", {
              // printed cost 7, live server cost 4 (aura/override)
              mods: zeroMods({ costToOppEnd: -1 }),
              cost: 4,
            }),
          ],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch());
    expect(snap.players.p1.characters[0]?.costModifiers).toEqual([
      { amount: -2, expiresAtTurn: 3 },
    ]);
    expect(snap.players.p1.characters[1]?.costModifiers).toEqual([
      { amount: -1, expiresAtTurn: 4 },
    ]);

    const { state, simIds } = importPosition(snap);
    const id10 = [...simIds.entries()].find(([, s]) => s === "10")![0];
    const id11 = [...simIds.entries()].find(([, s]) => s === "11")![0];
    const card10 = state.players.p1.board.find((c) => c.instanceId === id10)!;
    const card11 = state.players.p1.board.find((c) => c.instanceId === id11)!;
    expect(effectiveCost(state, "p1", card10)).toBe(3);
    expect(effectiveCost(state, "p1", card11)).toBe(4);
  });
});

describe("keywords, flags, negation, activations, and deckTop", () => {
  it("maps card.flags and ignores card.granted as keyword names", () => {
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          leader: cardView(1, deckManifests[LUFFY]!.leader, {
            usedActions: [true],
            flags: { noOnPlayToTurnEnd: true, cantAttack: true },
          }),
          characters: [
            cardView(10, "ST31-003", {
              summonSick: true,
              silenced: true,
              skipNextActive: true,
              granted: [{ ability: "Blocker", survivesRefresh: false }],
              flags: {
                rush: true,
                rushCharacters: true,
                blockerToOppEnd: true,
                doubleAttack: true,
                banish: true,
                unblockable: true,
                cantRest: true,
                loseBlocker: true,
                canAttackActive: true,
              },
            }),
            cardView(11, "ST31-002", {
              // Granted holds an ability object that looks like "Rush", but
              // without flags.rush it must not receive Rush.
              granted: [{ ability: "Rush", survivesRefresh: false }],
              flags: {},
            }),
          ],
          deckTop: cardView(77, "OP01-016"),
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch());
    expect(snap.players.p1.onPlayNegated).toBe(true);
    expect(snap.players.p1.leader.activatedThisTurn).toBe(true);
    expect(snap.players.p1.leader.cannotAttack).toBe(true);
    expect(snap.players.p1.knownDeckTop).toEqual({
      id: "77",
      cardNumber: "OP01-016",
    });

    const c10 = snap.players.p1.characters[0]!;
    expect(c10.keywords).toEqual(
      expect.arrayContaining([
        "Rush",
        "Rush: Character",
        "Blocker",
        "Double Attack",
        "Banish",
        "Unblockable",
      ]),
    );
    expect(c10.keywordExpiries).toEqual({ Blocker: 4 });
    expect(c10.playedThisTurn).toBe(true);
    expect(c10.effectsNegated).toBe(true);
    expect(c10.cannotRefresh).toBe(true);
    expect(c10.cannotRestUntilTurn).toBe(3);
    expect(c10.cannotBlock).toBe(true);
    expect(c10.attacksActive).toBe(true);

    const c11 = snap.players.p1.characters[1]!;
    expect(c11.keywords).toBeUndefined();

    const { state, simIds } = importPosition(snap);
    const id10 = [...simIds.entries()].find(([, s]) => s === "10")![0];
    expect(hasKeyword(state, "p1", id10, "Rush")).toBe(true);
    expect(hasKeyword(state, "p1", id10, "Double Attack")).toBe(true);
    expect(hasKeyword(state, "p1", id10, "Banish")).toBe(true);
    expect(state.players.p1.deck[0]?.cardNumber).toBe("OP01-016");
    expect(state.players.p1.onPlayNegatedUntilTurn).toBe(3);
  });
});

describe("battle representation", () => {
  it("tracks redirected blocker target, attackPower, and counterPower without double-counting powerBattle", () => {
    const view = makeView({
      viewer: 1,
      prompt: { kind: "counter", player: 1 },
      battle: {
        attacker: 1,
        defender: 20, // Redirected to Blocker uid 20
        originalTarget: 2,
        attackingPlayer: 0,
        counterPower: 1000,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          leader: cardView(1, deckManifests[LUFFY]!.leader, {
            rested: true,
            attachedDon: 2,
            mods: zeroMods({ powerTurn: 1000 }),
          }),
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          characters: [
            cardView(20, "ST32-002", {
              // printed 6000 + powerBattle 2000 (from Counter Event) = 8000
              rested: true,
              mods: zeroMods({ powerBattle: 2000 }),
              power: 8000,
              flags: { blocker: true },
            }),
          ],
          hand: [cardView(60, "ST32-001")],
          handCount: 1,
        }),
      ],
    });
    const snap = tableSnapshot(makeState(view), makeMatch(1));
    expect(snap.step).toEqual({
      kind: "counter",
      attacker: "1",
      target: "20",
      attackPower: 8000, // 5000 + 2000 DON + 1000 powerTurn
      counterPower: 1000,
    });

    const { state } = importPosition(snap);
    expect(state.activeAttack?.counterPower).toBe(1000);
    expect(state.activeAttack?.battleAttackBonus).toBe(0);
    expect(
      currentPower(state, "p2", state.activeAttack!.targetInstanceId, false),
    ).toBe(8000);
  });
});

describe("turn history tracker", () => {
  it("tracks characterKOd, hand discards, and Event activations and resets on turn change", () => {
    const viewT3 = makeView({
      turn: {
        goesFirst: 0,
        player: 0,
        round: 2,
        playerTurn: 3,
        pipeline: null,
      },
    });
    let history = emptyTurnHistory();
    history = updateTurnHistory(
      history,
      viewT3,
      [
        { type: "characterKOd", player: 1, uid: 20, cardId: "ST32-001" },
        {
          type: "cardTrashed",
          player: 0,
          uid: 10,
          cardId: "ST31-003",
          from: "hand",
        },
        {
          type: "cardTrashed",
          player: 1,
          uid: 21,
          cardId: "ST32-001",
          from: "deck",
        },
        {
          type: "abilityActivated",
          player: 0,
          uid: 30,
          cardId: "OP13-021",
          timing: "Main",
        },
      ],
      cardCostLookup,
    );
    expect(history.sides[1].characterKoedThisTurn).toBe(true);
    expect(history.sides[0].handTrashedThisTurn).toBe(true);
    expect(history.sides[1].handTrashedThisTurn).toBe(false);
    expect(history.sides[0].maxEventCostThisTurn).toBe(1);

    const { state } = importPosition(
      tableSnapshot(makeState(viewT3), makeMatch(), { history }),
    );
    expect(state.characterKoedOnTurn?.p2).toBe(3);
    expect(state.handTrashedByEffectOnTurn?.p1).toBe(3);
    expect(state.eventsActivatedOnTurn?.p1).toBe(1);

    const viewT4 = makeView({
      turn: {
        goesFirst: 0,
        player: 1,
        round: 2,
        playerTurn: 4,
        pipeline: null,
      },
    });
    const reset = updateTurnHistory(history, viewT4, [], cardCostLookup);
    expect(reset.turn).toBe(4);
    expect(reset.sides[0].handTrashedThisTurn).toBe(false);
    expect(reset.sides[1].characterKoedThisTurn).toBe(false);
    expect(reset.sides[0].maxEventCostThisTurn).toBe(0);
  });
});

describe("server legal offers and action translation", () => {
  it("translates Event [Main] from hand to playCard and board activations to activateMain", () => {
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          characters: [cardView(10, "ST31-003")],
          hand: [cardView(30, "OP13-021"), cardView(31, "ST31-002")],
          handCount: 2,
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          characters: [cardView(20, "ST32-001", { rested: false })],
        }),
      ],
    });
    const state = makeState(view, {
      legal: [
        { type: "playCard", player: 0, uid: 30 },
        { type: "playCard", player: 0, uid: 31 },
        { type: "activateMain", player: 0, uid: 10, actionIdx: 2 },
        { type: "declareAttack", player: 0, attacker: 1, target: 20 },
        { type: "endTurn", player: 0 },
      ],
    });
    const match = makeMatch(0);
    const snap = tableSnapshot(state, match);
    expect(snap.legal).toEqual({
      playableHand: ["30", "31"],
      attacks: { "1": ["20"] },
      activations: { "10": [{ index: 2 }] },
    });
    expect(snap.players.p1.leader.attacksActive).toBe(true);

    const decision = openDecision(view, 0)!;
    expect(
      webSimAction({ kind: "activate", card: "30" }, state, match, decision),
    ).toEqual({ type: "playCard", player: 0, uid: 30 });
    expect(
      webSimAction({ kind: "activate", card: "10" }, state, match, decision),
    ).toEqual({ type: "activateMain", player: 0, uid: 10, actionIdx: 2 });
    expect(
      webSimAction(
        { kind: "attack", attacker: "1", target: "20" },
        state,
        match,
        decision,
      ),
    ).toEqual({ type: "declareAttack", player: 0, attacker: 1, target: 20 });
  });

  it("handles block legal offers and marks unlisted own characters cannotBlock", () => {
    const view = makeView({
      viewer: 1,
      prompt: { kind: "block", player: 1 },
      battle: {
        attacker: 1,
        defender: 2,
        attackingPlayer: 0,
        counterPower: 0,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          leader: cardView(1, deckManifests[LUFFY]!.leader, { rested: true }),
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          characters: [
            cardView(20, "ST32-001"),
            cardView(21, "ST32-002", { flags: { blocker: true } }),
          ],
        }),
      ],
    });
    const state = makeState(view, {
      legal: [
        { type: "block", player: 1, blocker: null },
        { type: "block", player: 1, blocker: 21 },
      ],
    });
    const snap = tableSnapshot(state, makeMatch(1));
    expect(snap.legal).toEqual({ blockers: ["21"] });
    expect(snap.players.p2.characters[0]?.cannotBlock).toBe(true);
    expect(snap.players.p2.characters[1]?.cannotBlock).toBeUndefined();
  });
});

describe("all prompt kinds and edge cases", () => {
  it("resolves top/bottom chooseOption polarity regardless of label order", () => {
    const cases: { labels: string[]; topIdx: number; bottomIdx: number }[] = [
      { labels: ["To bottom", "To top"], topIdx: 1, bottomIdx: 0 },
      { labels: ["Top", "Bottom"], topIdx: 0, bottomIdx: 1 },
      {
        labels: ["Choice.MoveToTop", "Choice.MoveToBottom"],
        topIdx: 0,
        bottomIdx: 1,
      },
    ];
    for (const c of cases) {
      const view = makeView({
        prompt: { kind: "chooseOption", player: 0, labels: c.labels },
      });
      const state = makeState(view);
      const match = makeMatch(0);
      const snap = tableSnapshot(state, match);
      expect(snap.step.kind).toBe("effect");
      if (snap.step.kind === "effect") {
        expect(snap.step.prompt).toBe("position");
      }
      const decision = openDecision(view, 0)!;
      expect(
        webSimAction(
          { kind: "choose", cards: [], position: "top" },
          state,
          match,
          decision,
        ),
      ).toEqual({
        type: "respondEffect",
        player: 0,
        response: { kind: "option", idx: c.topIdx },
      });
      expect(
        webSimAction(
          { kind: "choose", cards: [], position: "bottom" },
          state,
          match,
          decision,
        ),
      ).toEqual({
        type: "respondEffect",
        player: 0,
        response: { kind: "option", idx: c.bottomIdx },
      });
    }
  });

  it("handles selectTargets dedup, padding, clamping, and cancel", () => {
    const view = makeView({
      prompt: {
        kind: "selectTargets",
        player: 0,
        listIdx: 0,
        min: 2,
        max: 2,
        candidates: [10, 11, 12],
        cancelable: true,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          characters: [
            cardView(10, "ST31-002", { cost: 5 }),
            cardView(11, "OP01-016", { cost: 1 }),
            cardView(12, "ST31-003", { cost: 2 }),
          ],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    const state = makeState(view);
    const match = makeMatch(0);
    const decision = openDecision(view, 0)!;
    // Deduplicates 10, ignores invalid 999, pads with cheapest remaining (11).
    expect(
      webSimAction(
        { kind: "choose", cards: ["10", "10", "999"] },
        state,
        match,
        decision,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "targets", uids: [10, 11] },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: [], decline: true },
        state,
        match,
        decision,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "cancel" },
    });
  });

  it("handles confirmAction, arrangeView permutation, swapDeploy, orderPending, guessNumber, declareName", () => {
    const match = makeMatch(0);

    const confirmView = makeView({
      prompt: { kind: "confirmAction", player: 0, cancelable: true },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: [], modeIndex: 1 },
        makeState(confirmView),
        match,
        openDecision(confirmView, 0)!,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "cancel" },
    });

    const arrangeView = makeView({
      prompt: {
        kind: "arrangeView",
        player: 0,
        cards: [30, 31, 32],
        leftover: "deckBottom",
      },
      view: {
        owner: 0,
        viewer: 0,
        source: "deck",
        count: 3,
        cards: [
          cardView(30, "ST31-003"),
          cardView(31, "OP01-016"),
          cardView(32, "ST31-002"),
        ],
      },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: ["32", "32", "999"] },
        makeState(arrangeView),
        match,
        openDecision(arrangeView, 0)!,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "arrange", order: [32, 30, 31] },
    });

    const swapView = makeView({
      prompt: { kind: "swapDeploy", player: 0, incoming: 40 },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          characters: [cardView(10, "ST31-002"), cardView(11, "OP01-016")],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    expect(
      webSimAction(
        { kind: "choose", cards: ["11"] },
        makeState(swapView),
        match,
        openDecision(swapView, 0)!,
      ),
    ).toEqual({ type: "swapDeploy", player: 0, trashUid: 11 });
    expect(fallbackAction(openDecision(swapView, 0)!, swapView, 0)).toEqual({
      type: "swapDeploy",
      player: 0,
      trashUid: 11,
    });

    const orderView = makeView({
      prompt: { kind: "orderPending", player: 0, count: 2 },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: [], modeIndex: 5 },
        makeState(orderView),
        match,
        openDecision(orderView, 0)!,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "order", pendingIdx: 1 },
    });

    const guessView = makeView({
      prompt: { kind: "guessNumber", player: 0 },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: [], guess: 5 },
        makeState(guessView),
        match,
        openDecision(guessView, 0)!,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "guess", n: 5 },
    });

    const nameView = makeView({
      prompt: { kind: "declareName", player: 0 },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: [] },
        makeState(nameView),
        match,
        openDecision(nameView, 0)!,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "name", name: "Monkey.D.Luffy" },
    });
  });

  it("parses deck text into WebSimDeck", () => {
    const text = `1 ${deckManifests[LUFFY]!.leader}\n4 ST31-003\n2 OP13-021`;
    expect(parseDeckText(text)).toEqual({
      leader: deckManifests[LUFFY]!.leader,
      cards: [
        "ST31-003",
        "ST31-003",
        "ST31-003",
        "ST31-003",
        "OP13-021",
        "OP13-021",
      ],
    });
  });
});

describe("WebSimSession end-to-end", () => {
  it("auto-answers mechanical prompts and hands off play.replace into swapDeploy", async () => {
    const sent: unknown[] = [];
    let decideCalls = 0;
    const session = new WebSimSession({
      decider: {
        async decide(): Promise<Decision> {
          decideCalls++;
          return {
            move: { kind: "play", card: "50", replace: "12" },
            summary: "play 50 replacing 12",
            offered: [],
          };
        },
      },
      send: (frame) => {
        sent.push(decodeSocketIoMsg(frame));
      },
      mode: "auto",
      chooseGoFirst: () => false,
    });

    const flush = () => new Promise((r) => setTimeout(r, 5));
    session.received(
      encodeSocketIoMsg({ t: "roomJoined", code: "ROOM1", seat: 0 }),
    );
    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({
            phase: "setup",
            prompt: { kind: "chooseFirst", player: 0 },
          }),
          { seq: 1 },
        ),
      ),
    );
    await flush();
    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({ phase: "draw", prompt: { kind: "drawStep", player: 0 } }),
          { seq: 2 },
        ),
      ),
    );
    await flush();
    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({
            phase: "don",
            prompt: { kind: "donStep", player: 0, count: 2 },
          }),
          { seq: 3 },
        ),
      ),
    );
    await flush();
    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({
            players: [
              playerView("P1", 1, deckManifests[LUFFY]!.leader, {
                hand: [cardView(50, "ST31-003")],
                handCount: 1,
                characters: [
                  cardView(10, "ST31-003"),
                  cardView(11, "ST31-003"),
                  cardView(12, "OP01-016"),
                  cardView(13, "ST31-002"),
                  cardView(14, "ST31-002"),
                ],
              }),
              playerView("P2", 2, deckManifests[ZORO]!.leader),
            ],
          }),
          { seq: 4 },
        ),
      ),
    );
    await flush();
    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({
            prompt: { kind: "swapDeploy", player: 0, incoming: 50 },
            players: [
              playerView("P1", 1, deckManifests[LUFFY]!.leader, {
                characters: [
                  cardView(10, "ST31-003"),
                  cardView(11, "ST31-003"),
                  cardView(12, "OP01-016"),
                  cardView(13, "ST31-002"),
                  cardView(14, "ST31-002"),
                ],
              }),
              playerView("P2", 2, deckManifests[ZORO]!.leader),
            ],
          }),
          { seq: 5 },
        ),
      ),
    );
    await flush();
    session.received(
      encodeSocketIoMsg({ t: "gameOver", winner: 0, reason: "life" }),
    );
    const result = await session.done;
    expect(decideCalls).toBe(1);
    expect(result.winner).toBe(0);
    expect(sent).toEqual([
      {
        t: "action",
        action: { type: "chooseFirst", player: 0, goFirst: false },
      },
      { t: "action", action: { type: "drawForTurn", player: 0 } },
      { t: "action", action: { type: "donForTurn", player: 0 } },
      { t: "action", action: { type: "playCard", player: 0, uid: 50 } },
      { t: "action", action: { type: "swapDeploy", player: 0, trashUid: 12 } },
    ]);
  });

  it("retries after actionRejected and uses fallbackAction after 3 refusals", async () => {
    const sent: unknown[] = [];
    const seenWithheld: string[][] = [];
    const session = new WebSimSession({
      decider: {
        async decide(snap): Promise<Decision> {
          seenWithheld.push([...(snap.withheld ?? [])]);
          return {
            move: { kind: "attack", attacker: "1", target: "2" },
            summary: "attack-1-2",
            offered: [],
          };
        },
      },
      send: (frame) => {
        sent.push(decodeSocketIoMsg(frame));
      },
      mode: "auto",
      seat: 0,
    });

    session.received(encodeSocketIoMsg(makeState(makeView(), { seq: 1 })));
    await new Promise((r) => setTimeout(r, 10));
    for (let i = 0; i < 3; i++) {
      session.received(
        encodeSocketIoMsg({ t: "actionRejected", reason: "nope" }),
      );
      await new Promise((r) => setTimeout(r, 10));
    }
    session.received(
      encodeSocketIoMsg({ t: "gameOver", winner: 1, reason: "life" }),
    );
    const result = await session.done;
    expect(result.rejects).toBe(3);
    expect(result.fallbacks).toBe(1);
    expect(seenWithheld[1]).toContain("attack-1-2");
    expect(sent.at(-1)).toEqual({
      t: "action",
      action: { type: "endTurn", player: 0 },
    });
  });

  it("concedes immediately when an unknown card is encountered", async () => {
    const sent: unknown[] = [];
    const session = new WebSimSession({
      decider: {
        async decide(): Promise<Decision> {
          throw new Error("should not call decider");
        },
      },
      send: (frame) => {
        sent.push(decodeSocketIoMsg(frame));
      },
      mode: "auto",
      seat: 0,
      unknownCards: (codes) => codes.filter((c) => c === "ZZ99-999"),
    });
    const view = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader),
        playerView("P2", 2, "ZZ99-999"),
      ],
    });
    session.received(encodeSocketIoMsg(makeState(view, { seq: 1 })));
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toEqual([
      { t: "action", action: { type: "concede", player: 0 } },
    ]);
    session.received(
      encodeSocketIoMsg({ t: "gameOver", winner: 1, reason: "concede" }),
    );
    const result = await session.done;
    expect(result.unknown).toEqual(["ZZ99-999"]);
  });

  it("skips duplicate drawForTurn/donForTurn when the page auto-sends during grace period", async () => {
    const sent: unknown[] = [];
    const session = new WebSimSession({
      decider: {
        async decide(): Promise<Decision> {
          return {
            move: { kind: "end-turn" },
            summary: "end turn",
            offered: [],
          };
        },
      },
      send: (frame) => {
        sent.push(decodeSocketIoMsg(frame));
      },
      mode: "auto",
      seat: 0,
      autoStepGraceMs: 40,
    });

    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({ phase: "draw", prompt: { kind: "drawStep", player: 0 } }),
          { seq: 1 },
        ),
      ),
    );
    // Page's own Auto-Draw sends drawForTurn before grace period expires.
    session.sent(
      encodeSocketIoMsg({
        t: "action",
        action: { type: "drawForTurn", player: 0 },
      }),
    );
    await new Promise((r) => setTimeout(r, 60));
    expect(sent).toEqual([]);

    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({
            phase: "don",
            prompt: { kind: "donStep", player: 0, count: 2 },
          }),
          { seq: 2 },
        ),
      ),
    );
    // Page's own Auto-DON sends donForTurn before grace period expires.
    session.sent(
      encodeSocketIoMsg({
        t: "action",
        action: { type: "donForTurn", player: 0 },
      }),
    );
    await new Promise((r) => setTimeout(r, 60));
    expect(sent).toEqual([]);
  });

  it("sends drawForTurn/donForTurn after grace period if the page does not", async () => {
    const sent: unknown[] = [];
    const session = new WebSimSession({
      decider: {
        async decide(): Promise<Decision> {
          return {
            move: { kind: "end-turn" },
            summary: "end turn",
            offered: [],
          };
        },
      },
      send: (frame) => {
        sent.push(decodeSocketIoMsg(frame));
      },
      mode: "auto",
      seat: 0,
      autoStepGraceMs: 30,
    });

    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({ phase: "draw", prompt: { kind: "drawStep", player: 0 } }),
          { seq: 1 },
        ),
      ),
    );
    expect(sent).toEqual([]);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual([
      { t: "action", action: { type: "drawForTurn", player: 0 } },
    ]);

    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({
            phase: "don",
            prompt: { kind: "donStep", player: 0, count: 2 },
          }),
          { seq: 2 },
        ),
      ),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual([
      { t: "action", action: { type: "drawForTurn", player: 0 } },
      { t: "action", action: { type: "donForTurn", player: 0 } },
    ]);
  });

  it("ignores stale actionRejected on mechanical steps and mismatched seq without conceding", async () => {
    const sent: unknown[] = [];
    const session = new WebSimSession({
      decider: {
        async decide(): Promise<Decision> {
          return {
            move: { kind: "attach-don", target: "1" },
            summary: "attach-don-1",
            offered: [],
          };
        },
      },
      send: (frame) => {
        sent.push(decodeSocketIoMsg(frame));
      },
      mode: "auto",
      seat: 0,
    });

    session.received(
      encodeSocketIoMsg(
        makeState(
          makeView({
            phase: "don",
            prompt: { kind: "donStep", player: 0, count: 2 },
          }),
          { seq: 10 },
        ),
      ),
    );
    await new Promise((r) => setTimeout(r, 15));
    // Duplicate drawForTurn rejection lands while donStep is open on seq 10.
    session.received(
      encodeSocketIoMsg({
        t: "actionRejected",
        reason: "illegal action",
        seq: 10,
      }),
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(sent).toEqual([
      { t: "action", action: { type: "donForTurn", player: 0 } },
    ]);

    // Transition to main phase seq 11; a stale rejection tagged seq 10 must be ignored.
    session.received(encodeSocketIoMsg(makeState(makeView(), { seq: 11 })));
    await new Promise((r) => setTimeout(r, 15));
    session.received(
      encodeSocketIoMsg({
        t: "actionRejected",
        reason: "illegal action",
        seq: 10,
      }),
    );
    session.received(
      encodeSocketIoMsg({
        t: "actionRejected",
        reason: "no active game",
        seq: 11,
      }),
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(sent).toEqual([
      { t: "action", action: { type: "donForTurn", player: 0 } },
      {
        t: "action",
        action: { type: "attachDon", player: 0, target: 1, count: 1 },
      },
    ]);
  });

  it("parses object gameOver.winner ({ player, reason })", async () => {
    const session = new WebSimSession({
      decider: {
        async decide(): Promise<Decision> {
          return {
            move: { kind: "end-turn" },
            summary: "end turn",
            offered: [],
          };
        },
      },
      send: () => {},
      mode: "auto",
      seat: 0,
    });

    session.received(
      encodeSocketIoMsg({
        t: "gameOver",
        winner: { player: 1, reason: "concede" },
      }),
    );
    const result = await session.done;
    expect(result.winner).toBe(1);
    expect(result.reason).toBe("concede");
  });

  it("maps Spandam Gain0Life/Gain1Life, 3-way Nothing modal, and Choice.TopDeckToBottom/TopDeckToTop accurately", () => {
    const match = makeMatch(0);

    // 1. Spandam OP18-079: ["Choice.Gain0Life", "Choice.Gain1Life"]
    const gainLifeView = makeView({
      prompt: {
        kind: "chooseOption",
        player: 0,
        labels: ["Choice.Gain0Life", "Choice.Gain1Life"],
      },
    });
    const gainSnap = tableSnapshot(makeState(gainLifeView), match);
    expect(gainSnap.step.kind).toBe("effect");
    if (gainSnap.step.kind === "effect") {
      expect(gainSnap.step.optional).toBe(true);
      expect(gainSnap.step.modes).toEqual([
        { text: "Add 1 Life card", available: true },
      ]);
    }
    const gainDecision = openDecision(gainLifeView, 0)!;
    // Engine confirming without modeIndex (e.g. position: "top") MUST select Gain1Life (idx 1).
    expect(
      webSimAction(
        { kind: "choose", cards: [], position: "top" },
        makeState(gainLifeView),
        match,
        gainDecision,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "option", idx: 1 },
    });
    // Explicit decline MUST select Gain0Life (idx 0).
    expect(
      webSimAction(
        { kind: "choose", cards: [], decline: true },
        makeState(gainLifeView),
        match,
        gainDecision,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "option", idx: 0 },
    });

    // 2. 3-way modal with leading Choice.Nothing
    const modalView = makeView({
      prompt: {
        kind: "chooseOption",
        player: 0,
        labels: ["Choice.Nothing", "Choice.Gain1Life", "Choice.OppTake1Life"],
      },
    });
    const modalSnap = tableSnapshot(makeState(modalView), match);
    if (modalSnap.step.kind === "effect") {
      expect(modalSnap.step.optional).toBe(true);
      expect(modalSnap.step.modes).toEqual([
        { text: "Add 1 Life card", available: true },
        { text: "Opponent takes 1 Life card", available: true },
      ]);
    }
    const modalDecision = openDecision(modalView, 0)!;
    expect(
      webSimAction(
        { kind: "choose", cards: [], modeIndex: 0 },
        makeState(modalView),
        match,
        modalDecision,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "option", idx: 1 },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: [], modeIndex: 1 },
        makeState(modalView),
        match,
        modalDecision,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "option", idx: 2 },
    });
    expect(
      webSimAction(
        { kind: "choose", cards: [], decline: true },
        makeState(modalView),
        match,
        modalDecision,
      ),
    ).toEqual({
      type: "respondEffect",
      player: 0,
      response: { kind: "option", idx: 0 },
    });

    // 3. Top/bottom pairs whose names contain both "Top" and "Bottom"
    for (const labels of [
      ["Choice.TopDeckToBottom", "Choice.TopDeckToTop"],
      ["Choice.AddBottomLife", "Choice.AddToTopLife"],
    ]) {
      const tbView = makeView({
        prompt: { kind: "chooseOption", player: 0, labels },
      });
      const tbSnap = tableSnapshot(makeState(tbView), match);
      expect(tbSnap.step.kind).toBe("effect");
      if (tbSnap.step.kind === "effect") {
        expect(tbSnap.step.prompt).toBe("position");
      }
      const tbDecision = openDecision(tbView, 0)!;
      expect(
        webSimAction(
          { kind: "choose", cards: [], position: "bottom" },
          makeState(tbView),
          match,
          tbDecision,
        ),
      ).toEqual({
        type: "respondEffect",
        player: 0,
        response: { kind: "option", idx: 0 },
      });
      expect(
        webSimAction(
          { kind: "choose", cards: [], position: "top" },
          makeState(tbView),
          match,
          tbDecision,
        ),
      ).toEqual({
        type: "respondEffect",
        player: 0,
        response: { kind: "option", idx: 1 },
      });
    }
  });

  it("applies randomized actionDelayMs and cancels if state advances during delay", async () => {
    const sentAt: number[] = [];
    const sent: unknown[] = [];
    const session = new WebSimSession({
      decider: {
        async decide(): Promise<Decision> {
          return {
            move: { kind: "end-turn" },
            summary: "end turn",
            offered: [],
          };
        },
      },
      send: (frame) => {
        sentAt.push(Date.now());
        sent.push(decodeSocketIoMsg(frame));
      },
      mode: "auto",
      seat: 0,
      actionDelayMs: { min: 40, max: 50 },
    });

    const start = Date.now();
    session.received(encodeSocketIoMsg(makeState(makeView(), { seq: 1 })));
    await new Promise((r) => setTimeout(r, 80));
    expect(sent).toHaveLength(1);
    expect(sentAt[0]! - start).toBeGreaterThanOrEqual(35);

    // State advances during delay -> stale action must be cancelled.
    session.received(encodeSocketIoMsg(makeState(makeView(), { seq: 2 })));
    await new Promise((r) => setTimeout(r, 10));
    session.received(
      encodeSocketIoMsg({
        t: "gameOver",
        winner: { player: 0, reason: "life" },
      }),
    );
    await new Promise((r) => setTimeout(r, 80));
    expect(sent).toHaveLength(1);
  });
});

describe.skipIf(!existsSync(modelPath))("Decider integration", () => {
  it("produces a server-legal action across main, block, counter, and trigger states", async () => {
    const decider = new Decider(modelPath);
    const match0 = makeMatch(0);
    const match1 = makeMatch(1);

    const mainView = makeView({
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          hand: [cardView(30, "ST31-003")],
          handCount: 1,
          don: [
            { uid: 901, rested: false },
            { uid: 902, rested: false },
          ],
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader),
      ],
    });
    const mainLegal = [
      { type: "playCard" as const, player: 0 as const, uid: 30 },
      {
        type: "declareAttack" as const,
        player: 0 as const,
        attacker: 1,
        target: 2,
      },
      { type: "attachDon" as const, player: 0 as const, target: 1, count: 1 },
      { type: "endTurn" as const, player: 0 as const },
    ];
    const mainState = makeState(mainView, { legal: mainLegal });
    const mainPick = await decider.decide(tableSnapshot(mainState, match0));
    const mainAction = webSimAction(
      mainPick.move,
      mainState,
      match0,
      openDecision(mainView, 0)!,
    );
    expect(mainAction).toBeDefined();
    expect(
      mainLegal.some((l) => JSON.stringify(l) === JSON.stringify(mainAction)),
    ).toBe(true);

    const triggerView = makeView({
      viewer: 1,
      prompt: { kind: "trigger", player: 1, lifeUid: 55 },
      battle: {
        attacker: 1,
        defender: 2,
        attackingPlayer: 0,
        counterPower: 0,
      },
      players: [
        playerView("P1", 1, deckManifests[LUFFY]!.leader, {
          leader: cardView(1, deckManifests[LUFFY]!.leader, { rested: true }),
        }),
        playerView("P2", 2, deckManifests[ZORO]!.leader, {
          hand: [cardView(55, "OP13-021")],
          handCount: 1,
        }),
      ],
    });
    const triggerState = makeState(triggerView);
    const triggerPick = await decider.decide(
      tableSnapshot(triggerState, match1),
    );
    const triggerAction = webSimAction(
      triggerPick.move,
      triggerState,
      match1,
      openDecision(triggerView, 1)!,
    );
    expect(triggerAction?.type).toBe("trigger");

    // Verify decideByValue simulates Life gain on optional Gain0Life/Gain1Life.
    const lifeView = makeView({
      prompt: {
        kind: "chooseOption",
        player: 0,
        labels: ["Choice.Gain0Life", "Choice.Gain1Life"],
      },
    });
    const lifeState = makeState(lifeView);
    const lifePick = await decider.decide(tableSnapshot(lifeState, match0));
    expect(lifePick.summary).toMatch(/evaluated mode/);
    const lifeAction = webSimAction(
      lifePick.move,
      lifeState,
      match0,
      openDecision(lifeView, 0)!,
    );
    expect(lifeAction?.type).toBe("respondEffect");
    expect(lifePick.move.kind).toBe("choose");
  });
});
