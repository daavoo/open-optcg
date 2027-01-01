import { describe, expect, it } from "vitest";
import { currentPower } from "@one-piece-sim/engine-core";
import { deckManifests, validateDeck } from "@one-piece-sim/decks";

import {
  character,
  copies,
  instance,
  scenario,
  type Game,
} from "./support/index.js";

export const NOT_ENGINE_QUESTIONS: Readonly<Record<string, string>> = {};

const ST37 = "ST37-001#14";
const ST38 = "ST38-001#0";

const table = (seed: string, decks: [string, string] = [ST37, ST38]) =>
  scenario()
    .decks(...decks)
    .seed(seed)
    .atTurn(11, { active: "p1" })
    .bareTable();

const defending = (seed: string, decks: [string, string] = [ST37, ST38]) =>
  scenario()
    .decks(...decks)
    .seed(seed)
    .atTurn(12, { active: "p2" })
    .bareTable();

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

const opponentAttacks = (game: Game, target: string) => {
  attack(game, "p2-leader", target);
  settle(game, "skip");
};

const blockers = (game: Game, player: "p1" | "p2") =>
  game
    .legalActions(player)
    .filter((action) => action.type === "block")
    .map((action) => action.blockerInstanceId);

describe("FAQ ST37-001 Monkey.D.Luffy", () => {
  it("ST37-001#1: a card with {Alabasta} among other types is legal in the deck", () => {
    const manifest = deckManifests[ST37]!;
    const { errors } = validateDeck({
      leader: manifest.leader,
      cards: { ...manifest.cards, "ST37-004": 4 },
    });
    expect(errors.filter((error) => error.includes("ST37-004"))).toEqual([]);
  });

  it("ST37-001#2: a hand drawn to 9 and played back down to 7 trashes nothing at end of turn", () => {
    const game = table("faq-st37-001-2")
      .withLeader("p1", "ST37-001")
      .withHand("p1", copies(7, "ST37-005", "h"))
      .withDeckTop("p1", copies(2, "ST37-005", "d"))
      .withLife("p2", copies(2, "FIX-001", "p2-life"))
      .build();
    attack(game, "p1-leader", "p2-leader");
    declineDefence(game);
    settle(game);
    expect(game.state.players.p1.hand).toHaveLength(9);

    game.play({ type: "play-card", cardNumber: "ST37-005" });
    settle(game);
    game.play({ type: "play-card", cardNumber: "ST37-005" });
    settle(game);
    expect(game.state.players.p1.hand).toHaveLength(7);
    const trashBefore = ids(game.state.players.p1.trash);

    game.pass();
    settle(game);
    expect(game.state.players.p1.hand).toHaveLength(7);
    expect(ids(game.state.players.p1.trash)).toEqual(trashBefore);
  });
});

describe("FAQ ST37-009 Igaram", () => {
  it("ST37-009#1: Igaram can replace its own removal by the opponent's effect", () => {
    const game = defending("faq-st37-009-1")
      .withBoard("p1", [character("igaram", "ST37-009")])
      .withHand("p2", [instance("poison", "ST38-017")])
      .build();
    game.play({ type: "activate-main", cardNumber: "ST38-017" });
    game.play({ type: "resolve-effect", optionId: "igaram" });
    expect(effectOptions(game, "p1")).toContain("replace:igaram");
    game.play({ type: "resolve-effect", optionId: "replace:igaram" });
    settle(game);

    expect(ids(game.state.players.p1.board)).not.toContain("igaram");
    expect(ids(game.state.players.p1.trash)).not.toContain("igaram");
    expect(game.state.players.p1.deck.at(-1)?.instanceId).toBe("igaram");
  });

  it("ST37-009#2: removed together with another {Alabasta} Character, Igaram alone goes to the deck", () => {
    const game = defending("faq-st37-009-2")
      .withBoard("p1", [
        character("igaram", "ST37-009"),
        character("eyelashes", "ST37-014"),
      ])
      .withHand("p2", [instance("rakuyo", "OP17-016")])
      .build();
    game.play({ type: "play-card", cardNumber: "OP17-016" });
    game.play({ type: "resolve-effect", optionId: "igaram" });
    game.play({ type: "resolve-effect", optionId: "eyelashes" });
    expect(effectOptions(game, "p1")).toContain("replace:igaram");
    game.play({ type: "resolve-effect", optionId: "replace:igaram" });
    settle(game);

    expect(game.state.players.p1.deck.at(-1)?.instanceId).toBe("igaram");
    expect(ids(game.state.players.p1.deck)).not.toContain("eyelashes");
    expect(ids(game.state.players.p1.trash)).not.toContain("igaram");
    // One replacement answers the whole simultaneous removal, as Bandai rules for ST25-003#1.
    expect(ids(game.state.players.p1.board)).toEqual(["eyelashes"]);
  });
});

