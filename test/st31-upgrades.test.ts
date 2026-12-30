import { describe, expect, it } from "vitest";
import { cardFacts, requireKnownCard } from "@one-piece-sim/cards";
import {
  applyAction,
  currentPower,
  getLegalActions,
  hasKeyword,
  type GameState,
} from "@one-piece-sim/engine-core";
import { character, scenario } from "./support/index.js";

function board(cardNumber: string, turn: number): GameState {
  return scenario()
    .decks("(Red) Monkey.D.Luffy - Starter Deck 31", "FIXTURE-BLUE")
    .seed("st31-upgrades-seed")
    .atTurn(turn)
    .withBoard("p1", [character("upgrade", cardNumber)])
    .build().state;
}

const P1_TURN = 3;
const P2_TURN = 4;

describe("ST31 online upgrade card support", () => {
  it("registers Zoro as a playable Straw Hat with Rush", () => {
    const zoro = requireKnownCard("OP01-025");

    expect(zoro.types).toContain("Straw Hat Crew");
    expect(cardFacts("OP01-025").keywords).toContain("Rush");
  });

  it("applies Sanji's power only on its controller's turn", () => {
    expect(
      currentPower(board("OP10-005", P1_TURN), "p1", "upgrade", false),
    ).toBe(6000);
    expect(
      currentPower(board("OP10-005", P2_TURN), "p1", "upgrade", false),
    ).toBe(3000);
  });

  it("draws exactly one card when Sanji is K.O.'d", () => {
    const built = scenario()
      .decks("(Red) Monkey.D.Luffy - Starter Deck 31", "FIXTURE-BLUE")
      .seed("st31-upgrades-seed")
      .atTurn(P2_TURN, { active: "p2" })
      .withBoard("p1", [character("upgrade", "OP10-005", { rested: true })])
      .withBoard("p2", [character("attacker", "ST31-002")])
      .withActiveAttack(
        {
          attackerPlayerId: "p2",
          defenderPlayerId: "p1",
          attackerInstanceId: "attacker",
          targetInstanceId: "upgrade",
          attackPower: 6000,
          counterPower: 0,
        },
        "counter",
      )
      .build();
    const state = built.state;
    const handCount = state.players.p1.hand.length;
    const pass = getLegalActions(state, "p1").find((a) => a.type === "pass")!;
    const after = applyAction(state, {
      ...pass,
      revision: state.revision,
    }).state;

    expect(after.pendingEffect).toBeNull();
    expect(after.players.p1.hand).toHaveLength(handCount + 1);
  });

  it("makes Chopper a 6k blocker only on the opponent's turn", () => {
    const ownTurn = board("OP10-011", P1_TURN);
    expect(hasKeyword(ownTurn, "p1", "upgrade", "Blocker")).toBe(true);
    expect(currentPower(ownTurn, "p1", "upgrade", false)).toBe(4000);

    expect(
      currentPower(board("OP10-011", P2_TURN), "p1", "upgrade", false),
    ).toBe(6000);
  });
});
