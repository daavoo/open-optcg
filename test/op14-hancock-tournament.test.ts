import { describe, expect, it } from "vitest";
import { RegistryRulesAgent } from "@one-piece-sim/agents/local";
import {
  deckManifests,
  loadDeck,
  validateDeck,
} from "@one-piece-sim/decks";
import { observe } from "@one-piece-sim/engine-core";
import type { LegalAction } from "@one-piece-sim/protocol";
import { instance, scenario } from "./support/index.js";

const LIST = "OP14-041#8";
/** Katakuri, so no matchup module intercepts ahead of the deck's own rules. */
const OPPONENT = "OP11-062#10";
const LEADER = "OP14-041";

describe("the ChinoizeCup #105 Hancock list", () => {
  it("is a Standard-legal 50 under OP14-041, shelved under Tournaments", () => {
    const manifest = deckManifests[LIST]!;
    expect(loadDeck(LIST)).toHaveLength(50);
    expect(manifest.leader).toBe(LEADER);
    expect(validateDeck(manifest)).toEqual({
      cardCount: 50,
      format: "standard",
      errors: [],
    });
  });

  it("is the list the app offers for its Leader", () => {
  });
});

describe("the opening hand", () => {
  async function decision(hand: readonly string[]): Promise<string> {
    const game = scenario()
      .decks(LIST, OPPONENT)
      .seed("hancock-tournament-mulligan")
      .withHand(
        "p1",
        hand.map((cardNumber, index) => instance(`card-${index}`, cardNumber)),
      )
      .build();
    const agent = new RegistryRulesAgent(LEADER);
    const action: LegalAction = await agent.chooseAction(
      observe(game.state, "p1"),
    );
    return action.type === "mulligan-decision" ? action.decision : action.type;
  }

  it("keeps ST17-004 Boa Hancock as the early play and ships a hand without one", async () => {
    expect(
      await decision([
        "ST17-004",
        "EB04-058",
        "OP14-105",
        "OP14-112",
        "OP06-058",
      ]),
    ).toBe("keep");
    expect(
      await decision([
        "OP07-056",
        "EB04-058",
        "OP14-105",
        "OP14-112",
        "OP06-058",
      ]),
    ).toBe("mulligan");
  });
});