describe("FAQ ST37-010 Koza", () => {
  it("ST37-010#1: the opponent chooses which of their cards the [On K.O.] trashes", () => {
    const game = table("faq-st37-010-1")
      .withBoard("p1", [character("koza", "ST37-010")])
      .withLife("p2", [instance("poison-life", "ST38-017")])
      .withHand("p2", [
        instance("keep", "ST38-002"),
        instance("drop", "ST38-014"),
      ])
      .build();
    attack(game, "p1-leader", "p2-leader");
    declineDefence(game);
    game.play({ type: "resolve-trigger", summary: "Activate Trigger" });
    game.play({ type: "resolve-effect", optionId: "koza" });
    expect(ids(game.state.players.p1.trash)).toContain("koza");
    expect(game.state.turnPlayerId).toBe("p1");
    expect(effectOptions(game, "p2")).toEqual(
      expect.arrayContaining(["keep", "drop"]),
    );
    expect(effectOptions(game, "p1")).toEqual([]);
    game.play({ type: "resolve-effect", optionId: "drop" });

    expect(ids(game.state.players.p2.trash)).toContain("drop");
    expect(ids(game.state.players.p2.hand)).toContain("keep");
  });
});

describe("FAQ ST37-013 Nefeltari Vivi & Karoo", () => {
  it("ST37-013#1: the opponent chooses which of their cards the [Activate: Main] trashes", () => {
    const game = table("faq-st37-013-1")
      .withBoard("p1", [character("vivi", "ST37-013")])
      .withHand("p1", [instance("fuel", "ST37-005")])
      .withHand("p2", [
        instance("o1", "ST38-002"),
        instance("o2", "ST38-014"),
        instance("o3", "ST38-004"),
        instance("o4", "ST38-006"),
        instance("o5", "ST38-011"),
      ])
      .build();
    game.play({ type: "activate-main", sourceInstanceId: "vivi" });
    game.play({ type: "resolve-effect", optionId: "fuel" });
    expect(game.state.turnPlayerId).toBe("p1");
    expect(effectOptions(game, "p2")).toEqual(
      expect.arrayContaining(["o1", "o2", "o3", "o4", "o5"]),
    );
    expect(effectOptions(game, "p1")).toEqual([]);
    game.play({ type: "resolve-effect", optionId: "o4" });

    expect(ids(game.state.players.p2.trash)).toEqual(["o4"]);
  });
});

describe("FAQ ST37-014 Eyelashes", () => {
  it("ST37-014#1: as your only Character it has [Blocker]", () => {
    const game = defending("faq-st37-014-1")
      .withBoard("p1", [character("eyelashes", "ST37-014")])
      .build();
    opponentAttacks(game, "p1-leader");
    expect(blockers(game, "p1")).toContain("eyelashes");
  });
});

describe("FAQ ST37-015 You're the One Who's a Minnow!!!", () => {
  const counterWindow = (
    seed: string,
    board: ReturnType<typeof character>[],
  ) => {
    const game = defending(seed)
      .withBoard("p1", board)
      .withHand("p1", [instance("minnow", "ST37-015")])
      .withLife("p1", copies(2, "FIX-001", "p1-life"))
      .build();
    opponentAttacks(game, "p1-leader");
    if (game.state.phase === "block") game.pass();
    expect(game.state.phase).toBe("counter");
    return game;
  };

  const offersMinnow = (game: Game) =>
    game
      .legalActions("p1")
      .some(
        (action) =>
          action.type === "activate-counter-event" &&
          action.sourceCardNumber === "ST37-015",
      );

  it("ST37-015#1: with no Characters the [Counter] has no +4000 to give, so it is not offered", () => {
    const game = counterWindow("faq-st37-015-1", []);
    expect(offersMinnow(game)).toBe(false);
  });

  it("ST37-015#1 (control): one {Alabasta} Character is enough for the +4000", () => {
    const game = counterWindow("faq-st37-015-1-control", [
      character("eyelashes", "ST37-014"),
    ]);
    expect(offersMinnow(game)).toBe(true);
    game.play({ type: "activate-counter-event", cardNumber: "ST37-015" });
    settle(game, "p1-leader");
    expect(game.state.activeAttack?.counterPower).toBe(4_000);
  });
});

