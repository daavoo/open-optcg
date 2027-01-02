import { describe, expect, it } from "vitest";
import {
  applyAction,
  createGame,
  getLegalActions,
  type GameState,
} from "@one-piece-sim/engine-core";
import { defaultDeckId, resolveDeck } from "@one-piece-sim/decks";
import type { RecordedShuffles } from "@one-piece-sim/protocol";
import { BrowserGameController } from "../packages/web/src/controller.js";

const P1_DECK = "ST21-001#20";
const P2_DECK = "OP12-020#11";

function game(recordedShuffles?: RecordedShuffles): GameState {
  return createGame({
    gameId: "recorded",
    p1: resolveDeck(P1_DECK),
    p2: resolveDeck(P2_DECK),
    seed: "recorded-shuffles",
    startingPlayer: "p1",
    ...(recordedShuffles ? { recordedShuffles } : {}),
  });
}

function decide(state: GameState, decision: "keep" | "mulligan"): GameState {
  const action = getLegalActions(state, state.activePlayer).find(
    (offered) =>
      offered.type === "mulligan-decision" && offered.decision === decision,
  )!;
  return applyAction(state, { ...action, revision: state.revision }).state;
}

const numbers = (cards: readonly { cardNumber: string }[]): string[] =>
  cards.map((card) => card.cardNumber);

const reversed = (deckId: string): string[] =>
  [...resolveDeck(deckId).cards].reverse();

describe("recorded shuffles", () => {
  it("deals the opening hand and deck in the recorded order", () => {
    const order = reversed(P1_DECK);
    const state = game({ p1: [order], p2: [] });
    expect(numbers(state.players.p1.hand)).toEqual(order.slice(0, 5));
    expect(numbers(state.players.p1.deck)).toEqual(order.slice(5));
  });

  it("leaves a player with no recorded order on the seed's deal", () => {
    const seeded = game();
    const state = game({ p1: [reversed(P1_DECK)], p2: [] });
    expect(numbers(state.players.p2.hand)).toEqual(
      numbers(seeded.players.p2.hand),
    );
    expect(numbers(state.players.p2.deck)).toEqual(
      numbers(seeded.players.p2.deck),
    );
  });

  it("deals a mulligan in its recorded order, and Life from it", () => {
    const opening = reversed(P1_DECK);
    const mulligan = resolveDeck(P1_DECK).cards;
    let state = game({ p1: [opening, mulligan], p2: [] });
    state = decide(state, "mulligan");
    expect(numbers(state.players.p1.hand)).toEqual(mulligan.slice(0, 5));
    state = decide(state, "keep");
    expect(numbers(state.players.p1.life)).toEqual(
      mulligan.slice(5, 10).reverse(),
    );
    expect(numbers(state.players.p1.deck)).toEqual(mulligan.slice(10));
  });

  it("records how every shuffle came out, recorded order or not", () => {
    let state = game({ p1: [], p2: [] });
    const dealt = state.recordedShuffles!.dealt;
    expect(dealt.p1).toEqual([
      [...state.players.p1.hand, ...state.players.p1.deck].map(
        (card) => card.instanceId,
      ),
    ]);
    state = decide(state, "mulligan");
    expect(state.recordedShuffles!.dealt.p1).toHaveLength(2);
    expect(state.recordedShuffles!.dealt.p1[1]).toEqual(
      [...state.players.p1.hand, ...state.players.p1.deck].map(
        (card) => card.instanceId,
      ),
    );
  });

  it("keeps the seed's other shuffles where they were", () => {
    const seeded = decide(
      decide(game({ p1: [], p2: [] }), "mulligan"),
      "mulligan",
    );
    const recorded = decide(
      decide(
        game({ p1: [reversed(P1_DECK), reversed(P1_DECK)], p2: [] }),
        "mulligan",
      ),
      "mulligan",
    );
    expect(numbers(recorded.players.p2.hand)).toEqual(
      numbers(seeded.players.p2.hand),
    );
  });

  it("deals each card an order names by instance id, identical copies apart", () => {
    let state = game({ p1: [], p2: [] });
    const ids = [...state.players.p1.hand, ...state.players.p1.deck]
      .map((card) => card.instanceId)
      .reverse();
    // Set on the state, as resuming a position mid-effect does.
    state = {
      ...state,
      recordedShuffles: {
        ...state.recordedShuffles!,
        orders: { p1: [[], ids], p2: [] },
      },
    };
    state = decide(state, "mulligan");
    const p1 = state.players.p1;
    expect([...p1.hand, ...p1.deck].map((card) => card.instanceId)).toEqual(
      ids,
    );
  });

  it("refuses an order that is not the cards being shuffled", () => {
    const order = reversed(P1_DECK);
    order[0] = resolveDeck(P2_DECK).cards[0]!;
    expect(() => game({ p1: [order], p2: [] })).toThrow(
      /RECORDED_SHUFFLE_MISMATCH/,
    );
  });

  it("deals again the shuffles of a Leader that starts with a Stage in play", () => {
    // The Stage never enters the deck, so each shuffle holds one card fewer.
    const deck = resolveDeck(defaultDeckId("OP13-079"));
    const start = (recordedShuffles: RecordedShuffles) =>
      createGame({
        gameId: "opening-stage",
        p1: deck,
        p2: resolveDeck(P2_DECK),
        seed: "opening-stage",
        startingPlayer: "p1",
        recordedShuffles,
      });
    const logged = decide(start({ p1: [], p2: [] }), "mulligan");
    const byId = new Map(
      [...logged.players.p1.hand, ...logged.players.p1.deck].map((card) => [
        card.instanceId,
        card.cardNumber,
      ]),
    );
    const orders = logged.recordedShuffles!.dealt.p1.map((shuffle) =>
      shuffle.map((id) => byId.get(id)!),
    );
    expect(orders.map((order) => order.length)).toEqual([49, 49]);
    const replayed = decide(start({ p1: orders, p2: [] }), "mulligan");
    expect(numbers(replayed.players.p1.hand)).toEqual(
      numbers(logged.players.p1.hand),
    );
    expect(numbers(replayed.players.p1.deck)).toEqual(
      numbers(logged.players.p1.deck),
    );
  });

  it("deals a seeded game as it always has", () => {
    const state = game();
    expect(state.recordedShuffles).toBeUndefined();
    expect("recordedShuffles" in state).toBe(false);
  });

  it("is dealt again by a match loaded from its config", () => {
    const order = reversed(P1_DECK);
    const controller = new BrowserGameController({
      p1Deck: P1_DECK,
      p2Deck: P2_DECK,
      p1Controller: "human",
      p2Controller: "human",
      seed: "recorded-shuffles",
      startingPlayer: "p1",
      recordedShuffles: { p1: [order], p2: [] },
    });
    const hand = controller.observe("p1").self.hand;
    expect(hand.map((card) => card.cardNumber)).toEqual(order.slice(0, 5));
  });
});
