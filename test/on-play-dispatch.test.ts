import { describe, expect, it } from "vitest";
import { getOnPlayMechanicProgram } from "@one-piece-sim/engine-core";
import { cardRegistry } from "@one-piece-sim/cards";

import { character, covers, instance, scenario } from "./support/index.js";

describe("[On Play] across play paths", () => {
  covers("ST21-015", "[On K.O.]");

  it("fires an imperative clause for a card an effect put on the field", () => {
    const game = scenario()
      .decks(
        "(Red) Monkey.D.Luffy - Starter Deck 31",
        "(Red) Monkey.D.Luffy - Starter Deck 31",
      )
      .seed("on-play-dispatch")
      .atTurn(4, { active: "p2" })
      .withBoard("p1", [character("zoro", "ST21-015", { rested: true })])
      .withBoard("p2", [character("attacker", "ST31-002")])
      .withHand("p1", [instance("sanji", "ST31-001")])
      .withActiveAttack(
        {
          attackerPlayerId: "p2",
          defenderPlayerId: "p1",
          attackerInstanceId: "attacker",
          targetInstanceId: "zoro",
          attackPower: 6000,
          counterPower: 0,
        },
        "counter",
      )
      .build();

    const deckBefore = game.state.players.p1.deck.length;
    game.play({ type: "pass" });
    game.play({ type: "resolve-effect", optionId: "sanji" });

    expect(
      game.state.players.p1.board.map((entry) => entry.cardNumber),
    ).toContain("ST31-001");
    expect(game.state.players.p1.deck.length).toBe(deckBefore - 1);
  });

  it("routes every [On Play] card through the declarative mechanic registry", () => {
    const missing = [...cardRegistry.values()]
      .filter((card) => card.rules.clauses.includes("[On Play]"))
      .map((card) => card.cardNumber)
      .filter(
        (cardNumber) => getOnPlayMechanicProgram(cardNumber) === undefined,
      );

    expect(missing).toEqual([]);
  });

  it("keeps the nested [On Play] with the player whose card it is", () => {
    const game = scenario()
      .decks(
        "(Red) Monkey.D.Luffy - Starter Deck 31",
        "(Red) Monkey.D.Luffy - Starter Deck 31",
      )
      .seed("nested-on-play-chooser")
      .atTurn(4, { active: "p2" })
      .withBoard("p1", [character("zoro", "ST21-015")])
      .withBoard("p2", [character("attacker", "ST31-002")])
      .withHand("p1", [
        instance("sanji", "ST31-001"),
        instance("jinbe", "ST31-002"),
        instance("brook", "ST31-003"),
      ])
      .withActiveAttack(
        {
          attackerPlayerId: "p2",
          defenderPlayerId: "p1",
          attackerInstanceId: "attacker",
          targetInstanceId: "zoro",
          attackPower: 6000,
          counterPower: 0,
        },
        "counter",
      )
      .build();

    game.play({ type: "pass" });
    expect(game.state.pendingEffect?.playerId).toBe("p1");
    expect(game.state.activePlayer).toBe("p1");

    game.play({ type: "resolve-effect", optionId: "sanji" });

    expect(game.state.pendingEffect?.kind).toBe("mechanic-choice");
    expect(game.state.pendingEffect?.sourceCardNumber).toBe("ST31-001");
    expect(game.state.pendingEffect?.playerId).toBe("p1");
    expect(game.state.activePlayer).toBe("p1");
    expect(game.summaries("p1").some((s) => s.includes("Jinbe"))).toBe(true);
    expect(game.legalActions("p2")).toEqual([]);

    game.play({ type: "resolve-effect", optionId: "brook" });
    expect(game.state.activePlayer).toBe("p2");
    expect(game.state.phase).toBe("main");
  });
});
