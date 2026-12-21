import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { printedText } from "@one-piece-sim/cards";
import { replacementPrograms } from "../packages/engine-core/src/mechanics/index.js";
import { character, covers, instance, scenario } from "./support/index.js";
import { getLegalActions, type GameState } from "@one-piece-sim/engine-core";

function effectOffers(state: GameState): string[] {
  return getLegalActions(state, state.activePlayer)
    .filter((action) => action.type === "resolve-effect")
    .map((action) => action.optionId);
}

function loadLocalPrintedEffects(): Map<string, string> | null {
  for (const path of [
    "packages/cards/printed-text.json",
    "open-optcg-assets/printed-text.json",
    "ml/data/printed-text.json",
  ]) {
    if (!existsSync(path)) continue;
    const raw = JSON.parse(readFileSync(path, "utf8")) as {
      cards?: Record<string, { effect?: string }>;
    };
    const cards = raw.cards ?? raw;
    const map = new Map<string, string>();
    for (const [id, entry] of Object.entries(cards)) {
      if (entry && typeof entry === "object") {
        const eff = (entry as { effect?: unknown }).effect;
        if (typeof eff === "string") map.set(id, eff);
      }
    }
    if (map.size > 0) return map;
  }
  return null;
}

const localEffects = loadLocalPrintedEffects();

describe("replacementRegistry matches printed removal scope", () => {
  it.skipIf(!localEffects && !printedText("OP17-095"))(
    "sets removal: 'off-field' iff printed text says removed from or leave the field",
    () => {
      const mismatches: string[] = [];
      for (const [cardNumber, spec] of replacementPrograms.entries()) {
        const effect =
          printedText(cardNumber)?.effect ??
          localEffects?.get(cardNumber) ??
          "";
        if (!effect) continue;
        const mentionsOffField =
          /(?:would be removed from the field|would leave the field)/i.test(
            effect,
          );
        const mentionsKoOnly =
          /would be K\.O\.'d/i.test(effect) && !mentionsOffField;
        if (mentionsOffField && spec.removal !== "off-field") {
          mismatches.push(
            `${cardNumber}: printed text covers leaving/removed from field, missing removal: "off-field"`,
          );
        }
        if (mentionsKoOnly && spec.removal === "off-field") {
          mismatches.push(
            `${cardNumber}: printed text is K.O.-only, unexpectedly has removal: "off-field"`,
          );
        }
      }
      expect(mismatches).toEqual([]);
    },
  );
});

describe("off-field replacement protection on non-K.O. removal", () => {
  it("OP14-016 X.Drake saves a {Supernovas} Character from OP06-058 bottom-decking", () => {
    covers("OP14-016", "[Opponent's Turn]");
    const game = scenario()
      .decks(
        "(Red) Monkey.D.Luffy - Starter Deck 31",
        "(Green) Roronoa Zoro - Starter Deck 32",
      )
      .seed("op14-016-off-field")
      .atTurn(9, { active: "p2" })
      .bareTable()
      .withHand("p2", [instance("gravity", "OP06-058")])
      .withBoard("p1", [
        character("drake", "OP14-016"),
        character("urouge", "OP14-002"),
      ])
      .build();

    game.play({ summary: "Activate Gravity Blade Raging Tiger" });
    game.play({ type: "resolve-effect", optionId: "urouge" });
    if (game.state.activePlayer === "p2") {
      game.play({ type: "resolve-effect", optionId: "done" });
    }
    expect(effectOffers(game.state)).toEqual([
      "remove:urouge",
      "replace:drake",
    ]);

    game.play({ type: "resolve-effect", optionId: "replace:drake" });
    expect(game.state.pendingEffect).toBeNull();
    expect(game.state.players.p1.board.map((c) => c.instanceId)).toEqual([
      "drake",
      "urouge",
    ]);
    expect(game.state.players.p1.leaderPowerModifiers).toContainEqual(
      expect.objectContaining({ amount: -2000 }),
    );
  });

  it("OP14-029 Tashigi saves itself from OP06-058 bottom-decking by resting a card", () => {
    covers("OP14-029", "[Opponent's Turn]");
    const game = scenario()
      .seed("op14-029-off-field")
      .atTurn(9, { active: "p2" })
      .bareTable()
      .withHand("p2", [instance("gravity", "OP06-058")])
      .withBoard("p1", [character("tashigi", "OP14-029")])
      .build();

    game.play({ summary: "Activate Gravity Blade Raging Tiger" });
    game.play({ type: "resolve-effect", optionId: "tashigi" });
    if (game.state.activePlayer === "p2") {
      game.play({ type: "resolve-effect", optionId: "done" });
    }
    expect(effectOffers(game.state)).toEqual([
      "remove:tashigi",
      "replace:tashigi",
    ]);

    game.play({ type: "resolve-effect", optionId: "replace:tashigi" });
    if (game.state.pendingEffect) {
      game.play({ type: "resolve-effect", optionId: "tashigi" });
    }
    expect(game.state.pendingEffect).toBeNull();
    expect(game.state.players.p1.board.map((c) => c.instanceId)).toEqual([
      "tashigi",
    ]);
    expect(game.state.players.p1.board[0]!.rested).toBe(true);
  });

  it("OP15-094 Roronoa Zoro saves another {Straw Hat Crew} Character from OP06-058 bottom-decking", () => {
    covers("OP15-094", "static");
    const game = scenario()
      .seed("op15-094-off-field")
      .atTurn(9, { active: "p2" })
      .bareTable()
      .withHand("p2", [instance("gravity", "OP06-058")])
      .withBoard("p1", [
        character("zoro", "OP15-094"),
        character("victim", "OP17-082"),
      ])
      .build();

    game.play({ summary: "Activate Gravity Blade Raging Tiger" });
    game.play({ type: "resolve-effect", optionId: "victim" });
    if (game.state.activePlayer === "p2") {
      game.play({ type: "resolve-effect", optionId: "done" });
    }
    expect(effectOffers(game.state)).toEqual(["remove:victim", "replace:zoro"]);

    game.play({ type: "resolve-effect", optionId: "replace:zoro" });
    expect(game.state.pendingEffect).toBeNull();
    expect(game.state.players.p1.board.map((c) => c.instanceId)).toEqual([
      "victim",
    ]);
    expect(game.state.players.p1.trash.map((c) => c.instanceId)).toContain(
      "zoro",
    );
  });

  it("OP16-014 Marco saves another Character from OP06-058 bottom-decking by K.O.ing itself", () => {
    covers("OP16-014", "static");
    const game = scenario()
      .seed("op16-014-off-field")
      .atTurn(9, { active: "p2" })
      .bareTable()
      .withHand("p2", [instance("gravity", "OP06-058")])
      .withBoard("p1", [
        character("marco", "OP16-014"),
        character("victim", "OP17-082"),
      ])
      .build();

    game.play({ summary: "Activate Gravity Blade Raging Tiger" });
    game.play({ type: "resolve-effect", optionId: "victim" });
    if (game.state.activePlayer === "p2") {
      game.play({ type: "resolve-effect", optionId: "done" });
    }
    expect(effectOffers(game.state)).toEqual([
      "remove:victim",
      "replace:marco",
    ]);

    game.play({ type: "resolve-effect", optionId: "replace:marco" });
    while (game.state.pendingEffect) {
      game.play({ type: "resolve-effect", optionId: "skip" });
    }
    expect(game.state.players.p1.board.map((c) => c.instanceId)).toEqual([
      "victim",
    ]);
    expect(game.state.players.p1.trash.map((c) => c.instanceId)).toContain(
      "marco",
    );
  });
});