describe("FAQ ST37-017 I'm Gonna Defeat You!!!", () => {
  const main = (seed: string, board: ReturnType<typeof character>[]) =>
    table(seed)
      .withBoard("p1", board)
      .withHand("p1", [instance("defeat", "ST37-017")])
      .withBoard("p2", [character("target", "ST38-014")])
      .build();

  it("ST37-017#1: with no Characters the [Main] has nothing to trash, so it is not offered", () => {
    const game = main("faq-st37-017-1", []);
    expect(
      game
        .legalActions()
        .some(
          (action) =>
            action.type === "activate-main" &&
            action.sourceCardNumber === "ST37-017",
        ),
    ).toBe(false);
  });

  it("ST37-017#1 (control): one {Alabasta} Character is enough to trash it", () => {
    const game = main("faq-st37-017-1-control", [
      character("eyelashes", "ST37-014"),
    ]);
    game.play({ type: "activate-main", cardNumber: "ST37-017" });
    game.play({ type: "resolve-effect", optionId: "target" });
    expect(ids(game.state.players.p2.trash)).toContain("target");
  });
});

const crocodile = (seed: string) => table(seed, [ST38, ST37]);

const crocodileDefending = (seed: string) => defending(seed, [ST38, ST37]);

describe("FAQ ST38-001 Mr.0(Crocodile)", () => {
  it("ST38-001#1: with an empty hand the [When Attacking] draws nothing", () => {
    const game = crocodile("faq-st38-001-1")
      .withDeckTop("p1", [instance("next", "ST38-014")])
      .withLife("p2", copies(2, "FIX-001", "p2-life"))
      .build();
    expect(game.state.players.p1.hand).toHaveLength(0);
    attack(game, "p1-leader", "p2-leader");
    settle(game, "apply");
    expect(game.state.players.p1.hand).toHaveLength(0);
    expect(game.state.players.p1.deck[0]?.instanceId).toBe("next");
  });

  it("ST38-001#2: the K.O. and the draw both resolve before the K.O.'d Character's [On K.O.]", () => {
    const game = crocodile("faq-st38-001-2")
      .withBoard("p1", [character("zala", "ST38-005")])
      .withHand("p1", [instance("held", "FIX-001")])
      .withDeckTop("p1", [
        instance("first", "ST38-014"),
        instance("second", "ST38-004"),
        instance("third", "ST38-006"),
        instance("fourth", "ST38-011"),
      ])
      .build();
    game.play({ type: "activate-main", sourceInstanceId: "p1-leader" });
    game.play({ type: "resolve-effect", optionId: "zala" });

    // Doublefinger's [On K.O.] is now asking where its three cards go: the
    // Leader's draw has already taken the top card, so the three are the next ones.
    expect(ids(game.state.players.p1.trash)).toContain("zala");
    expect(ids(game.state.players.p1.hand)).toEqual(["held", "first"]);
    const placements = game
      .legalActions()
      .filter((action) => action.type === "resolve-effect");
    expect(placements.length).toBeGreaterThan(0);
    for (const placement of placements) {
      expect(placement.summary).not.toContain("Mr.9");
      expect(placement.summary).toContain("Miss.Goldenweek(Marianne)");
    }
  });
});

describe("FAQ ST38-003 Ms. All Sunday", () => {
  it("ST38-003#1: the [On K.O.] gives −2000 even when it plays no Character", () => {
    const game = crocodile("faq-st38-003-1")
      .withBoard("p1", [character("robin", "ST38-003")])
      .withHand("p1", [instance("not-baroque", "FIX-001")])
      .withBoard("p2", [character("target", "ST37-004")])
      .build();
    game.play({ type: "activate-main", sourceInstanceId: "p1-leader" });
    game.play({ type: "resolve-effect", optionId: "robin" });
    settle(game, "target");

    expect(ids(game.state.players.p1.board)).toEqual([]);
    expect(ids(game.state.players.p1.hand)).toContain("not-baroque");
    expect(currentPower(game.state, "p2", "target")).toBe(4_000);
  });
});

describe("FAQ ST38-005 Miss Doublefinger(Zala)", () => {
  it("ST38-005#1: the three cards all go to the top or all to the bottom, never split", () => {
    const game = crocodile("faq-st38-005-1")
      .withHand("p1", [instance("zala", "ST38-005")])
      .withDeckTop("p1", [
        instance("a", "ST38-014"),
        instance("b", "ST38-004"),
        instance("c", "ST38-006"),
        instance("d", "ST38-011"),
      ])
      .build();
    game.play({ type: "play-card", cardNumber: "ST38-005" });
    const placements = effectOptions(game);
    expect(placements.length).toBeGreaterThan(0);
    for (const option of placements) {
      expect(option).toMatch(/^order:[0-2],[0-2],[0-2]\|(0|3)$/);
    }
    expect(placements.some((option) => option.endsWith("|0"))).toBe(true);
    expect(placements.some((option) => option.endsWith("|3"))).toBe(true);
  });
});

