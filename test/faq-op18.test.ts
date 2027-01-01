import { describe, expect, it } from "vitest";
import { currentPower, hasKeyword } from "@one-piece-sim/engine-core";

import {
  character,
  copies,
  instance,
  scenario,
  type Game,
} from "./support/index.js";

// The OP-18 rulings reached the Japanese Q&A first, so the colour files
// (op18-faq-*.test.ts) cite Bandai's Q numbers; these name both.
export const NOT_ENGINE_QUESTIONS: Readonly<Record<string, string>> = {};

const P1 = "ST21-001#20";
const P2 = "OP12-020#11";

const table = (seed: string) =>
  scenario().decks(P1, P2).seed(seed).atTurn(11, { active: "p1" }).bareTable();

const defending = (seed: string) =>
  scenario().decks(P1, P2).seed(seed).atTurn(12, { active: "p2" }).bareTable();

function effectOptions(game: Game, player = game.player): string[] {
  return game
    .legalActions(player)
    .filter((action) => action.type === "resolve-effect")
    .map((action) => action.optionId);
}

function settle(game: Game, ...preferred: string[]): void {
  let guard = 0;
  while (game.state.pendingEffect) {
    if (guard++ > 40) throw new Error("pending effect never settled");
    const options = effectOptions(game);
    const pick = preferred.find((id) => options.includes(id));
    game.play(
      pick
        ? { type: "resolve-effect", optionId: pick }
        : { type: "resolve-effect" },
    );
  }
}

const ids = (cards: readonly { instanceId: string }[]): string[] =>
  cards.map((card) => card.instanceId);

const boardCard = (game: Game, player: "p1" | "p2", id: string) =>
  game.state.players[player].board.find((card) => card.instanceId === id);

const attack = (game: Game, attacker: string, target: string) =>
  game.play({
    type: "attack",
    attackerInstanceId: attacker,
    targetInstanceId: target,
  });

function declineDefence(game: Game): void {
  let guard = 0;
  while (
    (game.state.phase === "block" || game.state.phase === "counter") &&
    game.state.pendingEffect === null
  ) {
    if (guard++ > 10) throw new Error("the defence never ended");
    game.pass();
  }
}

const triggerOffered = (game: Game, player: "p1" | "p2") =>
  game
    .legalActions(player)
    .some(
      (action) =>
        action.type === "resolve-trigger" && action.optionId === "activate",
    );

describe("FAQ OP18-004 Karoo", () => {
  const karoo = (seed: string, don: number) =>
    table(seed)
      .withBoard("p1", [character("karoo", "OP18-004")])
      .withGivenDon("p1", "karoo", don)
      .build();

  it("OP18-004#1 (Q1504): at 7000 power it has [Rush], [Banish] and [Unblockable] together", () => {
    const game = karoo("faq-op18-004-1", 3);
    expect(currentPower(game.state, "p1", "karoo")).toBe(7_000);
    for (const keyword of ["Rush", "Banish", "Unblockable"] as const) {
      expect(hasKeyword(game.state, "p1", "karoo", keyword)).toBe(true);
    }
  });

  it("OP18-004#1 (control): at 6000 power it has [Rush] and [Banish] but not [Unblockable]", () => {
    const game = karoo("faq-op18-004-1-control", 2);
    expect(currentPower(game.state, "p1", "karoo")).toBe(6_000);
    expect(hasKeyword(game.state, "p1", "karoo", "Rush")).toBe(true);
    expect(hasKeyword(game.state, "p1", "karoo", "Banish")).toBe(true);
    expect(hasKeyword(game.state, "p1", "karoo", "Unblockable")).toBe(false);
  });
});

describe("FAQ OP18-005 Kung Fu Jugon", () => {
  it("OP18-005#1 (Q1505): the only [Kung Fu Jugon] on the field counts itself for +1000", () => {
    const game = table("faq-op18-005-1")
      .withBoard("p1", [character("jugon", "OP18-005")])
      .build();
    expect(currentPower(game.state, "p1", "jugon")).toBe(1_000);
  });
});

