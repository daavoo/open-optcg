import { describe, expect, it } from "vitest";
import { cardNames } from "@one-piece-sim/cards";
import { getLegalActions, type GameState } from "@one-piece-sim/engine-core";
import {
  character,
  covers,
  instance,
  scenario,
  type Game,
} from "./support/index.js";

const P1 = "ST21-001#20";
const P2 = "OP12-020#11";
const MIHAWK_DECK = "P-163#6";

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

describe("P-157 Monkey.D.Luffy", () => {
  it("[On Play] trashes 1 from hand to play an Elbaph Character of cost 4 or less from trash", () => {
    covers("P-157", "[On Play]");
    const game = table("p157-on-play")
      .withHand("p1", [
        instance("luffy", "P-157"),
        instance("fodder", "OP03-048"),
      ])
      .withTrash("p1", [
        instance("elbaph-ok", "OP17-080"),
        instance("elbaph-5", "OP17-085"),
        instance("non-elbaph", "EB01-048"),
      ])
      .build();

    game.play({ type: "play-card", cardNumber: "P-157" });
    expect(effectOptions(game.state)).toEqual(["apply", "skip"]);
    pick(game, "apply");
    const costOptions = effectOptions(game.state);
    expect(costOptions).toContain("fodder");
    pick(game, "fodder");

    const playOptions = effectOptions(game.state);
    expect(playOptions).toContain("elbaph-ok");
    expect(playOptions).not.toContain("elbaph-5");
    expect(playOptions).not.toContain("non-elbaph");
    pick(game, "elbaph-ok");
    settle(game);

    expect(
      game.state.players.p1.board.some((c) => c.instanceId === "elbaph-ok"),
    ).toBe(true);
    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "fodder"),
    ).toBe(true);
    expect(
      game.state.players.p1.hand.some((c) => c.instanceId === "fodder"),
    ).toBe(false);
  });

  it("[On Play] declining the optional trash leaves hand and trash unchanged", () => {
    covers("P-157", "[On Play]");
    const game = table("p157-decline")
      .withHand("p1", [
        instance("luffy", "P-157"),
        instance("fodder", "OP03-048"),
      ])
      .withTrash("p1", [instance("elbaph-ok", "OP17-080")])
      .build();

    game.play({ type: "play-card", cardNumber: "P-157" });
    const options = effectOptions(game.state);
    expect(options).toContain("skip");
    pick(game, "skip");
    settle(game);

    expect(
      game.state.players.p1.hand.some((c) => c.instanceId === "fodder"),
    ).toBe(true);
    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "elbaph-ok"),
    ).toBe(true);
    expect(
      game.state.players.p1.board.some((c) => c.instanceId === "elbaph-ok"),
    ).toBe(false);
  });
});

describe("P-162 Mr.Prince", () => {
  it("is also treated as [Sanji]", () => {
    covers("P-162", "static");
    expect(cardNames("P-162")).toContain("Mr.Prince");
    expect(cardNames("P-162")).toContain("Sanji");
  });

  it("[On Play] looks at top 5, adds up to 1 Alabasta card, bottoms the rest, then trashes 1 from hand", () => {
    covers("P-162", "[On Play]");
    const game = table("p162-on-play")
      .withHand("p1", [
        instance("prince", "P-162"),
        instance("keep", "OP03-048"),
      ])
      .withDeckTop("p1", [
        instance("ala", "OP05-008"),
        instance("m1", "OP03-048"),
        instance("m2", "OP03-048"),
        instance("m3", "OP03-048"),
        instance("m4", "OP03-048"),
      ])
      .build();

    game.play({ type: "play-card", cardNumber: "P-162" });
    const searchOptions = effectOptions(game.state);
    expect(searchOptions).toContain("ala");
    expect(searchOptions).not.toContain("m1");
    pick(game, "ala");
    while (
      game.state.pendingEffect &&
      !effectOptions(game.state).includes("keep")
    ) {
      game.play({ type: "resolve-effect" });
    }
    const trashOptions = effectOptions(game.state);
    expect(trashOptions).toContain("keep");
    expect(trashOptions).toContain("ala");
    pick(game, "keep");
    settle(game);

    expect(game.state.players.p1.hand.some((c) => c.instanceId === "ala")).toBe(
      true,
    );
    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "keep"),
    ).toBe(true);
    expect(
      game.state.players.p1.deck
        .slice(-4)
        .map((c) => c.instanceId)
        .sort(),
    ).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("[On Play] choosing 0 Alabasta cards still requires trashing 1 from hand", () => {
    covers("P-162", "[On Play]");
    const game = table("p162-miss")
      .withHand("p1", [
        instance("prince", "P-162"),
        instance("keep", "OP03-048"),
      ])
      .withDeckTop("p1", [
        instance("m1", "OP03-048"),
        instance("m2", "OP03-048"),
        instance("m3", "OP03-048"),
        instance("m4", "OP03-048"),
        instance("m5", "OP03-048"),
      ])
      .build();

    game.play({ type: "play-card", cardNumber: "P-162" });
    while (
      game.state.pendingEffect &&
      !effectOptions(game.state).includes("keep")
    ) {
      game.play({ type: "resolve-effect" });
    }
    const trashOptions = effectOptions(game.state);
    expect(trashOptions).toContain("keep");
    expect(trashOptions).not.toContain("skip");
    pick(game, "keep");
    settle(game);

    expect(
      game.state.players.p1.trash.some((c) => c.instanceId === "keep"),
    ).toBe(true);
  });
});