describe("FAQ ST38-007 Miss.MerryChristmas(Drophy)", () => {
  const drophy = (seed: string, handSize: number) => {
    const game = crocodile(seed)
      .withBoard("p1", [character("drophy", "ST38-007")])
      .withHand("p1", copies(handSize, "FIX-001", "h"))
      .withDeckTop("p1", copies(3, "ST38-014", "d"))
      .build();
    game.play({ type: "activate-main", sourceInstanceId: "p1-leader" });
    game.play({ type: "resolve-effect", optionId: "drophy" });
    settle(game);
    return game;
  };

  it("ST38-007#1: at 4 cards, the Leader's draw comes first and the [On K.O.] sees 5", () => {
    const game = drophy("faq-st38-007-1", 4);
    expect(ids(game.state.players.p1.trash)).toContain("drophy");
    expect(game.state.players.p1.hand).toHaveLength(5);
  });

  it("ST38-007#1 (control): at 3 cards, the [On K.O.] sees 4 and draws", () => {
    const game = drophy("faq-st38-007-1-control", 3);
    expect(game.state.players.p1.hand).toHaveLength(5);
  });
});

describe("FAQ ST38-013 Mr.5(Gem)", () => {
  it("ST38-013#1: the opponent chooses which two of their cards the [On K.O.] trashes", () => {
    const game = crocodile("faq-st38-013-1")
      .withBoard("p1", [character("gem", "ST38-013")])
      .withDeckTop("p1", copies(1, "ST38-014", "d"))
      .withHand("p2", copies(6, "ST37-005", "o"))
      .build();
    game.play({ type: "activate-main", sourceInstanceId: "p1-leader" });
    game.play({ type: "resolve-effect", optionId: "gem" });
    expect(game.state.turnPlayerId).toBe("p1");
    expect(effectOptions(game, "p1")).toEqual([]);
    expect(effectOptions(game, "p2")).toEqual(
      expect.arrayContaining(["o-1", "o-6"]),
    );
    game.play({ type: "resolve-effect", optionId: "o-2" });
    game.play({ type: "resolve-effect", optionId: "o-5" });
    settle(game);

    expect(ids(game.state.players.p2.trash).sort()).toEqual(["o-2", "o-5"]);
  });
});

describe("FAQ ST38-016 Do You Realize Who I Am?!", () => {
  const counterWith = (seed: string, trashed: number) => {
    const game = crocodileDefending(seed)
      .withHand("p1", [instance("realize", "ST38-016")])
      .withTrash("p1", copies(trashed, "FIX-001", "t"))
      .withLife("p1", copies(2, "FIX-001", "p1-life"))
      .build();
    attack(game, "p2-leader", "p1-leader");
    settle(game, "skip");
    if (game.state.phase === "block") game.pass();
    return game;
  };

  const offersRealize = (game: Game) =>
    game
      .legalActions("p1")
      .some(
        (action) =>
          action.type === "activate-counter-event" &&
          action.sourceCardNumber === "ST38-016",
      );

  it("ST38-016#1: with 9 cards in trash, the Event itself makes 10 and the +4000 applies", () => {
    const game = counterWith("faq-st38-016-1", 9);
    game.play({ type: "activate-counter-event", cardNumber: "ST38-016" });
    settle(game, "p1-leader");

    expect(game.state.players.p1.trash).toHaveLength(10);
    expect(game.state.activeAttack?.counterPower).toBe(4_000);
  });

  it("ST38-016#1 (control): with 8 cards in trash the Event makes only 9, so no +4000", () => {
    const game = counterWith("faq-st38-016-1-control", 8);
    expect(offersRealize(game)).toBe(false);
  });
});

describe("FAQ ST38-017 I've Won. Soon the Poison Will Start to Take Effect.", () => {
  const poison = (seed: string) =>
    crocodile(seed)
      .withBoard("p1", [character("own", "ST38-014")])
      .withHand("p1", [instance("poison", "ST38-017")])
      .withBoard("p2", [character("target", "ST37-010")])
      .build();

  it("ST38-017#1: it can K.O. your own {Baroque Works} Character without K.O.ing the opponent's", () => {
    const game = poison("faq-st38-017-1");
    game.play({ type: "activate-main", cardNumber: "ST38-017" });
    game.play({ type: "resolve-effect", optionId: "done" });
    game.play({ type: "resolve-effect", optionId: "own" });
    settle(game);

    expect(ids(game.state.players.p2.board)).toEqual(["target"]);
    expect(ids(game.state.players.p1.trash)).toContain("own");
  });

  it("ST38-017#2: it can K.O. the opponent's Character and none of yours", () => {
    const game = poison("faq-st38-017-2");
    game.play({ type: "activate-main", cardNumber: "ST38-017" });
    game.play({ type: "resolve-effect", optionId: "target" });
    game.play({ type: "resolve-effect", optionId: "done" });
    settle(game);

    expect(ids(game.state.players.p2.trash)).toContain("target");
    expect(ids(game.state.players.p1.board)).toEqual(["own"]);
  });
});