describe("FAQ OP18-026 Sanji", () => {
  it("OP18-026#1 (Q1515): Sanji can replace its own removal by the opponent's effect by trashing itself", () => {
    const game = defending("faq-op18-026-1")
      .withLeader("p2", "ST38-001")
      .withBoard("p1", [character("sanji", "OP18-026")])
      .withHand("p2", [instance("bait", "ST38-015")])
      .build();
    game.play({ type: "activate-main", cardNumber: "ST38-015" });
    game.play({ type: "resolve-effect", optionId: "sanji" });
    game.play({ type: "resolve-effect", optionId: "to-hand" });
    expect(effectOptions(game, "p1")).toContain("replace:sanji");
    game.play({ type: "resolve-effect", optionId: "replace:sanji" });
    settle(game);

    expect(ids(game.state.players.p1.hand)).not.toContain("sanji");
    expect(ids(game.state.players.p1.trash)).toContain("sanji");
  });
});

describe("FAQ OP18-031 Nico Robin", () => {
  it("OP18-031#1 (Q1517): an active Robin can replace its own removal by resting itself", () => {
    const game = defending("faq-op18-031-1")
      .withBoard("p1", [character("robin", "OP18-031")])
      .withHand("p2", [instance("poison", "ST38-017")])
      .build();
    game.play({ type: "activate-main", cardNumber: "ST38-017" });
    game.play({ type: "resolve-effect", optionId: "robin" });
    expect(effectOptions(game, "p1")).toContain("replace:robin");
    game.play({ type: "resolve-effect", optionId: "replace:robin" });
    settle(game);

    expect(boardCard(game, "p1", "robin")?.rested).toBe(true);
    expect(ids(game.state.players.p1.trash)).not.toContain("robin");
  });
});

describe("FAQ OP18-034 Franky", () => {
  it("OP18-034#1 (Q1520): the [On Play] can play a {Straw Hat Crew} Stage of cost 5 or less", () => {
    const game = table("faq-op18-034-1")
      .withHand("p1", [
        instance("franky", "OP18-034"),
        instance("sunny", "ST31-005"),
      ])
      .build();
    game.play({ type: "play-card", cardNumber: "OP18-034" });
    expect(effectOptions(game)).toContain("sunny");
    game.play({ type: "resolve-effect", optionId: "sunny" });
    settle(game);

    expect(game.state.players.p1.stage?.instanceId).toBe("sunny");
  });
});

describe("FAQ OP18-041 Ms. All Sunday", () => {
  it("OP18-041#3 (Q1524): the opponent chooses which of their cards the Leader's effect trashes", () => {
    const game = table("faq-op18-041-3")
      .withLeader("p1", "OP18-041")
      .withBoard("p1", [character("mr9", "ST38-014")])
      .withHand("p1", [instance("poison", "ST38-017")])
      .withDeckTop("p1", copies(1, "FIX-001", "p1-deck"))
      .withHand("p2", [
        instance("keep", "FIX-001"),
        instance("drop", "FIX-002"),
      ])
      .build();
    game.play({ type: "activate-main", cardNumber: "ST38-017" });
    game.play({ type: "resolve-effect", optionId: "mr9" });
    expect(ids(game.state.players.p1.trash)).toContain("mr9");
    expect(game.state.turnPlayerId).toBe("p1");
    expect(effectOptions(game, "p1")).toEqual([]);
    expect(effectOptions(game, "p2")).toEqual(
      expect.arrayContaining(["keep", "drop"]),
    );
    game.play({ type: "resolve-effect", optionId: "drop" });

    expect(ids(game.state.players.p2.trash)).toEqual(["drop"]);
    expect(ids(game.state.players.p1.hand)).toContain("p1-deck-1");
  });
});

describe("FAQ OP18-061 Iceburg", () => {
  it("OP18-061#1 (Q1529): a Stage without the {Water Seven} type can be added", () => {
    const game = table("faq-op18-061-1")
      .withHand("p1", [instance("iceburg", "OP18-061")])
      .withDeckTop("p1", [
        instance("sunny", "ST31-005"),
        ...copies(4, "FIX-001", "p1-deck"),
      ])
      .build();
    game.play({ type: "play-card", cardNumber: "OP18-061" });
    expect(effectOptions(game)).toContain("sunny");
    game.play({ type: "resolve-effect", optionId: "sunny" });
    settle(game, "done");

    expect(ids(game.state.players.p1.hand)).toContain("sunny");
  });
});