describe("P-163 Dracule Mihawk", () => {
  const mihawkTable = (seed: string) =>
    scenario().decks(MIHAWK_DECK, P2).seed(seed).atTurn(11).bareTable();

  it("[Activate: Main] rests 1 own card to attach up to 3 rested DON!! when a cost 5+ Character is on board", () => {
    covers("P-163", "[Activate: Main]");
    const game = mihawkTable("p163-three-don")
      .withBoard("p1", [character("big", "OP06-035")])
      .withDon("p1", { active: 2, rested: 4 })
      .build();

    game.play({
      type: "activate-main",
      sourceInstanceId: "p1-leader",
    });
    expect(effectOptions(game.state)).toContain("big");
    pick(game, "big");
    settle(game);

    expect(
      game.state.players.p1.board.find((c) => c.instanceId === "big")?.rested,
    ).toBe(true);
    expect(game.state.players.p1.leaderAttachedDon).toHaveLength(3);
    expect(game.state.players.p1.restedDon).toHaveLength(1);
    const again = getLegalActions(game.state, "p1").filter(
      (a) => a.type === "activate-main" && a.sourceInstanceId === "p1-leader",
    );
    expect(again).toEqual([]);
  });

  it("[Activate: Main] attaches only available rested DON!! and accepts opponent's cost 5+ Character", () => {
    covers("P-163", "[Activate: Main]");
    const game = mihawkTable("p163-two-don-opp")
      .withBoard("p1", [character("small", "OP06-033")])
      .withBoard("p2", [character("opp-big", "OP06-035")])
      .withDon("p1", { active: 3, rested: 2 })
      .build();

    game.play({
      type: "activate-main",
      sourceInstanceId: "p1-leader",
    });
    pick(game, "small");
    settle(game);

    expect(game.state.players.p1.leaderAttachedDon).toHaveLength(2);
    expect(game.state.players.p1.restedDon).toHaveLength(0);
  });

  it("[Activate: Main] attaches 0 DON!! when no cost 5+ Character is on board", () => {
    covers("P-163", "[Activate: Main]");
    const game = mihawkTable("p163-no-big")
      .withBoard("p1", [character("small", "OP06-033")])
      .withDon("p1", { active: 2, rested: 4 })
      .build();

    game.play({
      type: "activate-main",
      sourceInstanceId: "p1-leader",
    });
    pick(game, "small");
    settle(game);

    expect(
      game.state.players.p1.board.find((c) => c.instanceId === "small")?.rested,
    ).toBe(true);
    expect(game.state.players.p1.leaderAttachedDon).toHaveLength(0);
  });

  it("[Activate: Main] can pay the rest cost with a Stage, leaving Leader and Characters active", () => {
    covers("P-163", "[Activate: Main]");
    const game = mihawkTable("p163-stage-cost")
      .withBoard("p1", [character("big", "OP06-035")])
      .withStage("p1", instance("boat", "OP14-039"))
      .withDon("p1", { active: 2, rested: 4 })
      .build();

    game.play({
      type: "activate-main",
      sourceInstanceId: "p1-leader",
    });
    expect(effectOptions(game.state)).toContain("boat");
    pick(game, "boat");
    settle(game);

    expect(game.state.players.p1.stage?.rested).toBe(true);
    expect(
      game.state.players.p1.board.find((c) => c.instanceId === "big")?.rested,
    ).toBe(false);
    expect(game.state.players.p1.leaderRested).toBe(false);
    expect(game.state.players.p1.leaderAttachedDon).toHaveLength(3);
  });
});

describe("EB01-006 Tony Tony.Chopper", () => {
  it("[Blocker] redirects an incoming attack onto Chopper", () => {
    covers("EB01-006", "[Blocker]");
    const game = table("eb01-006-blocker", "p2")
      .withBoard("p1", [character("chopper", "EB01-006")])
      .withBoard("p2", [character("attacker", "OP06-033")])
      .build();

    game.play({
      type: "attack",
      attackerInstanceId: "attacker",
      targetInstanceId: "p1-leader",
    });
    const blockActions = getLegalActions(game.state, "p1").filter(
      (a) => a.type === "block" && a.blockerInstanceId === "chopper",
    );
    expect(blockActions).toHaveLength(1);
    game.play({ type: "block", blockerInstanceId: "chopper" });

    expect(game.state.activeAttack?.targetInstanceId).toBe("chopper");
    expect(
      game.state.players.p1.board.find((c) => c.instanceId === "chopper")
        ?.rested,
    ).toBe(true);
  });
});
