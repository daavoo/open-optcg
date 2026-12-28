import { describe, expect, it } from "vitest";
import { getLegalActions, type GameState } from "@one-piece-sim/engine-core";
import {
  character,
  covers,
  instance,
  scenario,
  type Game,
} from "./support/index.js";

const P1 = "(Red) Monkey.D.Luffy - Starter Deck 31";
const P2 = "(Green) Roronoa Zoro - Starter Deck 32";

const table = (seed: string, active: "p1" | "p2" = "p1") =>
  scenario()
    .decks(P1, P2)
    .seed(seed)
    .atTurn(active === "p1" ? 11 : 12, { active })
    .bareTable();

function effectOptions(state: GameState): string[] {
  return getLegalActions(state, state.activePlayer)
    .filter((action) => action.type === "resolve-effect")
    .map((action) => action.optionId);
}

function settle(game: Game): void {
  let guard = 0;
  while (game.state.pendingEffect) {
    if (guard++ > 40) throw new Error("pending effect never settled");
    game.play({ type: "resolve-effect" });
  }
}

const pick = (game: Game, optionId: string) =>
  game.play({ type: "resolve-effect", optionId });

const CROCODILE_DECK = "(Black) Crocodile - Official Feature Deck";

function koByAttack(game: Game, attackerId: string, targetId: string): void {
  game.play({
    type: "attack",
    attackerInstanceId: attackerId,
    targetInstanceId: targetId,
  });
  while (game.state.activeAttack) {
    game.play({ type: "pass" });
  }
}

describe("P-116 Nico Robin", () => {
  it("[Blocker] redirects an incoming attack onto Nico Robin", () => {
    covers("P-116", "[Blocker]");
    const game = table("p116-blocker", "p2")
      .withBoard("p1", [character("robin", "P-116")])
      .withBoard("p2", [character("attacker", "OP06-033")])
      .build();

    game.play({
      type: "attack",
      attackerInstanceId: "attacker",
      targetInstanceId: "p1-leader",
    });
    const blockActions = getLegalActions(game.state, "p1").filter(
      (a) => a.type === "block" && a.blockerInstanceId === "robin",
    );
    expect(blockActions).toHaveLength(1);
    game.play({ type: "block", blockerInstanceId: "robin" });

    expect(game.state.activeAttack?.targetInstanceId).toBe("robin");
    expect(
      game.state.players.p1.board.find((c) => c.instanceId === "robin")?.rested,
    ).toBe(true);
  });

  it("[On K.O.] draws 1 and trashes 1 when trash hits 7 cards upon K.O. (Bandai Q1169)", () => {
    covers("P-116", "[On K.O.]");
    const trash = Array.from({ length: 6 }, (_, i) =>
      instance(`t${i}`, "OP03-048"),
    );
    const game = table("p116-ko-seven", "p2")
      .withBoard("p1", [character("robin", "P-116", { rested: true })])
      .withBoard("p2", [character("attacker", "OP06-035")])
      .withHand("p1", [instance("keep", "OP03-048")])
      .withTrash("p1", trash)
      .withDeckTop("p1", [instance("drawn", "OP06-033")])
      .build();

    koByAttack(game, "attacker", "robin");
    expect(game.state.pendingEffect).toBeTruthy();
    const opts = effectOptions(game.state);
    expect(opts).toContain("keep");
    expect(opts).toContain("drawn");
    pick(game, "keep");
    settle(game);

    expect(
      game.state.players.p1.hand.some((c) => c.instanceId === "drawn"),
    ).toBe(true);
    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "keep"),
    ).toBe(true);
    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "robin"),
    ).toBe(true);
  });

  it("[On K.O.] does nothing when trash has fewer than 7 cards after K.O.", () => {
    covers("P-116", "[On K.O.]");
    const trash = Array.from({ length: 5 }, (_, i) =>
      instance(`t${i}`, "OP03-048"),
    );
    const game = table("p116-ko-six", "p2")
      .withBoard("p1", [character("robin", "P-116", { rested: true })])
      .withBoard("p2", [character("attacker", "OP06-035")])
      .withHand("p1", [instance("keep", "OP03-048")])
      .withTrash("p1", trash)
      .withDeckTop("p1", [instance("top", "OP06-033")])
      .build();

    koByAttack(game, "attacker", "robin");
    settle(game);

    expect(game.state.players.p1.hand.map((c) => c.instanceId)).toEqual([
      "keep",
    ]);
    expect(game.state.players.p1.trash).toHaveLength(6);
  });
});