describe("FAQ OP18-089 Dorry", () => {
  it("OP18-089#1 (Q1533): the opponent chooses which of their cards the [On Play] trashes", () => {
    const game = table("faq-op18-089-1")
      .withHand("p1", [
        instance("dorry", "OP18-089"),
        instance("fuel", "FIX-001"),
      ])
      .withHand("p2", [
        instance("keep", "FIX-001"),
        instance("drop", "FIX-002"),
      ])
      .build();
    game.play({ type: "play-card", cardNumber: "OP18-089" });
    if (effectOptions(game).includes("apply")) {
      game.play({ type: "resolve-effect", optionId: "apply" });
    }
    game.play({ type: "resolve-effect", optionId: "fuel" });
    expect(game.state.turnPlayerId).toBe("p1");
    expect(effectOptions(game, "p1")).toEqual([]);
    expect(effectOptions(game, "p2")).toEqual(
      expect.arrayContaining(["keep", "drop"]),
    );
    game.play({ type: "resolve-effect", optionId: "drop" });

    expect(ids(game.state.players.p2.trash)).toEqual(["drop"]);
  });
});

describe("FAQ OP-18 CP9 [Trigger]s under a Leader without the CP type", () => {
  const hitWith = (seed: string, lifeCard: string, leader?: string) => {
    let builder = defending(seed)
      .withLife("p1", [instance("life", lifeCard)])
      .withDeckTop("p1", copies(2, "FIX-001", "p1-deck"))
      .withBoard("p2", [character("target", "FIX-002", { rested: true })]);
    if (leader) builder = builder.withLeader("p1", leader);
    const game = builder.build();
    attack(game, "p2-leader", "p1-leader");
    declineDefence(game);
    return game;
  };

  it.each([
    ["OP18-099#1 (Q1534)", "OP18-099"],
    ["OP18-100#1 (Q1535)", "OP18-100"],
    ["OP18-103#1 (Q1536)", "OP18-103"],
    ["OP18-113#1 (Q1538)", "OP18-113"],
  ])(
    "%s: %s's [Trigger] is not available without a CP Leader",
    (_ruling, lifeCard) => {
      const game = hitWith(`faq-${lifeCard}-no-cp`, lifeCard);
      expect(game.state.players.p1.leaderCardNumber).toBe("ST21-001");
      expect(triggerOffered(game, "p1")).toBe(false);
    },
  );

  it.each(["OP18-099", "OP18-100", "OP18-103", "OP18-113"])(
    "(control) %s's [Trigger] is offered under the CP9 Spandam Leader",
    (lifeCard) => {
      const game = hitWith(`faq-${lifeCard}-cp`, lifeCard, "OP18-079");
      expect(triggerOffered(game, "p1")).toBe(true);
    },
  );
});

describe("FAQ OP18-105 Spandam", () => {
  it("OP18-105#1 (Q1537): the revealed card's [Trigger] runs, it stays in hand, and Spandam is trashed", () => {
    const game = defending("faq-op18-105-1")
      .withLeader("p1", "OP18-079")
      .withLife("p1", [instance("spandam", "OP18-105")])
      .withHand("p1", [instance("kalifa", "OP18-100")])
      .withDeckTop("p1", copies(2, "FIX-001", "p1-deck"))
      .withBoard("p2", [character("target", "FIX-002")])
      .build();
    attack(game, "p2-leader", "p1-leader");
    declineDefence(game);
    game.play({ type: "resolve-trigger", summary: "Activate Trigger" });
    game.play({ type: "resolve-effect", optionId: "kalifa" });
    settle(game, "target");

    expect(ids(game.state.players.p1.hand)).toContain("kalifa");
    expect(ids(game.state.players.p1.hand)).toContain("p1-deck-1");
    expect(boardCard(game, "p2", "target")?.rested).toBe(true);
    expect(ids(game.state.players.p1.trash)).toContain("spandam");
  });
});