describe("P-146 Miss.Goldenweek(Marianne)", () => {
  it("[On K.O.] draws 1 and rests an opponent Character with effective cost 0 only", () => {
    covers("P-146", "[On K.O.]");
    const game = scenario()
      .decks(CROCODILE_DECK, P2)
      .seed("p146-ko")
      .atTurn(11, { active: "p1" })
      .bareTable()
      .withLeader("p1", "OP14-079")
      .withBoard("p1", [character("marianne", "P-146")])
      .withBoard("p2", [
        character("zero-cost", "ST32-004"),
        character("nonzero", "OP06-033"),
      ])
      .withDeckTop("p1", [
        instance("mill1", "OP14-085"),
        instance("mill2", "OP14-085"),
        instance("drawn", "OP06-033"),
      ])
      .build();

    // Crocodile's [Activate: Main] K.O.s P-146 and lowers zero-cost to <= 0, firing P-146's [On K.O.].
    game.play({ type: "activate-main", sourceInstanceId: "p1-leader" });
    pick(game, "marianne");
    pick(game, "zero-cost");
    pick(game, "apply");
    const restOpts = effectOptions(game.state);
    expect(restOpts).toContain("zero-cost");
    expect(restOpts).not.toContain("nonzero");
    pick(game, "zero-cost");
    settle(game);

    expect(
      game.state.players.p1.hand.some((c) => c.instanceId === "drawn"),
    ).toBe(true);
    expect(
      game.state.players.p2.board.find((c) => c.instanceId === "zero-cost")
        ?.rested,
    ).toBe(true);
    expect(
      game.state.players.p2.board.find((c) => c.instanceId === "nonzero")
        ?.rested,
    ).toBe(false);
  });
});

describe("P-149 Mr.5(Gem)", () => {
  it("[Rush: Character] allows attacking a rested Character on play turn, not the Leader", () => {
    covers("P-149", "[Rush: Character]");
    const game = table("p149-rush")
      .withHand("p1", [instance("mr5", "P-149")])
      .withBoard("p2", [character("opp-rested", "OP06-033", { rested: true })])
      .build();

    game.play({ type: "play-card", cardNumber: "P-149" });
    settle(game);

    const attacks = getLegalActions(game.state, "p1").filter(
      (a): a is Extract<typeof a, { type: "attack" }> =>
        a.type === "attack" && a.attackerInstanceId === "mr5",
    );
    expect(attacks.some((a) => a.targetInstanceId === "opp-rested")).toBe(true);
    expect(attacks.some((a) => a.targetInstanceId === "p2-leader")).toBe(false);
  });

  it("[On Play] draws 2 and trashes 1 when a cost 8+ Character is on either board", () => {
    covers("P-149", "[On Play]");
    const game = table("p149-on-play-8")
      .withHand("p1", [instance("mr5", "P-149"), instance("keep", "OP03-048")])
      .withBoard("p2", [character("big", "OP16-119")])
      .withDeckTop("p1", [
        instance("d1", "OP03-048"),
        instance("d2", "OP06-033"),
      ])
      .build();

    game.play({ type: "play-card", cardNumber: "P-149" });
    const opts = effectOptions(game.state);
    expect(opts).toContain("d1");
    expect(opts).toContain("d2");
    expect(opts).toContain("keep");
    pick(game, "keep");
    settle(game);

    expect(game.state.players.p1.hand.map((c) => c.instanceId).sort()).toEqual([
      "d1",
      "d2",
    ]);
    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "keep"),
    ).toBe(true);
  });

  it("[On Play] draws 2 and trashes 1 when a cost 0 Character is on board", () => {
    covers("P-149", "[On Play]");
    const game = scenario()
      .decks(CROCODILE_DECK, P2)
      .seed("p149-on-play-0")
      .atTurn(11, { active: "p1" })
      .bareTable()
      .withLeader("p1", "OP14-079")
      .withBoard("p1", [character("fodder", "OP14-085")])
      .withHand("p1", [instance("mr5", "P-149"), instance("keep", "OP03-048")])
      .withBoard("p2", [character("zero", "ST32-004")])
      .withDeckTop("p1", [
        instance("mill1", "OP14-085"),
        instance("mill2", "OP14-085"),
        instance("d1", "OP03-048"),
        instance("d2", "OP06-033"),
      ])
      .build();

    game.play({ type: "activate-main", sourceInstanceId: "p1-leader" });
    pick(game, "fodder");
    pick(game, "zero");
    pick(game, "skip");
    pick(game, "mill1");
    pick(game, "mill2");
    settle(game);

    game.play({ type: "play-card", cardNumber: "P-149" });
    const opts = effectOptions(game.state);
    expect(opts).toContain("keep");
    pick(game, "keep");
    settle(game);

    expect(game.state.players.p1.hand.map((c) => c.instanceId).sort()).toEqual([
      "d1",
      "d2",
    ]);
    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "keep"),
    ).toBe(true);
  });

  it("[On Play] does nothing when all Characters on board have cost 1 through 7", () => {
    covers("P-149", "[On Play]");
    const game = table("p149-on-play-miss")
      .withHand("p1", [instance("mr5", "P-149"), instance("keep", "OP03-048")])
      .withBoard("p2", [character("mid", "OP06-033")])
      .withDeckTop("p1", [
        instance("d1", "OP03-048"),
        instance("d2", "OP06-033"),
      ])
      .build();

    game.play({ type: "play-card", cardNumber: "P-149" });
    settle(game);

    expect(game.state.players.p1.hand.map((c) => c.instanceId)).toEqual([
      "keep",
    ]);
    expect(game.state.players.p1.trash).toHaveLength(0);
  });
});
